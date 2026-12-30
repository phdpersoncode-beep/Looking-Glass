"""Repo-local Git version control and automated SQL snapshot sync for Looking Glass state."""
import hashlib
import json
import os
import re
import shlex
import stat
import subprocess
import sys
import tempfile
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

from . import database
from .projects import known_projects, local_url
from .workspace import Problem


SNAPSHOT_NAME = database.SNAPSHOT_NAME
SNAPSHOT_REL = f'.looking-glass/{SNAPSHOT_NAME}'
GITIGNORE_REL = '.looking-glass/.gitignore'
SYNC_META_NAME = 'sync-state.json'
MANAGED_HOOKS = ('pre-commit', 'post-merge', 'post-checkout')
HOOK_START = '# >>> looking-glass git-sync >>>'
HOOK_END = '# <<< looking-glass git-sync <<<'
MANAGED_HOOK_HEADER = '# looking-glass-managed-hook'
SYNC_ROOT_KEY = 'lookingglass.syncRoot'

PRIVATE_ONLY_GITIGNORE = (
    '# Managed by Looking Glass.\n'
    '# Ignore private runtime state, tokens, live SQLite files, backups, caches, and uploads.\n'
    '*\n'
)

MANAGED_SYNC_GITIGNORE = (
    '# Managed by Looking Glass Git sync.\n'
    '# Ignore private runtime state, tokens, live SQLite files, backups, caches, and uploads.\n'
    '*\n'
    '!.gitignore\n'
    f'!{SNAPSHOT_NAME}\n'
)

PRIVATE_PROBES = (
    'token',
    'state.sqlite3',
    'state.sqlite3-wal',
    'state.sqlite3-shm',
    'maintenance.sqlite3',
    'state-backup-example.sqlite3',
    'sync-state.json',
    'marker-tree.json',
    'attachments/sample',
    'images/sample',
    'trash/sample',
)

CONTENT_TABLES = (
    'snapshots',
    'threads',
    'messages',
    'attachments',
    'review_origins',
    'review_drafts',
    'review_heads',
    'review_edits',
    'review_anchors',
    'images',
    'image_sources',
    'image_comments',
    'pdf_bookmarks',
    'task_cards',
    'task_activity',
    'task_activity_attachments',
)

_DB_HASH_CACHE = {}


def _git(cwd, *args, check=True, timeout=15, literal=True, env=None):
    environment = {**os.environ, **(env or {})}
    if literal:
        environment['GIT_LITERAL_PATHSPECS'] = '1'
    else:
        environment.pop('GIT_LITERAL_PATHSPECS', None)
    command = ['git', '-C', str(cwd), *args]
    try:
        result = subprocess.run(command, capture_output=True, env=environment, timeout=timeout)
    except subprocess.TimeoutExpired as error:
        raise Problem('Git took too long.', 503) from error
    if check and result.returncode:
        raise Problem(result.stderr.decode('utf-8', errors='replace').strip() or 'Git command failed.')
    return result


def git_root(directory):
    result = _git(directory, 'rev-parse', '--show-toplevel', check=False, literal=False)
    if result.returncode != 0:
        return None
    return Path(result.stdout.decode('utf-8', errors='replace').strip()).resolve()


def workspace_rel(root, repo_root):
    rel = Path(root).resolve().relative_to(Path(repo_root).resolve()).as_posix()
    return '.' if rel in ('', '.') else rel


def _prefix(rel):
    return '' if rel == '.' else rel + '/'


def _meta_dir(root, *, create=False):
    root = database.root_path(root)
    meta = root / '.looking-glass'
    if meta.is_symlink():
        raise Problem('.looking-glass must not be a symlink.', 403)
    if create:
        meta.mkdir(mode=0o700, exist_ok=True)
    return meta


def snapshot_path(root):
    path = _meta_dir(root) / SNAPSHOT_NAME
    if path.is_symlink():
        raise Problem(f'{SNAPSHOT_REL} must not be a symlink.', 403)
    return path


def _gitignore_path(root, *, create=False):
    path = _meta_dir(root, create=create) / '.gitignore'
    if path.is_symlink():
        raise Problem(f'{GITIGNORE_REL} must not be a symlink.', 403)
    return path


def _sync_meta_path(root, *, create=False):
    path = _meta_dir(root, create=create) / SYNC_META_NAME
    if path.is_symlink():
        raise Problem(f'.looking-glass/{SYNC_META_NAME} must not be a symlink.', 403)
    return path


def _atomic_write_text(path, content, *, mode=None):
    path = Path(path)
    if path.is_symlink():
        raise Problem(f'Refusing to write through symlink: {path.name}', 403)
    raw = content.encode('utf-8')
    if path.is_file() and path.read_bytes() == raw:
        if mode is not None:
            path.chmod(mode)
        return False
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(
            mode='wb', dir=path.parent, prefix='.' + path.name + '.lg-', delete=False
        ) as stream:
            temporary = Path(stream.name)
            stream.write(raw)
            stream.flush()
            os.fsync(stream.fileno())
        if mode is not None:
            os.chmod(temporary, mode)
        elif path.exists():
            os.chmod(temporary, stat.S_IMODE(path.stat().st_mode))
        os.replace(temporary, path)
        temporary = None
        return True
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)


