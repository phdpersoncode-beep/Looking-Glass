import hashlib
import json
import os
import secrets
import stat
import tempfile
import threading
from pathlib import Path

from pathspec import GitIgnoreSpec
from pathspec.patterns.gitignore import GitIgnorePatternError


MAX_TEXT = 8 * 1024 * 1024
MAX_BINARY = 64 * 1024 * 1024
FILE_LIMIT = 10000
EXCLUDED = {'.git', '.looking-glass', 'node_modules', '.venv', '__pycache__', '.pytest_cache'}


class Problem(Exception):
    def __init__(self, message, status=400):
        self.status = status
        super().__init__(message)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def directories(typed):
    """List the subdirectories of a directory for the workspace picker."""
    p = Path(typed or '~').expanduser().resolve()
    if not p.is_dir():
        raise Problem('Choose an existing directory.', 404)
    try:
        names = [e.name for e in os.scandir(p) if e.is_dir()]
    except PermissionError:
        raise Problem('Permission denied for this directory.', 403)
    names.sort(key=lambda n: (n.startswith('.'), n.lower()))
    return dict(path=str(p), parent=str(p.parent) if p.parent != p else None, directories=names[:2000])


class Workspace:
    def __init__(self, root):
        self.root = Path(root).expanduser().resolve(strict=True)
        if not self.root.is_dir():
            raise Problem('Choose a directory.')
        self.lock = threading.RLock()
        self._fingerprints = {}
        self.state_generation = 0
        self.meta = self.root / '.looking-glass'
        if self.meta.is_symlink():
            raise Problem('.looking-glass must not be a symlink.', 403)
        self.meta.mkdir(mode=0o700, exist_ok=True)
        token_file = self.meta / 'token'
        if not token_file.exists():
            try:
                with token_file.open('x') as file:
                    file.write(secrets.token_urlsafe(32))
                token_file.chmod(0o600)
            except FileExistsError:
                pass
        self.token = token_file.read_text().strip()
        self.db = self.meta / 'state.sqlite3'
        from .git_sync import bootstrap_from_snapshot, record_synced_database
        bootstrapped = bootstrap_from_snapshot(self.root)
        self._init_stores()
        if bootstrapped:
            record_synced_database(self.root)

    def _init_stores(self):
        from .discussion_store import DiscussionStore
        from .discussion_reconciliation import DiscussionReconciler
        from .discussion_queries import DiscussionQueries
        self.store = DiscussionStore(self.db)
        self.reconciler = DiscussionReconciler(self)
        self.discussions = DiscussionQueries(self)

        from .attachments import Attachments
        self.attachments = Attachments(self)
        from .images import Images
        self.images = Images(self)
        from .origins import Origins
        self.origins = Origins(self)
        from .reviews import Reviews
        self.reviews = Reviews(self)
        from .pdfs import PDFs
        self.pdfs = PDFs(self)
        from .tasks import Tasks
        self.tasks = Tasks(self)

    def restore_sql(self, sql, force=True):
        """Replace live SQLite state under the workspace lock without stopping the server."""
        from . import database
        with self.lock:
            try:
                result = database.restore(self.root, sql, force=force, acquire_lock=False)
            except ValueError as error:
                raise Problem(str(error), 400) from error
            self._init_stores()
            self._fingerprints.clear()
            self.state_generation += 1
            return dict(result, state_generation=self.state_generation)

    def connection(self):
        return self.store.connection()

    def path(self, name):
        if not isinstance(name, str) or not name or '\\' in name:
            raise Problem('Invalid file path.')
        p = Path(name)
        if '..' in p.parts or any(part in EXCLUDED for part in p.parts):
            raise Problem('Path is outside the workspace.', 403)
        if p.is_absolute():
            # Files outside the workspace are keyed by their canonical absolute
            # path, so one file never has two thread histories.
            if p.is_relative_to(self.root) or Path(os.path.realpath(p)) != p:
                raise Problem('Open this file by its resolved path.', 403)
            full = p
        else:
            full = self.root / p
            # Symlinks are deliberately not editable, even when they point inside.
            for ancestor in [full, *full.parents]:
                if ancestor == self.root:
                    break
                if ancestor.is_symlink():
                    raise Problem('Symlink files and directories are not supported.', 403)
            if not full.resolve().is_relative_to(self.root):
                raise Problem('Path is outside the workspace.', 403)
        if not full.is_file():
            raise Problem('File no longer exists.', 404)
        return full

    def locate(self, typed):
        """Map a typed path to its key: relative inside the root, absolute outside."""
        if not isinstance(typed, str) or not typed.strip():
            raise Problem('Enter a file path.')
        p = Path(typed.strip()).expanduser()
        p = (p if p.is_absolute() else self.root / p).resolve()
        if not p.is_file():
            raise Problem('No file exists at this path.', 404)
        key = p.relative_to(self.root).as_posix() if p.is_relative_to(self.root) else str(p)
        self.path(key)
        return key

    def files(self):
        return self.file_listing()['files']

    def discovery_rules(self):
        # Reload once per scan so the existing refresh action also reloads rules.
        # Keep this separate from path(): ignore rules control discovery, not
        # access to open tabs, explicit paths, or persistent discussions.
        ignore_file = self.root / '.looking.ignore'
        if ignore_file.is_symlink():
            raise Problem('.looking.ignore must not be a symlink.', 403)
        content = self.text('.looking.ignore')[0] if ignore_file.exists() else ''
        try:
            return GitIgnoreSpec.from_lines(content.splitlines())
        except GitIgnorePatternError as error:
            raise Problem(f'Invalid .looking.ignore pattern: {error}') from error

    def file_listing(self):
        ignored = self.discovery_rules()
        found = []
        def scan_error(error):
            # A failed scan is not an empty workspace. Let the client retain
            # its last successful tree and report the failure.
            raise error

        for directory, dirs, names in os.walk(self.root, onerror=scan_error):
            relative = Path(directory).relative_to(self.root)
            # Test directories with a trailing slash and prune them before
            # walking: their contents must never consume the file-list cap.
            dirs[:] = sorted(d for d in dirs if d not in EXCLUDED
                             and not (Path(directory) / d).is_symlink()
                             and not ignored.match_file((relative / d).as_posix() + '/'))
            for name in sorted(names):
                key = (relative / name).as_posix()
                # Always leave the root rules file reachable from the explorer.
                if key != '.looking.ignore' and ignored.match_file(key):
                    continue
                file = Path(directory) / name
                if not file.is_symlink() and file.is_file():
                    if len(found) == FILE_LIMIT:
                        return dict(files=sorted(found), truncated=True, limit=FILE_LIMIT)
                    found.append(key)
        return dict(files=sorted(found), truncated=False, limit=FILE_LIMIT)

    def folders(self):
        # Empty folders are valid explorer drop targets; use discovery's ignore rules.
        ignored = self.discovery_rules()
        result=[]
        def fail(error):raise error
        for directory,dirs,_ in os.walk(self.root,onerror=fail):
            relative=Path(directory).relative_to(self.root)
            dirs[:]=sorted(d for d in dirs if d not in EXCLUDED and not (Path(directory)/d).is_symlink() and not ignored.match_file((relative/d).as_posix()+'/'))
            result.extend((relative/d).as_posix() for d in dirs)
            if len(result)>10000:raise Problem('Too many folders to display.',413)
        return result

    def children(self, directory):
        """List one visible workspace folder for the document breadcrumb picker."""
        if '\\' in directory or any(ord(char) < 32 for char in directory):
            raise Problem('Choose a workspace folder.')
        relative = Path(directory)
        if relative.is_absolute() or '..' in relative.parts or any(part in EXCLUDED for part in relative.parts):
            raise Problem('Choose a folder inside the workspace.', 403)
        ignored = self.discovery_rules()
        folder = self.root
        for part in relative.parts:
            folder /= part
            key = folder.relative_to(self.root).as_posix()
            if folder.is_symlink() or ignored.match_file(key + '/'):
                raise Problem('That folder is hidden from the workspace explorer.', 404)
        if not folder.is_dir():
            raise Problem('That folder is unavailable.', 404)
        items = []
        truncated = False
        with os.scandir(folder) as entries:
            for entry in entries:
                is_dir = entry.is_dir(follow_symlinks=False)
                if entry.name in EXCLUDED or (not is_dir and not entry.is_file(follow_symlinks=False)):
                    continue
                path = (relative / entry.name).as_posix()
                if path != '.looking.ignore' and ignored.match_file(path + ('/' if is_dir else '')):
                    continue
                if len(items) == FILE_LIMIT:
                    truncated = True
                    break
                items.append(dict(name=entry.name, path=path, directory=is_dir))
        items.sort(key=lambda item: (not item['directory'], item['name'].casefold(), item['name']))
        return dict(entries=items, truncated=truncated)

    def bytes(self, path):
        p = self.path(path)
        if p.stat().st_size > MAX_TEXT:
            raise Problem('This file is too large to open. Text and HTML files are limited to 8 MiB.', 413)
        # A writer may grow the file between stat and read. Bound the allocation.
        with p.open('rb') as file:
            raw = file.read(MAX_TEXT + 1)
        if len(raw) > MAX_TEXT:
            raise Problem('This file is too large to open. Text and HTML files are limited to 8 MiB.', 413)
        return raw

    def text(self, path):
        if self.path(path).suffix.lower() == '.pdf':
            raise Problem('PDF files are read only. Use the PDF reader and database bookmarks.', 415)
        raw = self.bytes(path)
        if b'\x00' in raw:
            raise Problem('This binary file is not a text document.', 415)
        try:
            return raw.decode('utf-8'), digest(raw)
        except UnicodeDecodeError:
            raise Problem('Text editing supports UTF-8 files only.', 415)

    def reconcile(self, db, path, content):
        return self.reconciler.reconcile(db, path, content)

    def read(self, path):
        with self.lock, self.connection() as db:
            before = self.fingerprint(path)
            content, version = self.text(path)
            self.reconcile(db, path, content)
            if before == self.fingerprint(path):
                self._fingerprints[path] = (before, version)
            return dict(path=path, content=content, version=version)

    def fingerprint(self, path):
        info = self.path(path).stat()
        return (info.st_dev,info.st_ino,info.st_size,info.st_mtime_ns,info.st_ctime_ns)

    def unchanged(self, path, version):
        with self.lock:
            cached = self._fingerprints.get(path)
            return bool(cached and cached[1] == version and cached[0] == self.fingerprint(path))

    def save(self, path, content, version):
        if not isinstance(content, str) or len(content.encode('utf-8')) > MAX_TEXT or '\x00' in content:
            raise Problem('Invalid or oversized text content.')
        with self.lock, self.connection() as db:
            self._fingerprints.pop(path,None)
            p = self.path(path)
            old, current_version = self.text(path)
            if current_version != version:
                raise Problem('File changed on disk. Reload or merge before saving.', 409)
            self.reconcile(db, path, old)
            mode = stat.S_IMODE(p.stat().st_mode)
            fd, temporary = tempfile.mkstemp(dir=p.parent, prefix='.' + p.name + '.lg-')
            try:
                with os.fdopen(fd, 'wb') as file:
                    file.write(content.encode('utf-8'))
                    file.flush()
                    os.fsync(file.fileno())
                os.chmod(temporary, mode)
                if digest(p.read_bytes()) != current_version:
                    raise Problem('File changed during save. Your edits have not been written.', 409)
                os.replace(temporary, p)
            finally:
                if os.path.exists(temporary):
                    os.unlink(temporary)
            self.reconcile(db, path, content)
            return dict(path=path, content=content, version=digest(content.encode('utf-8')))

    def threads(self, path=None, reconcile=True, review=None):
        return self.discussions.threads(path, reconcile, review)

    def thread_index(self, review=None):
        return self.discussions.thread_index(review)

    def thread_search_index(self, review=None):
        return self.discussions.thread_search_index(review)

    @staticmethod
    def message(author, body, allow_empty=False):
        if not isinstance(author, str) or not author.strip() or len(author) > 120:
            raise Problem('An author label of 1–120 characters is required.')
        if not isinstance(body, str) or (not body.strip() and not allow_empty) or len(body) > 50000:
            raise Problem('A comment of 1–50,000 characters is required.')
        return author.strip(), body.strip()

    def query_threads(self, path=None, status='all', q=None, author=None,
                      anchor_status=None, limit=50, offset=0, summary='true', review=None):
        return self.discussions.query_threads(path, status, q, author, anchor_status, limit, offset, summary, review)

    @staticmethod
    def query_integer(value, name, minimum, maximum=None):
        try:
            number = int(value)
        except (TypeError, ValueError):
            raise Problem(f'{name} must be an integer.')
        if number < minimum or (maximum is not None and number > maximum):
            bounds = f'{minimum}–{maximum}' if maximum is not None else f'at least {minimum}'
            raise Problem(f'{name} must be {bounds}.')
        return number

    def thread_context(self, identifier, context_lines=10, review=None):
        context_lines = self.query_integer(context_lines, 'Context lines', 0, 100)
        with self.lock:
            t = self.get_thread(identifier,review=review)
            if t['git_target']:
                t['context'] = dict(t['git_target'],content=self.origins.read(identifier)['content'])
            elif t['anchor_kind'] == 'pdf':
                t['context'] = dict(kind='pdf', **t['render_anchor'])
            elif t['anchor_kind'] == 'rendered':
                t['context'] = dict(kind='rendered', **t['render_anchor'])
            elif t['anchor_kind'] == 'review_removed':
                t['context'] = dict(kind='removed',content=self.origins.read(identifier)['content'],review_id=t.get('review_id'))
            elif t['anchor_status'] != 'attached':
                t['context'] = dict(kind='unavailable', reason='Anchor needs reattachment; source positions are unreliable.')
            else:
                if t.get('review_context') or t.get('review_id'):
                    draft = self.reviews.read(t.get('review_context') or t['review_id'])
                    content,version = draft['content'],draft['version']
                else:
                    content, version = self.text(t['path'])
                # An external writer can change the file after anchor reconciliation.
                if content[t['start']:t['end']] != t['quote']:
                    t['context'] = dict(kind='unavailable', reason='File changed while reading; read the thread again.')
                    return t
                # Count only LF boundaries, including CRLF. Unicode separators
                # inside a line must not change the editor's line numbers.
                parts = content.split('\n')
                lines = [part+'\n' for part in parts[:-1]] + ([parts[-1]] if parts[-1] else [])
                start_line = content.count('\n', 0, t['start']) + 1
                end_line = content.count('\n', 0, t['end']-1) + 1
                first = max(1, start_line-context_lines)
                last = min(len(lines), end_line+context_lines)
                t['context'] = dict(kind='source', version=version, start_line=start_line,
                                    end_line=end_line, first_line=first, last_line=last,
                                    content=''.join(lines[first-1:last]))
            return t

    def create_git_thread(self, target, body, author, allow_empty=False):
        from .revisions import Revisions
        author, body = self.message(author,body,allow_empty)
        with self.lock, self.connection() as db:
            target = Revisions(self).discussion_target(target)
            quote,content = target['label'],target['content']
            origin = self.origins.capture(db,target['path'],content,0,len(content),quote,
                metadata=dict(commit_hash=target['commit_hash'],git_root=target['git_root'],git_path=None))
            identifier = db.execute('INSERT INTO threads(path,start,end,quote,anchor_kind,target_ref,origin_id) VALUES(?,?,?,?,?,?,?)',
                (target['path'],0,len(content),quote,target['kind'],target['ref'],origin)).lastrowid
            db.execute('INSERT INTO messages(thread_id,author,body,origin_id) VALUES(?,?,?,?)',(identifier,author,body,origin))
        return self.get_thread(identifier)

    def create_thread(self, path, start, end, body, author, version, allow_empty=False):
        author, body = self.message(author, body, allow_empty)
        with self.lock, self.connection() as db:
            content, current = self.text(path)
            if current != version:
                raise Problem('Selection is stale. Reload the document before anchoring.', 409)
            if type(start) is not int or type(end) is not int or not 0 <= start < end <= len(content):
                raise Problem('Select a nonempty passage in the current document.')
            self.reconcile(db, path, content)
            cursor = db.execute('INSERT INTO threads(path,start,end,quote) VALUES(?,?,?,?)', (path,start,end,content[start:end]))
            identifier = cursor.lastrowid
            origin = self.origins.capture(db,path,content,start,end,content[start:end])
            db.execute('UPDATE threads SET origin_id=? WHERE id=?',(origin,identifier))
            db.execute('INSERT INTO messages(thread_id,author,body,origin_id) VALUES(?,?,?,?)', (identifier,author,body,origin))
        return self.get_thread(identifier)

    def get_thread(self, identifier, review=None):
        with self.connection() as db:
            t = db.execute('SELECT path,review_id FROM threads WHERE id=?', (identifier,)).fetchone()
        if not t:
            raise Problem('Thread not found.', 404)
        return next(t for t in self.threads(t['path'],review=review or t['review_id']) if t['id'] == identifier)

    @staticmethod
    def rendered_anchor(anchor):
        if not isinstance(anchor,dict) or set(anchor) != {'quote','prefix','suffix'}:
            raise Problem('Provide a rendered quote, prefix, and suffix.')
        if any(not isinstance(value,str) for value in anchor.values()):
            raise Problem('Rendered anchor fields must be text.')
        if not anchor['quote'].strip() or len(anchor['quote']) > 50000 or any(len(anchor[key]) > 48 for key in ('prefix','suffix')):
            raise Problem('Invalid or oversized rendered passage.')
        return anchor

    def create_rendered_thread(self, path, anchor, body, author, version, allow_empty=False):
        anchor = self.rendered_anchor(anchor)
        author, body = self.message(author,body,allow_empty)
        with self.lock, self.connection() as db:
            if self.path(path).suffix.lower() not in ('.html','.htm'):
                raise Problem('Rendered anchors require an HTML file.')
            content, current = self.text(path)
            if current != version:
                raise Problem('Selection is stale. Reload the report before anchoring.',409)
            self.reconcile(db,path,content)
            cursor = db.execute("INSERT INTO threads(path,start,end,quote,anchor_kind,render_anchor) VALUES(?,0,0,?,'rendered',?)", (path,anchor['quote'],json.dumps(anchor)))
            identifier = cursor.lastrowid
            origin = self.origins.capture(db,path,content,0,0,anchor['quote'],anchor)
            db.execute('UPDATE threads SET origin_id=? WHERE id=?',(origin,identifier))
            db.execute('INSERT INTO messages(thread_id,author,body,origin_id) VALUES(?,?,?,?)', (identifier,author,body,origin))
        return self.get_thread(identifier)

    def reply(self, identifier, body, author, allow_empty=False, review=None):
        author, body = self.message(author, body, allow_empty)
        with self.lock:
            t = self.get_thread(identifier,review=review)
            if t['git_target']:
                original = self.origins.read(identifier)
                content = original['content']
                metadata = {key:original['origin'][key] for key in ('commit_hash','git_root','git_path')}
                provenance = 'inherited'
                if t['anchor_kind'] == 'branch':
                    from .revisions import Revisions
                    try:
                        target = Revisions(self).discussion_target(dict(kind='branch',ref=t['target_ref']))
                        content = target['content']
                        metadata = dict(commit_hash=target['commit_hash'],git_root=target['git_root'],git_path=None)
                        provenance = 'captured'
                    except Problem as error:
                        if error.status != 404:
                            raise
                with self.connection() as db:
                    origin = self.origins.capture(db,t['path'],content,0,len(content),t['quote'],
                                                  provenance=provenance,metadata=metadata)
                    db.execute('INSERT INTO messages(thread_id,author,body,origin_id) VALUES(?,?,?,?)',
                               (identifier,author,body,origin))
                return self.get_thread(identifier)
            provenance='captured'
            try:
                start,end,quote,render_anchor = t['start'],t['end'],t['quote'],t['render_anchor']
                if t['anchor_kind']=='pdf':
                    if t['anchor_status'] != 'attached':
                        raise Problem('Missing passage.',404)
                    content = f"PDF page {render_anchor['page']}\n\n{quote}"
                    start,end = len(content)-len(quote),len(content)
                elif t['anchor_kind']=='review_removed':
                    content=self.origins.read(identifier)['content']
                elif t.get('review_id') or t.get('review_context'):
                    content = self.reviews.read(t.get('review_context') or t['review_id'])['content']
                else:
                    content, _ = self.text(t['path'])
                if t['anchor_kind']=='source' and content[start:end]!=quote:
                    raise Problem('Missing passage.',404)
            except Problem as error:
                if error.status not in (404,415): raise
                provenance='inherited'
                original=self.origins.read(identifier)
                content=original['content'];origin=original['origin']
                start,end,quote,render_anchor=origin['start'],origin['end'],origin['quote'],origin['render_anchor']
            with self.connection() as db:
                origin=self.origins.capture(db,t['path'],content,start,end,quote,render_anchor,provenance=provenance,
                                            metadata=self.origins.metadata(t['path'],t['origin']))
                db.execute('INSERT INTO messages(thread_id,author,body,origin_id) VALUES(?,?,?,?)', (identifier,author,body,origin))
        return self.get_thread(identifier)

    def edit_message(self, identifier, message_id, body):
        _,body=self.message('author',body)
        with self.lock,self.connection() as db:
            if not db.execute('SELECT 1 FROM messages WHERE id=? AND thread_id=?',(message_id,identifier)).fetchone():
                raise Problem('Comment not found.',404)
            db.execute('UPDATE messages SET body=? WHERE id=? AND thread_id=?',(body,message_id,identifier))
        return self.get_thread(identifier)

    def update_thread(self, identifier, resolved=None, start=None, end=None, version=None, render_anchor=None, render_attached=None, review_id=None):
        t = self.get_thread(identifier,review=review_id)
        review_id = review_id or t.get('review_id')
        with self.lock, self.connection() as db:
            if review_id:
                row=self.reviews.row(db,review_id)
                if row['path']!=t['path']: raise Problem('Review belongs to another file.')
                self.reviews.check(row,version) if any(x is not None for x in (start,end,render_anchor,render_attached)) else None
                content,current=row['content'],self.reviews.version(row)
                db.execute('INSERT OR IGNORE INTO review_anchors(review_id,thread_id,start,end,quote,anchor_status,render_anchor) VALUES(?,?,?,?,?,?,?)',
                           (review_id,identifier,t['start'],t['end'],t['quote'],t['anchor_status'],json.dumps(t['render_anchor']) if t['render_anchor'] else None))
            else:
                content,current=self.text(t['path']) if any(x is not None for x in (start,end,render_anchor,render_attached)) else (None,None)
            def update_anchor(fields,values):
                if review_id:
                    db.execute('UPDATE review_anchors SET '+fields+' WHERE review_id=? AND thread_id=?',(*values,review_id,identifier))
                else:
                    db.execute('UPDATE threads SET '+fields+' WHERE id=?',(*values,identifier))
            if render_anchor is not None or render_attached is not None:
                if t['anchor_kind'] != 'rendered': raise Problem('This thread has a source anchor.')
                if current != version: raise Problem('Report changed. Reload before updating its anchor.',409)
            if render_anchor is not None:
                anchor=self.rendered_anchor(render_anchor)
                update_anchor("quote=?,render_anchor=?,anchor_status='attached'",(anchor['quote'],json.dumps(anchor)))
            if render_attached is not None:
                if type(render_attached) is not bool: raise Problem('render_attached must be a boolean.')
                update_anchor('anchor_status=?',('attached' if render_attached else 'needs_reattachment',))
            if resolved is not None:
                if type(resolved) is not bool: raise Problem('resolved must be a boolean.')
                db.execute('UPDATE threads SET resolved=? WHERE id=?',(resolved,identifier))
            if start is not None or end is not None:
                if t['anchor_kind'] not in ('source','review_removed'): raise Problem('Select the passage in the rendered report to reattach this thread.')
                if current != version: raise Problem('Selection is stale.',409)
                if type(start) is not int or type(end) is not int or not 0 <= start < end <= len(content): raise Problem('Select a nonempty passage.')
                update_anchor("start=?,end=?,quote=?,anchor_status='attached'",(start,end,content[start:end]))
                if t['anchor_kind']=='review_removed': db.execute("UPDATE threads SET anchor_kind='source',render_anchor=NULL WHERE id=?",(identifier,))
        return self.get_thread(identifier,review=review_id)

    def delete_thread(self, identifier):
        with self.lock, self.connection() as db:
            if not db.execute('SELECT id FROM threads WHERE id=?', (identifier,)).fetchone():
                raise Problem('Thread not found.', 404)
            self._delete_attachment_files(db,identifier)
            db.execute('DELETE FROM messages WHERE thread_id=?', (identifier,))
            db.execute('DELETE FROM threads WHERE id=?', (identifier,))
            self.origins.collect(db)
        return dict(deleted=True)

    def delete_message(self, identifier, message_id):
        with self.lock, self.connection() as db:
            if not db.execute('SELECT id FROM messages WHERE id=? AND thread_id=?', (message_id,identifier)).fetchone():
                raise Problem('Comment not found.', 404)
            for item in db.execute('SELECT storage_key FROM attachments WHERE message_id=?',(message_id,)):
                (self.attachments.directory/item['storage_key']).unlink(missing_ok=True)
            db.execute('DELETE FROM messages WHERE id=?', (message_id,))
            if not db.execute('SELECT id FROM messages WHERE thread_id=?', (identifier,)).fetchone():
                self._delete_attachment_files(db,identifier)
                db.execute('DELETE FROM threads WHERE id=?', (identifier,))
            self.origins.collect(db)
        return dict(deleted=True)

    def _delete_attachment_files(self, db, identifier):
        for row in db.execute('SELECT storage_key FROM attachments WHERE thread_id=?',(identifier,)):
            (self.attachments.directory/row['storage_key']).unlink(missing_ok=True)
