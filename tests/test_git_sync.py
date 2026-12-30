"""Observable contracts for automated Git version control and state sync."""
import io
import json
import os
import socket
import stat
import subprocess
import sys
import time
from pathlib import Path
from urllib.error import URLError
from urllib.request import Request, urlopen

import pytest
from PIL import Image

from looking_glass import database, git_sync
from looking_glass.app import create_app
from looking_glass.revisions import Revisions
from looking_glass.workspace import Problem, Workspace


def run_git(cwd, *args, env=None, check=True):
    merged = {**os.environ, **(env or {})}
    return subprocess.run(
        ['git', '-C', str(cwd), *args],
        capture_output=True,
        text=True,
        env=merged,
        check=check,
        timeout=20,
    )


def run_cli(cwd, *args, env=None):
    merged = {
        **os.environ,
        'PYTHONPATH': str(Path(__file__).resolve().parents[1]),
        **(env or {}),
    }
    return subprocess.run(
        [sys.executable, '-m', 'looking_glass.cli', *args],
        cwd=cwd,
        capture_output=True,
        text=True,
        env=merged,
        timeout=20,
    )


def populate_workspace(root):
    (root / 'notes.md').write_text('# Plan\n\nImportant passage here.\n', encoding='utf-8')
    ws = Workspace(root)
    file = ws.read('notes.md')
    start = file['content'].index('Important passage')
    thread = ws.create_thread('notes.md', start, start + len('Important passage'), 'Initial note', 'Human', file['version'])
    ws.reply(thread['id'], 'Agent reply', 'Agent')
    draft = ws.reviews.start('notes.md', file['version'])
    ws.reviews.update(draft['id'], draft['version'], [dict(start=0, end=0, insert='Draft heading\n')], 'Agent', 'agent')
    ws.attachments.add(thread['id'], io.BytesIO(b'private upload bytes'), 'secret.bin')
    image = io.BytesIO()
    Image.new('RGB', (2, 2), 'purple').save(image, 'PNG')
    image.seek(0)
    ws.images.add(image, 'diagram.png')
    board = ws.tasks.read()
    ws.tasks.mutate(dict(action='create', revision=board['revision'], title='Ship Git sync', status='backlog', author='Human'))
    return ws


def test_init_protects_private_runtime_files_and_sets_identity(tmp_path):
    (tmp_path / 'readme.md').write_text('Hello\n', encoding='utf-8')
    ws = Workspace(tmp_path)
    rev = Revisions(ws)
    assert not rev.status()['repository']

    status = rev.init(name='Test User', email='test@example.invalid', enable_sync=False)
    assert status['repository'] is True
    assert status['identity'] == dict(configured=True, name='Test User', email='test@example.invalid')
    assert status['sync']['enabled'] is False
    assert (tmp_path / '.looking-glass' / '.gitignore').is_file()

    # Private runtime files must remain ignored even if the user runs `git add .`.
    run_git(tmp_path, 'add', '.')
    staged = run_git(tmp_path, 'diff', '--cached', '--name-only').stdout.splitlines()
    assert staged == ['readme.md']
    assert not any('.looking-glass' in p for p in staged)


def test_enable_rewrites_blocking_root_gitignore_and_keeps_private_files_ignored(tmp_path):
    (tmp_path / '.gitignore').write_bytes(b'# existing\r\n.looking-glass/\r\n*.log\r\n')
    populate_workspace(tmp_path)
    run_git(tmp_path, 'init')
    run_git(tmp_path, 'config', 'user.name', 'Test User')
    run_git(tmp_path, 'config', 'user.email', 'test@example.invalid')

    result = git_sync.enable(tmp_path)
    assert result['enabled'] is True
    assert result['gitignore_ok'] is True
    assert result['updated_ignores'] == ['.gitignore']
    assert result['action_taken'] == 'exported'

    # Preserves CRLF and surrounding rules while unblocking .looking-glass/state.sql only.
    raw = (tmp_path / '.gitignore').read_bytes()
    assert b'\r\n' in raw
    text = raw.decode('utf-8')
    assert '# existing' in text and '*.log' in text
    assert '**/.looking-glass/*' in text
    assert '!**/.looking-glass/state.sql' in text

    # Staging everything must include state.sql + .looking-glass/.gitignore and NEVER secrets/live DB/uploads.
    run_git(tmp_path, 'add', '.')
    staged = set(run_git(tmp_path, 'diff', '--cached', '--name-only').stdout.splitlines())
    assert '.looking-glass/.gitignore' in staged
    assert '.looking-glass/state.sql' in staged
    assert '.looking-glass/token' not in staged
    assert '.looking-glass/state.sqlite3' not in staged
    assert not any(p.startswith('.looking-glass/attachments/') for p in staged)
    assert not any(p.startswith('.looking-glass/images/') for p in staged)