def _sha256_bytes(raw):
    return hashlib.sha256(raw).hexdigest()


def _semantic_hash(sql):
    """Hash authored DB state while ignoring derived last-observed file-text snapshot caches."""
    lines = [line for line in sql.splitlines() if not line.startswith('INSERT INTO "snapshots"(')]
    return _sha256_bytes(('\n'.join(lines) + '\n').encode('utf-8'))


def read_sync_meta(root):
    path = _sync_meta_path(root)
    if not path.is_file():
        return {}
    try:
        data = json.loads(path.read_text(encoding='utf-8'))
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def write_sync_meta(root, snapshot_sha256, semantic_sha256=None):
    path = _sync_meta_path(root, create=True)
    data = {'snapshot_sha256': snapshot_sha256}
    if semantic_sha256 is not None:
        data['semantic_sha256'] = semantic_sha256
    payload = json.dumps(data, indent=2) + '\n'
    _atomic_write_text(path, payload)


def ensure_private_gitignore(root):
    """Ensure .looking-glass/.gitignore exists so runtime files stay ignored after git init."""
    path = _gitignore_path(root, create=True)
    if not path.exists():
        _atomic_write_text(path, PRIVATE_ONLY_GITIGNORE)
        return True
    return False


def _is_ignored(repo_root, rel_path):
    res = _git(repo_root, 'check-ignore', '--quiet', '--no-index', '--', rel_path, check=False, literal=False)
    return res.returncode == 0


def _ignore_source(repo_root, rel_path):
    res = _git(repo_root, 'check-ignore', '-v', '--no-index', '--', rel_path, check=False, literal=False)
    if res.returncode != 0:
        return None
    line = res.stdout.decode('utf-8', errors='replace').splitlines()
    if not line:
        return None
    meta, _, _ = line[0].partition('\t')
    match = re.match(r'^(.+):(\d+):(.*)$', meta)
    if not match:
        return None
    return match.group(1), int(match.group(2)), match.group(3)


def _replacement_rules_for_ignore_line(pattern):
    stripped = pattern.strip()
    if stripped in ('/.looking-glass', '/.looking-glass/'):
        return ['/.looking-glass/*', '!/.looking-glass/.gitignore', f'!/.looking-glass/{SNAPSHOT_NAME}']
    if stripped in ('.looking-glass', '.looking-glass/', '**/.looking-glass', '**/.looking-glass/'):
        return ['**/.looking-glass/*', '!**/.looking-glass/.gitignore', f'!**/.looking-glass/{SNAPSHOT_NAME}']
    match = re.fullmatch(r'(.*/\.looking-glass)/?', stripped)
    if match:
        base = match.group(1)
        return [f'{base}/*', f'!{base}/.gitignore', f'!{base}/{SNAPSHOT_NAME}']
    return None


def _unblock_repo_gitignore(repo_root, rel_path):
    info = _ignore_source(repo_root, rel_path)
    if not info:
        return None
    source, line_number, pattern = info
    source_path = Path(source)
    if not source_path.is_absolute():
        source_path = repo_root / source_path
    if source_path.is_symlink():
        raise Problem(f'Git ignores {rel_path} via symlinked ignore file {source}:{line_number}.')
    try:
        resolved = source_path.resolve(strict=True)
    except OSError as error:
        raise Problem(f'Git ignores {rel_path} via {source}:{line_number} ({pattern}).') from error
    if not resolved.is_relative_to(repo_root) or resolved.name != '.gitignore':
        raise Problem(
            f'Git ignores {rel_path} because of {source}:{line_number} ({pattern}). '
            f'Update that ignore rule so {rel_path} can be tracked.'
        )
    replacement = _replacement_rules_for_ignore_line(pattern)
    if replacement is None:
        raise Problem(
            f'Git ignores {rel_path} because of {source}:{line_number} ({pattern}). '
            f'Update that ignore rule so {rel_path} can be tracked.'
        )
    raw = resolved.read_bytes()
    newline = '\r\n' if b'\r\n' in raw else '\n'
    text = raw.decode('utf-8')
    lines = text.splitlines()
    index = line_number - 1
    if not 0 <= index < len(lines) or lines[index].strip() != pattern.strip():
        raise Problem(
            f'Git ignores {rel_path} because of {source}:{line_number} ({pattern}). '
            f'Update that ignore rule so {rel_path} can be tracked.'
        )
    lines[index:index + 1] = replacement
    updated = newline.join(lines) + (newline if text.endswith(('\n', '\r')) else '')
    _atomic_write_text(resolved, updated)
    return resolved.relative_to(repo_root).as_posix()


def ensure_sync_gitignore(root, repo_root):
    """Write .looking-glass/.gitignore for state.sql tracking and verify private files stay ignored."""
    root = database.root_path(root)
    rel = workspace_rel(root, repo_root)
    prefix = _prefix(rel)
    _atomic_write_text(_gitignore_path(root, create=True), MANAGED_SYNC_GITIGNORE)
    updated_files = []
    tracked_targets = (f'{prefix}{GITIGNORE_REL}', f'{prefix}{SNAPSHOT_REL}')
    for target in tracked_targets:
        for _ in range(3):
            if not _is_ignored(repo_root, target):
                break
            changed = _unblock_repo_gitignore(repo_root, target)
            if changed and changed not in updated_files:
                updated_files.append(changed)
        if _is_ignored(repo_root, target):
            info = _ignore_source(repo_root, target)
            detail = f' ({info[0]}:{info[1]} {info[2]})' if info else ''
            raise Problem(f'Git still ignores {target}{detail}. Update your ignore rules so it can be tracked.')
    for probe in PRIVATE_PROBES:
        private_target = f'{prefix}.looking-glass/{probe}'
        if not _is_ignored(repo_root, private_target):
            raise Problem(
                f'Safety check failed: {private_target} is not ignored by Git. '
                'Fix your .gitignore rules so private tokens, live databases, and uploads stay out of Git.'
            )
    return updated_files


def hooks_directory(repo_root):
    raw = _git(repo_root, 'rev-parse', '--git-path', 'hooks', literal=False).stdout.decode('utf-8', errors='replace').strip()
    path = Path(raw)
    if not path.is_absolute():
        path = (Path(repo_root) / path).resolve()
    custom = _git(repo_root, 'config', '--get', 'core.hooksPath', check=False, literal=False).stdout.decode('utf-8', errors='replace').strip() or None
    return path, custom


def _hook_block(hook_name):
    python_exec = shlex.quote(sys.executable)
    return '\n'.join([
        HOOK_START,
        f'if [ -x {python_exec} ]; then',
        f'  {python_exec} -m looking_glass.cli git hook {hook_name} "$@" || exit $?',
        'elif command -v looking-glass >/dev/null 2>&1; then',
        f'  looking-glass git hook {hook_name} "$@" || exit $?',
        'else',
        "  echo 'looking-glass: CLI not found; skipping Git sync hook.' >&2",
        'fi',
        HOOK_END,
    ])


def _is_bourne_shebang(first_line):
    if not first_line.startswith('#!'):
        return True
    target = first_line[2:].strip().split()
    if not target:
        return False
    binary = Path(target[0]).name
    if binary == 'env':
        # Handle `#!/usr/bin/env [-S] sh|bash|dash|zsh`
        args = [part for part in target[1:] if not part.startswith('-')]
        binary = Path(args[0]).name if args else ''
    return binary in ('sh', 'bash', 'dash', 'ash', 'ksh', 'zsh')


def _strip_hook_block(content):
    pattern = re.compile(
        r'(?:^|\n)' + re.escape(HOOK_START) + r'.*?' + re.escape(HOOK_END) + r'(?:\n|$)',
        re.DOTALL,
    )
    return pattern.sub('\n', content)


def install_hooks(repo_root):
    directory, _ = hooks_directory(repo_root)
    if directory.is_symlink():
        raise Problem(f'Refusing to install Git hooks through symlink: {directory}')
    directory.mkdir(parents=True, exist_ok=True)
    for name in MANAGED_HOOKS:
        hook_file = directory / name
        if hook_file.is_symlink():
            raise Problem(f'Refusing to modify symlinked Git hook: {hook_file}')
        block = _hook_block(name)
        if not hook_file.exists():
            content = f'#!/bin/sh\n{MANAGED_HOOK_HEADER}\n{block}\n'
            _atomic_write_text(hook_file, content, mode=0o755)
            continue
        try:
            existing = hook_file.read_text(encoding='utf-8')
        except UnicodeDecodeError as error:
            raise Problem(
                f'Existing {name} hook is not a UTF-8 shell script ({hook_file}). '
                f'Invoke `looking-glass git hook {name} "$@"` from it manually.'
            ) from error
        if HOOK_START in existing and HOOK_END in existing:
            start_idx = existing.index(HOOK_START)
            end_idx = existing.index(HOOK_END) + len(HOOK_END)
            if end_idx < start_idx:
                raise Problem(f'Malformed Looking Glass hook markers in {hook_file}.')
            updated = existing[:start_idx] + block + existing[end_idx:]
        else:
            lines = existing.splitlines(keepends=True)
            first = lines[0].rstrip('\r\n') if lines else ''
            if not _is_bourne_shebang(first):
                raise Problem(
                    f'Existing {name} hook uses an unsupported interpreter ({first}). '
                    f'Invoke `looking-glass git hook {name}` from it manually.'
                )
            if lines and lines[0].startswith('#!'):
                shebang = lines[0] if lines[0].endswith('\n') else lines[0] + '\n'
                rest = ''.join(lines[1:])
                updated = shebang + block + '\n' + rest
            else:
                updated = block + '\n' + existing
        current_mode = stat.S_IMODE(hook_file.stat().st_mode)
        _atomic_write_text(hook_file, updated, mode=current_mode | 0o111)
    return directory