def test_hooks_preserve_existing_user_shell_hooks_and_clean_up_on_disable(tmp_path):
    populate_workspace(tmp_path)
    run_git(tmp_path, 'init')
    run_git(tmp_path, 'config', 'user.name', 'Test User')
    run_git(tmp_path, 'config', 'user.email', 'test@example.invalid')

    hooks_dir = tmp_path / '.git' / 'hooks'
    marker_file = tmp_path / 'user-hook-ran.txt'
    user_pre_commit = hooks_dir / 'pre-commit'
    user_pre_commit.write_text(
        f'#!/bin/sh\necho ran >> "{marker_file}"\nexit 0\n',
        encoding='utf-8',
    )
    user_pre_commit.chmod(0o755)

    git_sync.enable(tmp_path)
    # Re-enabling is idempotent and must not duplicate hook blocks.
    git_sync.enable(tmp_path)
    pre_text = user_pre_commit.read_text(encoding='utf-8')
    assert pre_text.count(git_sync.HOOK_START) == 1
    assert f'echo ran >> "{marker_file}"' in pre_text

    # Committing runs BOTH Looking Glass sync and the pre-existing user hook.
    run_git(tmp_path, 'add', 'notes.md')
    run_git(tmp_path, 'commit', '-m', 'Initial commit')
    assert marker_file.read_text(encoding='utf-8').strip() == 'ran'
    committed = set(run_git(tmp_path, 'show', '--pretty=', '--name-only', 'HEAD').stdout.splitlines())
    assert '.looking-glass/state.sql' in committed
    assert '.looking-glass/.gitignore' in committed

    # Disabling removes our managed hooks completely and restores the user's hook intact.
    disabled = git_sync.disable(tmp_path)
    assert disabled['enabled'] is False
    assert user_pre_commit.is_file()
    restored_text = user_pre_commit.read_text(encoding='utf-8')
    assert git_sync.HOOK_START not in restored_text
    assert f'echo ran >> "{marker_file}"' in restored_text
    assert not (hooks_dir / 'post-merge').exists()
    assert not (hooks_dir / 'post-checkout').exists()
    assert (tmp_path / '.looking-glass' / '.gitignore').read_text(encoding='utf-8') == git_sync.PRIVATE_ONLY_GITIGNORE


def test_non_shell_existing_hook_is_rejected_without_modification(tmp_path):
    populate_workspace(tmp_path)
    run_git(tmp_path, 'init')
    hook = tmp_path / '.git' / 'hooks' / 'pre-commit'
    original = '#!/usr/bin/env python3\nprint("custom")\n'
    hook.write_text(original, encoding='utf-8')
    hook.chmod(0o755)

    with pytest.raises(Problem, match='unsupported interpreter'):
        git_sync.enable(tmp_path)
    assert hook.read_text(encoding='utf-8') == original