def remove_hooks(repo_root):
    directory, _ = hooks_directory(repo_root)
    if not directory.is_dir() or directory.is_symlink():
        return
    for name in MANAGED_HOOKS:
        hook_file = directory / name
        if not hook_file.is_file() or hook_file.is_symlink():
            continue
        try:
            existing = hook_file.read_text(encoding='utf-8')
        except UnicodeDecodeError:
            continue
        if HOOK_START not in existing or HOOK_END not in existing:
            continue
        cleaned = _strip_hook_block(existing).strip('\n')
        is_managed_only = MANAGED_HOOK_HEADER in existing
        remaining_lines = [
            line for line in cleaned.splitlines()
            if line.strip() and not line.strip().startswith('#')
        ]
        if is_managed_only and not remaining_lines:
            hook_file.unlink(missing_ok=True)
        else:
            _atomic_write_text(hook_file, cleaned + '\n')


def hooks_status(repo_root):
    directory, custom = hooks_directory(repo_root)
    installed, missing = [], []
    for name in MANAGED_HOOKS:
        hook_file = directory / name
        present = False
        if hook_file.is_file() and not hook_file.is_symlink():
            try:
                text = hook_file.read_text(encoding='utf-8')
                present = HOOK_START in text and HOOK_END in text and os.access(hook_file, os.X_OK)
            except OSError:
                present = False
        (installed if present else missing).append(name)
    return dict(
        directory=str(directory),
        installed=installed,
        missing=missing,
        custom_hooks_path=custom,
    )


def configured_sync_roots(repo_root):
    result = _git(repo_root, 'config', '--local', '--get-all', SYNC_ROOT_KEY, check=False, literal=False)
    if result.returncode != 0:
        return []
    entries = []
    for line in result.stdout.decode('utf-8', errors='replace').splitlines():
        item = line.strip()
        if item and item not in entries:
            entries.append(item)
    return entries


def _set_sync_roots(repo_root, entries):
    _git(repo_root, 'config', '--local', '--unset-all', SYNC_ROOT_KEY, check=False, literal=False)
    for item in entries:
        _git(repo_root, 'config', '--local', '--add', SYNC_ROOT_KEY, item, literal=False)


def _db_fingerprint(root):
    db_file = database.state_path(root)
    if not db_file.is_file():
        return None
    wal_file = Path(str(db_file) + '-wal')
    info = db_file.stat()
    wal = wal_file.stat() if wal_file.is_file() else None
    return (
        info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns,
        (wal.st_size, wal.st_mtime_ns) if wal else None,
    )


def _cached_db_state(root):
    """Return (db_hash, semantic_hash, tables) using a stat-keyed cache."""
    fp = _db_fingerprint(root)
    if fp is None:
        return None, None, None
    key = str(Path(root).resolve())
    cached = _DB_HASH_CACHE.get(key)
    if cached and cached[0] == fp:
        return cached[1], cached[2], cached[3]
    try:
        sql, info = database.dump_text(root)
    except Exception:
        return None, None, None
    digest = _sha256_bytes(sql.encode('utf-8'))
    semantic = _semantic_hash(sql)
    _DB_HASH_CACHE[key] = (fp, digest, semantic, info['tables'])
    if len(_DB_HASH_CACHE) > 32:
        _DB_HASH_CACHE.pop(next(iter(_DB_HASH_CACHE)))
    return digest, semantic, info['tables']


def _tables_empty(tables):
    if not tables:
        return True
    return all(tables.get(name, 0) == 0 for name in CONTENT_TABLES)


def _compare_state(root):
    root = database.root_path(root)
    db_file = database.state_path(root)
    snap_file = snapshot_path(root)
    db_exists = db_file.is_file()
    snap_exists = snap_file.is_file()
    meta = read_sync_meta(root)
    base_hash = meta.get('snapshot_sha256')
    base_semantic = meta.get('semantic_sha256')
    file_bytes = snap_file.read_bytes() if snap_exists else None
    file_hash = _sha256_bytes(file_bytes) if file_bytes is not None else None
    file_semantic = None
    if file_bytes is not None:
        try:
            file_semantic = _semantic_hash(file_bytes.decode('utf-8'))
        except UnicodeDecodeError:
            file_semantic = None
    db_hash, db_semantic, tables = _cached_db_state(root) if db_exists else (None, None, None)

    if not db_exists and not snap_exists:
        state = 'no_database'
    elif not db_exists and snap_exists:
        state = 'snapshot_ahead'
    elif db_exists and not snap_exists:
        state = 'local_ahead'
    elif db_hash is None:
        state = 'error'
    elif db_hash == file_hash or (file_semantic is not None and db_semantic == file_semantic):
        state = 'in_sync'
    elif base_hash is not None:
        db_unchanged = db_hash == base_hash or (base_semantic is not None and db_semantic == base_semantic)
        if file_hash == base_hash:
            state = 'local_ahead'
        elif db_unchanged:
            state = 'snapshot_ahead'
        else:
            state = 'diverged'
    else:
        state = 'snapshot_ahead' if _tables_empty(tables) else 'diverged'

    return dict(
        state=state,
        database_exists=db_exists,
        snapshot_exists=snap_exists,
        db_hash=db_hash,
        db_semantic=db_semantic,
        file_hash=file_hash,
        file_semantic=file_semantic,
        base_hash=base_hash,
        tables=tables,
    )


def _snapshot_tracked_in_git(repo_root, rel):
    target = f'{_prefix(rel)}{SNAPSHOT_REL}'
    res = _git(repo_root, 'ls-files', '--error-unmatch', '--', target, check=False)
    return res.returncode == 0


def status(root):
    root = database.root_path(root)
    repo_root = git_root(root)
    compared = _compare_state(root)
    if repo_root is None:
        return dict(
            repository=False,
            git_root=None,
            workspace_rel=None,
            enabled=False,
            configured=False,
            tracked_snapshot=False,
            snapshot_path=SNAPSHOT_REL,
            hooks=dict(directory=None, installed=[], missing=list(MANAGED_HOOKS), custom_hooks_path=None),
            state='disabled',
            sync_state=compared['state'],
            database_exists=compared['database_exists'],
            snapshot_exists=compared['snapshot_exists'],
            gitignore_ok=False,
            gitignore_issue=None,
        )
    rel = workspace_rel(root, repo_root)
    prefix = _prefix(rel)
    roots = configured_sync_roots(repo_root)
    configured = rel in roots
    hooks = hooks_status(repo_root)
    enabled = configured and not hooks['missing']
    tracked = _snapshot_tracked_in_git(repo_root, rel)

    gitignore_ok = True
    gitignore_issue = None
    for target in (f'{prefix}{GITIGNORE_REL}', f'{prefix}{SNAPSHOT_REL}'):
        if _is_ignored(repo_root, target):
            gitignore_ok = False
            info = _ignore_source(repo_root, target)
            gitignore_issue = f'{target} is ignored by {info[0]}:{info[1]}' if info else f'{target} is ignored by Git'
            break
    if gitignore_ok:
        for probe in ('token', 'state.sqlite3'):
            target = f'{prefix}.looking-glass/{probe}'
            if not _is_ignored(repo_root, target):
                gitignore_ok = False
                gitignore_issue = f'{target} is not ignored by Git'
                break

    if enabled:
        effective_state = compared['state']
    elif tracked or compared['snapshot_exists']:
        effective_state = 'needs_enable'
    else:
        effective_state = 'disabled'

    return dict(
        repository=True,
        git_root=str(repo_root),
        workspace_rel=rel,
        enabled=enabled,
        configured=configured,
        tracked_snapshot=tracked,
        snapshot_path=SNAPSHOT_REL,
        hooks=hooks,
        state=effective_state,
        sync_state=compared['state'],
        database_exists=compared['database_exists'],
        snapshot_exists=compared['snapshot_exists'],
        gitignore_ok=gitignore_ok,
        gitignore_issue=gitignore_issue,
    )


def _restore_via_running_server(root, *, force=False, server_url=None):
    """If looking-glass serve is running for root, ask it to restore live under its lock."""
    root = database.root_path(root)
    token_file = root / '.looking-glass' / 'token'
    if not token_file.is_file() or token_file.is_symlink():
        return None
    url = None
    if server_url:
        url = local_url(server_url)
    else:
        for item in known_projects():
            if item['root'] == str(root):
                try:
                    url = local_url(item['url'])
                except ValueError:
                    url = None
                break
    if not url:
        return None
    token = token_file.read_text(encoding='utf-8').strip()
    headers = {'X-Looking-Glass-Token': token, 'Content-Type': 'application/json'}
    try:
        probe = Request(url + '/api/project', headers={'X-Looking-Glass-Token': token}, method='GET')
        with urlopen(probe, timeout=1.5) as response:
            project = json.load(response)
        if project.get('root') != str(root):
            return None
    except (OSError, URLError, HTTPError, ValueError):
        return None
    request = Request(
        url + '/api/git/sync/restore',
        data=json.dumps({'force': bool(force)}).encode('utf-8'),
        headers=headers,
        method='POST',
    )
    try:
        with urlopen(request, timeout=15) as response:
            payload = json.load(response)
            payload['live_reload'] = True
            return payload
    except HTTPError as error:
        raw = error.read().decode('utf-8', errors='replace')
        try:
            message = json.loads(raw).get('error') or raw
        except ValueError:
            message = raw
        raise Problem(message or 'Live restore failed.', error.code) from error