def test_two_machine_git_workflow_with_automatic_bootstrap_pull_and_branch_checkout(tmp_path):
    remote = tmp_path / 'remote.git'
    run_git(tmp_path, 'init', '--bare', str(remote))

    machine_a = tmp_path / 'machine-a'
    machine_a.mkdir()
    ws_a = populate_workspace(machine_a)

    # Single CLI command initializes Git, sets identity, enables hooks, and exports state.sql.
    enabled = run_cli(
        machine_a, 'git', 'enable', '--init', '--name', 'Alice', '--email', 'alice@example.invalid'
    )
    assert enabled.returncode == 0, enabled.stderr
    assert json.loads(enabled.stdout)['enabled'] is True

    run_git(machine_a, 'add', 'notes.md')
    run_git(machine_a, 'commit', '-m', 'Initial project state')
    run_git(machine_a, 'remote', 'add', 'origin', str(remote))
    branch = run_git(machine_a, 'rev-parse', '--abbrev-ref', 'HEAD').stdout.strip()
    run_git(machine_a, 'push', '-u', 'origin', branch)

    # Verify private runtime files were never committed.
    tree_files = set(run_git(machine_a, 'ls-tree', '-r', '--name-only', 'HEAD').stdout.splitlines())
    assert '.looking-glass/state.sql' in tree_files
    assert '.looking-glass/.gitignore' in tree_files
    assert '.looking-glass/token' not in tree_files
    assert '.looking-glass/state.sqlite3' not in tree_files

    # Machine B clones and opens Workspace directly: state bootstraps automatically with zero manual commands!
    machine_b = tmp_path / 'machine-b'
    run_git(tmp_path, 'clone', str(remote), str(machine_b))
    assert not (machine_b / '.looking-glass' / 'state.sqlite3').exists()
    ws_b = Workspace(machine_b)
    assert ws_b.token != ws_a.token
    assert ws_b.get_thread(1)['messages'][0]['body'] == 'Initial note'
    assert ws_b.tasks.read()['cards'][0]['title'] == 'Ship Git sync'

    # Machine B enables hooks once.
    enabled_b = run_cli(machine_b, 'git', 'enable', '--name', 'Bob', '--email', 'bob@example.invalid')
    assert enabled_b.returncode == 0, enabled_b.stderr
    assert json.loads(enabled_b.stdout)['enabled'] is True

    # Machine A adds a new reply and commits -> pre-commit automatically exports & stages state.sql.
    ws_a.reply(1, 'Follow-up from Machine A', 'Alice')
    (machine_a / 'notes.md').write_text('# Plan\n\nImportant passage here.\nUpdated.\n', encoding='utf-8')
    run_git(machine_a, 'add', 'notes.md')
    run_git(machine_a, 'commit', '-m', 'Add follow-up')
    run_git(machine_a, 'push')

    # Machine B runs plain `git pull` -> post-merge hook automatically restores SQLite state!
    pulled = run_git(machine_b, 'pull')
    assert 'synced state from .looking-glass/state.sql' in pulled.stderr
    assert ws_b.get_thread(1)['messages'][-1]['body'] == 'Follow-up from Machine A'

    # Branch checkout switches Looking Glass state automatically via post-checkout hook!
    run_git(machine_b, 'checkout', '-b', 'experiment')
    ws_b.reply(1, 'Branch-only note', 'Bob')
    (machine_b / 'branch.txt').write_text('branch\n', encoding='utf-8')
    run_git(machine_b, 'add', 'branch.txt')
    run_git(machine_b, 'commit', '-m', 'Branch commit')
    assert ws_b.get_thread(1)['messages'][-1]['body'] == 'Branch-only note'

    run_git(machine_b, 'checkout', branch)
    assert ws_b.get_thread(1)['messages'][-1]['body'] == 'Follow-up from Machine A'
    run_git(machine_b, 'checkout', 'experiment')
    assert ws_b.get_thread(1)['messages'][-1]['body'] == 'Branch-only note'


def test_divergence_blocks_clobber_and_supports_explicit_resolution(tmp_path):
    remote = tmp_path / 'remote.git'
    run_git(tmp_path, 'init', '--bare', str(remote))
    a = tmp_path / 'a'
    a.mkdir()
    ws_a = populate_workspace(a)
    git_sync.enable(a, init_git=True, name='Alice', email='alice@example.invalid')
    run_git(a, 'add', 'notes.md')
    run_git(a, 'commit', '-m', 'Base')
    branch = run_git(a, 'rev-parse', '--abbrev-ref', 'HEAD').stdout.strip()
    run_git(a, 'remote', 'add', 'origin', str(remote))
    run_git(a, 'push', '-u', 'origin', branch)

    b = tmp_path / 'b'
    run_git(tmp_path, 'clone', str(remote), str(b))
    ws_b = Workspace(b)
    git_sync.enable(b, name='Bob', email='bob@example.invalid')

    # Machine A commits a change and pushes.
    ws_a.reply(1, 'Reply from A', 'Alice')
    (a / 'a.txt').write_text('a\n', encoding='utf-8')
    run_git(a, 'add', 'a.txt')
    run_git(a, 'commit', '-m', 'Commit from A')
    run_git(a, 'push')

    # Machine B ALSO edits local Looking Glass state without committing first.
    ws_b.reply(1, 'Unsynced reply from B', 'Bob')
    pulled = run_git(b, 'pull')
    # post-merge must NOT silently destroy B's uncommitted local DB edits!
    assert 'diverged' in pulled.stderr or 'unsynced edits' in pulled.stderr
    assert ws_b.get_thread(1)['messages'][-1]['body'] == 'Unsynced reply from B'
    assert git_sync.status(b)['state'] == 'diverged'

    # pre-commit refuses to overwrite state.sql while diverged.
    (b / 'b.txt').write_text('b\n', encoding='utf-8')
    run_git(b, 'add', 'b.txt')
    blocked = run_git(b, 'commit', '-m', 'Blocked while diverged', check=False)
    assert blocked.returncode != 0
    assert 'both changed independently' in blocked.stderr

    # Resolving with --prefer-snapshot saves a local SQLite backup and loads A's state.
    resolved = run_cli(b, 'git', 'sync', '--prefer-snapshot')
    assert resolved.returncode == 0, resolved.stderr
    payload = json.loads(resolved.stdout)
    assert payload['backup'] and Path(payload['backup']).is_file()
    assert ws_b.get_thread(1)['messages'][-1]['body'] == 'Reply from A'
    assert git_sync.status(b)['state'] == 'in_sync'


def test_post_merge_live_reloads_running_server_without_restart(tmp_path):
    remote = tmp_path / 'remote.git'
    run_git(tmp_path, 'init', '--bare', str(remote))
    a = tmp_path / 'a'
    a.mkdir()
    ws_a = populate_workspace(a)
    git_sync.enable(a, init_git=True, name='Alice', email='alice@example.invalid')
    run_git(a, 'add', 'notes.md')
    run_git(a, 'commit', '-m', 'Base')
    branch = run_git(a, 'rev-parse', '--abbrev-ref', 'HEAD').stdout.strip()
    run_git(a, 'remote', 'add', 'origin', str(remote))
    run_git(a, 'push', '-u', 'origin', branch)

    b = tmp_path / 'b'
    run_git(tmp_path, 'clone', str(remote), str(b))
    git_sync.enable(b, name='Bob', email='bob@example.invalid')

    config_dir = tmp_path / 'xdg-config'
    config_dir.mkdir()
    env = {
        **os.environ,
        'PYTHONPATH': str(Path(__file__).resolve().parents[1]),
        'LOOKING_GLASS_CONFIG_DIR': str(config_dir),
    }

    with socket.socket() as listener:
        listener.bind(('127.0.0.1', 0))
        port = listener.getsockname()[1]
    url = f'http://127.0.0.1:{port}'
    server = subprocess.Popen(
        [sys.executable, '-m', 'looking_glass.cli', 'serve', str(b), '--port', str(port)],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.PIPE,
        env=env,
    )
    try:
        deadline = time.monotonic() + 10
        while True:
            try:
                with urlopen(url, timeout=1):
                    break
            except (URLError, TimeoutError):
                assert server.poll() is None, server.stderr.read().decode()
                assert time.monotonic() < deadline
                time.sleep(0.03)

        token = (b / '.looking-glass' / 'token').read_text(encoding='utf-8').strip()
        headers = {'X-Looking-Glass-Token': token}

        # Confirm initial state generation is 0.
        with urlopen(Request(url + '/api/discussions?path=notes.md&scope=file', headers=headers), timeout=5) as resp:
            assert resp.headers.get('X-Looking-Glass-State-Generation') == '0'
            initial = json.load(resp)
            assert len(initial['threads'][0]['messages']) == 2

        # Machine A adds a new reply and pushes.
        ws_a.reply(1, 'Live reloaded reply from A', 'Alice')
        (a / 'extra.txt').write_text('extra\n', encoding='utf-8')
        run_git(a, 'add', 'extra.txt')
        run_git(a, 'commit', '-m', 'Push live reply')
        run_git(a, 'push')

        # Machine B runs `git pull` WHILE `looking-glass serve` IS STILL RUNNING!
        pulled = run_git(b, 'pull', env=env)
        assert 'reloaded running server' in pulled.stderr

        # The running server serves the restored reply immediately and bumps state generation.
        with urlopen(Request(url + '/api/discussions?path=notes.md&scope=file', headers=headers), timeout=5) as resp:
            assert resp.headers.get('X-Looking-Glass-State-Generation') == '1'
            updated = json.load(resp)
            assert updated['threads'][0]['messages'][-1]['body'] == 'Live reloaded reply from A'
    finally:
        server.terminate()
        server.wait(timeout=5)