def export_snapshot(root, *, force=False):
    root = database.root_path(root)
    if not database.state_path(root).is_file():
        raise Problem('No Looking Glass database exists in this directory yet.')
    compared = _compare_state(root)
    if not force and compared['state'] in ('diverged', 'snapshot_ahead'):
        raise Problem(
            f'{SNAPSHOT_REL} has external changes that have not been restored yet. '
            'Restore the snapshot first, or force export to overwrite it with local state.',
            409,
        )
    target = snapshot_path(root)
    _meta_dir(root, create=True)
    result = database.dump_file(root, target)
    raw = target.read_bytes()
    file_hash = _sha256_bytes(raw)
    write_sync_meta(root, file_hash, _semantic_hash(raw.decode('utf-8')))
    _DB_HASH_CACHE.pop(str(root), None)
    return dict(
        ok=True,
        action='exported',
        snapshot_path=SNAPSHOT_REL,
        changed=compared['file_hash'] != file_hash,
        tables=result['tables'],
        snapshot_sha256=file_hash,
    )


def restore_snapshot(root, *, force=False, live_workspace=None, server_url=None):
    root = database.root_path(root)
    snap_file = snapshot_path(root)
    if not snap_file.is_file():
        raise Problem(f'No snapshot found at {SNAPSHOT_REL}.', 404)
    try:
        sql = snap_file.read_text(encoding='utf-8')
    except UnicodeDecodeError as error:
        raise Problem(f'{SNAPSHOT_REL} is not valid UTF-8.') from error
    file_hash = _sha256_bytes(sql.encode('utf-8'))
    file_semantic = _semantic_hash(sql)
    compared = _compare_state(root)
    if not force and compared['state'] in ('diverged', 'local_ahead'):
        raise Problem(
            'Local Looking Glass state has unsynced changes. '
            'Export first, or use force restore (which saves a local SQLite backup before replacing state).',
            409,
        )
    if compared['state'] == 'in_sync':
        write_sync_meta(root, file_hash, compared['db_semantic'] or file_semantic)
        return dict(
            ok=True,
            action='in_sync',
            changed=False,
            backup=None,
            live_reload=live_workspace is not None,
            tables=compared['tables'] or {},
            snapshot_sha256=file_hash,
        )
    if live_workspace is not None:
        restored = live_workspace.restore_sql(sql, force=True)
        _DB_HASH_CACHE.pop(str(root), None)
        _, db_semantic, _ = _cached_db_state(root)
        write_sync_meta(root, file_hash, db_semantic or file_semantic)
        return dict(
            ok=True,
            action='restored',
            changed=True,
            backup=restored['backup'],
            live_reload=True,
            state_generation=restored['state_generation'],
            tables=restored['tables'],
            snapshot_sha256=file_hash,
        )
    live = _restore_via_running_server(root, force=force, server_url=server_url)
    if live is not None:
        return live
    try:
        restored = database.restore(root, sql, force=True)
    except ValueError as error:
        raise Problem(str(error), 409) from error
    _DB_HASH_CACHE.pop(str(root), None)
    write_sync_meta(root, file_hash, file_semantic)
    return dict(
        ok=True,
        action='restored',
        changed=True,
        backup=restored['backup'],
        live_reload=False,
        tables=restored['tables'],
        snapshot_sha256=file_hash,
    )


def bootstrap_from_snapshot(root):
    """On a fresh clone with .looking-glass/state.sql and no local state.sqlite3, restore automatically."""
    root = database.root_path(root)
    db_file = database.state_path(root)
    snap_file = snapshot_path(root)
    if db_file.exists() or not snap_file.is_file():
        return False
    try:
        sql = snap_file.read_text(encoding='utf-8')
    except UnicodeDecodeError as error:
        raise Problem(f'Cannot bootstrap workspace from {SNAPSHOT_REL}: invalid UTF-8.') from error
    try:
        database.restore(root, sql, force=False, acquire_lock=False)
    except ValueError as error:
        raise Problem(f'Cannot bootstrap workspace from {SNAPSHOT_REL}: {error}') from error
    write_sync_meta(root, _sha256_bytes(sql.encode('utf-8')), _semantic_hash(sql))
    _DB_HASH_CACHE.pop(str(root), None)
    return True


def record_synced_database(root):
    """Refresh semantic baseline after post-bootstrap schema initialization."""
    snap_file = snapshot_path(root)
    if not snap_file.is_file() or not database.state_path(root).is_file():
        return
    _DB_HASH_CACHE.pop(str(database.root_path(root)), None)
    file_hash = _sha256_bytes(snap_file.read_bytes())
    _, db_semantic, _ = _cached_db_state(root)
    if db_semantic:
        write_sync_meta(root, file_hash, db_semantic)