def test_checkpoint_include_state_preserves_unrelated_staged_work_and_allows_state_only(tmp_path):
    ws = populate_workspace(tmp_path)
    (tmp_path / 'staged.txt').write_text('base\n', encoding='utf-8')
    rev = Revisions(ws)
    rev.init(name='Tester', email='tester@example.invalid', enable_sync=True)
    run_git(tmp_path, 'add', 'notes.md', 'staged.txt', '.looking-glass/.gitignore', '.looking-glass/state.sql')
    run_git(tmp_path, 'commit', '-m', 'Initial')

    # Stage unrelated work in index, then add a Looking Glass reply and create a state-only checkpoint.
    (tmp_path / 'staged.txt').write_text('staged unrelated\n', encoding='utf-8')
    run_git(tmp_path, 'add', 'staged.txt')
    ws.reply(1, 'State-only checkpoint reply', 'Tester')

    result = rev.checkpoint([], 'Checkpoint discussions only', include_state=True)
    assert result['included_state'] is True
    assert '.looking-glass/state.sql' in result['paths']
    assert run_git(tmp_path, 'diff', '--cached', '--name-only').stdout.strip() == 'staged.txt'
    committed_sql = run_git(tmp_path, 'show', 'HEAD:.looking-glass/state.sql').stdout
    assert 'State-only checkpoint reply' in committed_sql
    assert run_git(tmp_path, 'show', 'HEAD:staged.txt').stdout.strip() == 'base'


def test_subdirectory_workspace_inside_git_repository(tmp_path):
    run_git(tmp_path, 'init')
    run_git(tmp_path, 'config', 'user.name', 'Test User')
    run_git(tmp_path, 'config', 'user.email', 'test@example.invalid')
    (tmp_path / '.gitignore').write_text('.looking-glass/\n', encoding='utf-8')
    nested = tmp_path / 'docs-ws'
    nested.mkdir()
    populate_workspace(nested)

    res = git_sync.enable(nested)
    assert res['enabled'] is True
    assert res['workspace_rel'] == 'docs-ws'
    assert res['gitignore_ok'] is True
    run_git(tmp_path, 'add', '.gitignore', 'docs-ws/notes.md')
    run_git(tmp_path, 'commit', '-m', 'Nested workspace commit')
    committed = set(run_git(tmp_path, 'show', '--pretty=', '--name-only', 'HEAD').stdout.splitlines())
    assert 'docs-ws/.looking-glass/state.sql' in committed
    assert 'docs-ws/.looking-glass/.gitignore' in committed
    assert 'docs-ws/.looking-glass/token' not in committed


def test_merge_conflict_pre_commit_rejects_conflict_markers_and_allows_valid_resolution(tmp_path):
    a = tmp_path / 'repo'
    a.mkdir()
    ws = populate_workspace(a)
    git_sync.enable(a, init_git=True, name='Alice', email='alice@example.invalid')
    run_git(a, 'add', 'notes.md')
    run_git(a, 'commit', '-m', 'Base')
    base_branch = run_git(a, 'rev-parse', '--abbrev-ref', 'HEAD').stdout.strip()

    run_git(a, 'checkout', '-b', 'side')
    ws.reply(1, 'Side branch reply', 'Alice')
    (a / 'side.txt').write_text('side\n', encoding='utf-8')
    run_git(a, 'add', 'side.txt')
    run_git(a, 'commit', '-m', 'Side commit')

    run_git(a, 'checkout', base_branch)
    ws.reply(1, 'Main branch reply', 'Alice')
    (a / 'main.txt').write_text('main\n', encoding='utf-8')
    run_git(a, 'add', 'main.txt')
    run_git(a, 'commit', '-m', 'Main commit')

    # Merging side produces a conflict in .looking-glass/state.sql.
    merge = run_git(a, 'merge', 'side', check=False)
    assert merge.returncode != 0
    assert (a / '.git' / 'MERGE_HEAD').exists()

    # Staging conflict markers must be rejected by pre-commit.
    run_git(a, 'add', '.looking-glass/state.sql')
    bad_commit = run_git(a, 'commit', '-m', 'Bad merge', check=False)
    assert bad_commit.returncode != 0
    assert 'invalid .looking-glass/state.sql' in bad_commit.stderr

    # Resolving by choosing side's complete snapshot must NOT be overwritten by pre-commit,
    # and post-merge restores side's state cleanly.
    run_git(a, 'checkout', 'side', '--', '.looking-glass/state.sql')
    run_git(a, 'add', '.looking-glass/state.sql')
    good_commit = run_git(a, 'commit', '-m', 'Resolve with side snapshot', check=False)
    assert good_commit.returncode == 0, good_commit.stderr
    assert 'Side branch reply' in run_git(a, 'show', 'HEAD:.looking-glass/state.sql').stdout
    assert ws.get_thread(1)['messages'][-1]['body'] == 'Side branch reply'


def test_api_git_sync_and_identity_routes(tmp_path):
    populate_workspace(tmp_path)
    app = create_app(tmp_path)
    ws = app.extensions['workspace']
    client = app.test_client()
    headers = {'X-Looking-Glass-Token': ws.token}

    # Initialize Git with identity and sync enabled through API.
    res = client.post('/api/git/init', headers=headers, json={
        'name': 'API User',
        'email': 'api@example.invalid',
        'enable_sync': True,
    })
    assert res.status_code == 200
    body = res.json
    assert body['repository'] is True
    assert body['identity'] == dict(configured=True, name='API User', email='api@example.invalid')
    assert body['sync']['enabled'] is True
    assert body['sync']['state'] == 'in_sync'

    # Reject invalid identity values.
    bad = client.post('/api/git/identity', headers=headers, json={'name': 'Line\nBreak', 'email': 'a@b.c'})
    assert bad.status_code == 400

    # Updating DB marks status local_ahead; export brings it back in sync.
    ws.reply(1, 'API reply', 'API User')
    assert client.get('/api/git/sync', headers=headers).json['state'] == 'local_ahead'
    exported = client.post('/api/git/sync/export', headers=headers, json={})
    assert exported.status_code == 200 and exported.json['action'] == 'exported'
    assert client.get('/api/git/sync', headers=headers).json['state'] == 'in_sync'

    # Disable cleans up hooks.
    disabled = client.post('/api/git/sync/disable', headers=headers, json={})
    assert disabled.status_code == 200 and disabled.json['enabled'] is False


def test_custom_hooks_path_and_bypass_env_and_symlink_safety(tmp_path):
    populate_workspace(tmp_path)
    run_git(tmp_path, 'init')
    run_git(tmp_path, 'config', 'user.name', 'Test User')
    run_git(tmp_path, 'config', 'user.email', 'test@example.invalid')
    custom_hooks = tmp_path / 'my-hooks'
    custom_hooks.mkdir()
    run_git(tmp_path, 'config', 'core.hooksPath', 'my-hooks')

    enabled = git_sync.enable(tmp_path)
    assert enabled['enabled'] is True
    assert Path(enabled['hooks']['directory']) == custom_hooks.resolve()
    assert enabled['hooks']['custom_hooks_path'] == 'my-hooks'
    assert (custom_hooks / 'pre-commit').is_file()

    # Bypass env skips pre-commit hook cleanly.
    run_git(tmp_path, 'add', 'notes.md')
    run_git(tmp_path, 'commit', '-m', 'Bypass hook', env={'LOOKING_GLASS_NO_GIT_SYNC': '1'})
    committed = set(run_git(tmp_path, 'show', '--pretty=', '--name-only', 'HEAD').stdout.splitlines())
    assert committed == {'notes.md'}

    # Symlinked state.sql is rejected safely.
    target = tmp_path / 'outside.sql'
    target.write_text('-- fake\n', encoding='utf-8')
    snap = tmp_path / '.looking-glass' / 'state.sql'
    snap.unlink()
    snap.symlink_to(target)
    with pytest.raises(Problem, match='symlink'):
        git_sync.export_snapshot(tmp_path)
    snap.unlink()

    git_sync.disable(tmp_path)
    assert not (custom_hooks / 'pre-commit').exists()