def enable(root, *, init_git=False, name=None, email=None, live_workspace=None):
    root = database.root_path(root)
    repo_root = git_root(root)
    initialized_git = False
    if repo_root is None:
        if not init_git:
            raise Problem('This directory does not belong to a Git repository. Initialize Git first or pass --init.')
        _git(root, 'init', literal=False)
        repo_root = git_root(root)
        initialized_git = True
    if name is not None or email is not None:
        set_identity(root, name, email)
    updated_ignores = ensure_sync_gitignore(root, repo_root)
    rel = workspace_rel(root, repo_root)
    roots = configured_sync_roots(repo_root)
    if rel not in roots:
        roots.append(rel)
        _set_sync_roots(repo_root, roots)
    hooks_dir = install_hooks(repo_root)

    compared = _compare_state(root)
    action_taken = 'in_sync'
    backup = None
    if compared['state'] == 'snapshot_ahead':
        resumed = restore_snapshot(root, force=True, live_workspace=live_workspace)
        action_taken = resumed['action']
        backup = resumed.get('backup')
    elif compared['state'] == 'local_ahead':
        export_snapshot(root, force=False)
        action_taken = 'exported'
    elif compared['state'] == 'in_sync':
        if compared['file_hash']:
            write_sync_meta(root, compared['file_hash'], compared['db_semantic'] or compared['file_semantic'])
        action_taken = 'in_sync'
    elif compared['state'] == 'no_database':
        action_taken = 'ready'
    else:
        action_taken = 'diverged'

    result = status(root)
    result.update(
        initialized_git=initialized_git,
        updated_ignores=updated_ignores,
        hooks_directory=str(hooks_dir),
        action_taken=action_taken,
        backup=backup,
    )
    return result


def disable(root):
    root = database.root_path(root)
    repo_root = git_root(root)
    if repo_root is None:
        raise Problem('This directory does not belong to a Git repository.')
    rel = workspace_rel(root, repo_root)
    roots = [item for item in configured_sync_roots(repo_root) if item != rel]
    _set_sync_roots(repo_root, roots)
    if not roots:
        remove_hooks(repo_root)
    _atomic_write_text(_gitignore_path(root, create=True), PRIVATE_ONLY_GITIGNORE)
    return status(root)


def sync(root, *, prefer=None, live_workspace=None, server_url=None):
    """Smart 3-way sync between local SQLite state and .looking-glass/state.sql."""
    root = database.root_path(root)
    compared = _compare_state(root)
    if prefer == 'local':
        return export_snapshot(root, force=True)
    if prefer == 'snapshot':
        return restore_snapshot(root, force=True, live_workspace=live_workspace, server_url=server_url)
    if compared['state'] == 'in_sync':
        if compared['file_hash']:
            write_sync_meta(root, compared['file_hash'], compared['db_semantic'] or compared['file_semantic'])
        return dict(ok=True, action='in_sync', changed=False, snapshot_path=SNAPSHOT_REL, backup=None)
    if compared['state'] == 'local_ahead':
        return export_snapshot(root, force=False)
    if compared['state'] == 'snapshot_ahead':
        return restore_snapshot(root, force=False, live_workspace=live_workspace, server_url=server_url)
    if compared['state'] == 'no_database':
        return dict(ok=True, action='no_database', changed=False, snapshot_path=SNAPSHOT_REL, backup=None)
    raise Problem(
        f'Local Looking Glass state and {SNAPSHOT_REL} both changed independently. '
        'Choose --prefer-local to keep local state or --prefer-snapshot to back up and load the Git snapshot.',
        409,
    )


def get_identity(directory):
    name = _git(directory, 'config', '--get', 'user.name', check=False, literal=False).stdout.decode('utf-8', errors='replace').strip()
    email = _git(directory, 'config', '--get', 'user.email', check=False, literal=False).stdout.decode('utf-8', errors='replace').strip()
    return dict(configured=bool(name and email), name=name, email=email)


def set_identity(directory, name, email):
    if git_root(directory) is None:
        raise Problem('Initialize Git before setting a repository identity.')
    if not isinstance(name, str) or not isinstance(email, str):
        raise Problem('Enter both a Git name and email address.')
    name, email = name.strip(), email.strip()
    if not name or not email or len(name) > 200 or len(email) > 200:
        raise Problem('Git name and email must each be 1–200 characters.')
    if any(ch in value for value in (name, email) for ch in ('\n', '\r', '\0')):
        raise Problem('Git name and email must be single-line values.')
    _git(directory, 'config', '--local', 'user.name', name, literal=False)
    _git(directory, 'config', '--local', 'user.email', email, literal=False)
    return get_identity(directory)


def _git_operation_in_progress(repo_root):
    for marker in ('MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD'):
        if _git(repo_root, 'rev-parse', '--verify', '--quiet', marker, check=False, literal=False).returncode == 0:
            return marker
    for folder in ('rebase-merge', 'rebase-apply'):
        path = Path(_git(repo_root, 'rev-parse', '--git-path', folder, literal=False).stdout.decode('utf-8', errors='replace').strip())
        if not path.is_absolute():
            path = repo_root / path
        if path.exists():
            return folder
    return None


def _run_pre_commit(repo_root, sync_roots):
    in_progress = _git_operation_in_progress(repo_root)
    for rel in sync_roots:
        ws_root = (repo_root / rel).resolve()
        if not ws_root.is_dir():
            continue
        prefix = _prefix(rel)
        snap_rel = f'{prefix}{SNAPSHOT_REL}'
        ignore_rel = f'{prefix}{GITIGNORE_REL}'
        snap_file = snapshot_path(ws_root)

        if in_progress:
            # Never overwrite a conflict resolution during merge/rebase/cherry-pick;
            # validate the staged index blob so conflict markers cannot be committed.
            staged = _git(repo_root, 'diff', '--cached', '--name-only', '--', snap_rel, check=False).stdout
            if staged:
                blob = _git(repo_root, 'show', f':{snap_rel}', check=False, literal=False)
                if blob.returncode == 0:
                    try:
                        database.validate_sql(blob.stdout.decode('utf-8'))
                    except (UnicodeDecodeError, ValueError) as error:
                        raise Problem(
                            f'Cannot commit invalid {snap_rel} during {in_progress}: {error}. '
                            'Resolve the snapshot by picking one complete version before committing.'
                        ) from error
            continue

        if not database.state_path(ws_root).is_file():
            continue

        compared = _compare_state(ws_root)
        if compared['state'] == 'diverged':
            raise Problem(
                f'Looking Glass state and {snap_rel} both changed independently. '
                'Run `looking-glass git sync --prefer-local` or `looking-glass git sync --prefer-snapshot` before committing '
                '(or pass --no-verify to skip).'
            )
        if compared['state'] == 'snapshot_ahead':
            raise Problem(
                f'{snap_rel} has unrestored changes from Git. '
                'Run `looking-glass git restore` first, or `looking-glass git export --force` to keep local state '
                '(or pass --no-verify to skip).'
            )
        export_snapshot(ws_root, force=False)
        ensure_sync_gitignore(ws_root, repo_root)
        to_stage = []
        for candidate in (ignore_rel, snap_rel):
            tracked = _git(repo_root, 'ls-files', '--error-unmatch', '--', candidate, check=False).returncode == 0
            if not tracked:
                to_stage.append(candidate)
            else:
                diff = _git(repo_root, 'diff', '--quiet', '--', candidate, check=False)
                if diff.returncode != 0:
                    to_stage.append(candidate)
        if to_stage:
            _git(repo_root, 'add', '--', *to_stage)


def _run_post_update(repo_root, sync_roots, hook_name):
    messages = []
    for rel in sync_roots:
        ws_root = (repo_root / rel).resolve()
        if not ws_root.is_dir():
            continue
        snap_file = snapshot_path(ws_root)
        if not snap_file.is_file():
            continue
        prefix = _prefix(rel)
        snap_rel = f'{prefix}{SNAPSHOT_REL}'
        compared = _compare_state(ws_root)
        if compared['state'] == 'in_sync':
            if compared['file_hash']:
                write_sync_meta(ws_root, compared['file_hash'], compared['db_semantic'] or compared['file_semantic'])
            continue
        if compared['state'] == 'snapshot_ahead':
            try:
                result = restore_snapshot(ws_root, force=False)
            except Problem as error:
                messages.append(f'looking-glass ({hook_name}): could not restore {snap_rel}: {error}')
                continue
            if result.get('changed'):
                suffix = ' (reloaded running server)' if result.get('live_reload') else ''
                messages.append(f'looking-glass: synced state from {snap_rel}{suffix}.')
        elif compared['state'] == 'diverged':
            messages.append(
                f'looking-glass ({hook_name}): {snap_rel} changed in Git while local state also has unsynced edits. '
                'Kept local database untouched; resolve in Changes & checkpoints or run '
                '`looking-glass git sync --prefer-snapshot` / `--prefer-local`.'
            )
    return messages


def run_hook(hook_name, hook_args=(), cwd=None):
    if hook_name not in MANAGED_HOOKS:
        raise Problem(f'Unsupported Git sync hook: {hook_name}')
    if os.environ.get('LOOKING_GLASS_NO_GIT_SYNC', '').strip().lower() in ('1', 'true', 'yes'):
        return []
    repo_root = git_root(cwd or Path.cwd())
    if repo_root is None:
        return []
    sync_roots = configured_sync_roots(repo_root)
    if not sync_roots:
        return []
    if hook_name == 'pre-commit':
        _run_pre_commit(repo_root, sync_roots)
        return []
    return _run_post_update(repo_root, sync_roots, hook_name)
