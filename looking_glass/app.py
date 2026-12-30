import gzip
import hashlib
import io
import secrets
import time
import json
from pathlib import Path
from urllib.parse import urlsplit

from flask import Flask, Response, jsonify, render_template, request, send_file
from werkzeug.exceptions import HTTPException

from .marker_tree import MarkerTree
from .revisions import Revisions
from .workspace import Problem, Workspace, directories, MAX_TEXT, MAX_BINARY
from .instructions import agent_instructions as instructions_text
from .projects import register_project


def thread_activity(thread):
    activity = [
        thread['created_at'], thread['resolved'],
        [(m['id'], m['created_at'], m['author'], m['body']) for m in thread['messages']],
        thread['attachments'],
    ]
    return hashlib.sha256(json.dumps(activity, ensure_ascii=False).encode()).hexdigest()


def comment_activity(thread, previous=None):
    return dict(thread, activity=thread_activity(thread), previous_activity=previous)


def create_app(root):
    app = Flask(__name__)
    app.config.update(MAX_CONTENT_LENGTH=10*1024*1024, TRUSTED_HOSTS=['127.0.0.1','localhost','[::1]'])
    ws = Workspace(root)
    git = Revisions(ws)
    marker_tree = MarkerTree(ws)
    previews = {}
    downloads = {}
    app.extensions['workspace'] = ws

    @app.before_request
    def protect():
        if request.path.startswith('/api/images'):
            request.max_content_length=33*1024*1024
        if request.method == 'POST' and (request.path.endswith(('/attachments', '/replies'))
                or request.path == '/api/threads'
                or (request.path == '/api/tasks' and request.mimetype == 'multipart/form-data')):
            request.max_content_length=65*1024*1024
        if request.path.startswith(('/api/', '/fragments/')):
            if not secrets.compare_digest(request.headers.get('X-Looking-Glass-Token',''), ws.token):
                raise Problem('Missing or invalid local API token.', 401)
            origin = request.headers.get('Origin')
            if origin and origin != request.host_url.rstrip('/'):
                raise Problem('Cross-origin requests are not allowed.', 403)

    @app.after_request
    def security(response):
        response.headers['X-Content-Type-Options'] = 'nosniff'
        # Static assets revalidate on each load, so a rebuild shows after a refresh.
        response.headers['Cache-Control'] = 'no-cache' if request.path.startswith('/static/') else 'no-store'
        response.headers['Referrer-Policy'] = 'no-referrer'
        if request.path.startswith('/preview/'):
            response.headers['Content-Security-Policy'] = "sandbox allow-scripts allow-forms allow-modals; default-src https: data: blob:; script-src https: 'unsafe-inline' 'unsafe-eval' blob:; style-src https: 'unsafe-inline'; connect-src https:; img-src https: data: blob:; frame-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'"
        else:
            response.headers['X-Frame-Options'] = 'DENY'
            response.headers['Content-Security-Policy'] = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; frame-src 'self' about: blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'"
        return response

    @app.errorhandler(Problem)
    def problem(e):
        return jsonify(error=str(e)), e.status

    @app.errorhandler(HTTPException)
    def http_error(e):
        return jsonify(error=e.description), e.code

    @app.errorhandler(OSError)
    def filesystem_error(e):
        return jsonify(error='Filesystem operation failed: ' + str(e)), 409

    def body():
        data = request.get_json(silent=True)
        if not isinstance(data,dict):
            raise Problem('Send a JSON object.')
        return data

    def comment_body():
        if request.mimetype != 'multipart/form-data':
            return body(), []
        try:
            data = json.loads(request.form.get('data',''))
        except (TypeError,ValueError):
            raise Problem('Send comment data with the attachment files.')
        if not isinstance(data,dict): raise Problem('Send a JSON object.')
        files=request.files.getlist('files')
        if len(files)>16: raise Problem('Attach at most 16 files per comment.')
        for file in files: ws.attachments.name(file.filename)
        return data,files

    def save_review(create, files, new_thread=False, reply_to=None, review=None):
        # Roll back the new comment and its files on an upload failure. Keep the
        # user's existing discussion untouched; the composer can retry safely.
        with ws.lock:
            previous = thread_activity(ws.get_thread(reply_to, review=review)) if reply_to is not None else None
            thread=create(bool(files));message_id=thread['messages'][-1]['id']
            try:
                from .attachments import MAX_ATTACHMENT
                total=0
                for file in files:
                    item=ws.attachments.add(thread['id'],file.stream,file.filename,message_id)
                    total+=item['size']
                    if total>MAX_ATTACHMENT:
                        raise Problem('Attachments in one comment are limited to 64 MiB.',413)
            except BaseException:
                if new_thread: ws.delete_thread(thread['id'])
                else: ws.delete_message(thread['id'],message_id)
                raise
            return comment_activity(ws.get_thread(thread['id']), previous)

    @app.get('/')
    def index():
        # Versioned asset URLs bypass copies cached before a rebuild.
        version = max(int((Path(app.static_folder)/name).stat().st_mtime) for name in ('app.js', 'style.css'))
        return render_template('index.html', root=str(ws.root), token=ws.token, version=version)

    @app.get('/static/mermaid.js')
    def diagram_asset():
        # Serve the locally built, compressed optional renderer. Ordinary
        # clients without gzip support still receive JavaScript source.
        asset = Path(app.static_folder)/'mermaid.js.gz'
        if 'gzip' in request.accept_encodings:
            response = send_file(asset, mimetype='text/javascript')
            response.headers['Content-Encoding'] = 'gzip'
        else:
            response = Response(gzip.decompress(asset.read_bytes()), mimetype='text/javascript')
        response.headers['Vary'] = 'Accept-Encoding'
        return response

    @app.get('/fragments/files')
    def tree():
        listing = ws.file_listing()
        files = listing['files']
        folders=ws.folders()
        try:statuses=git.explorer_status([*files,*folders])
        except (Problem,FileNotFoundError):statuses={}
        tag = hashlib.sha256(json.dumps([listing,folders,statuses], ensure_ascii=False).encode()).hexdigest()
        if request.if_none_match.contains(tag):
            return Response(status=304, headers={'ETag': '"' + tag + '"'})
        tree = {}
        for folder in folders:
            branch=tree
            for part in folder.split('/'):branch=branch.setdefault(part,{})
        for path in files:
            branch = tree
            parts = path.split('/')
            for part in parts[:-1]:
                branch = branch.setdefault(part, {})
            branch[parts[-1]] = path
        response = app.make_response(render_template('files.html', tree=tree, statuses=statuses, listing=listing))
        response.set_etag(tag)
        return response

    @app.get('/api/marker-tree')
    def workspace_markers():
        if request.args.get('cached') == '1':
            result, tag = marker_tree.cached_snapshot()
            if result is None:
                return Response(status=204)
        else:
            result, tag = marker_tree.snapshot()
        if request.if_none_match.contains(tag):
            response = Response(status=304)
        else:
            response = jsonify(result)
        response.set_etag(tag)
        return response

    @app.get('/api/workspace/children')
    def workspace_children():
        return jsonify(ws.children(request.args.get('directory', '')))

    @app.get('/api/agent-instructions')
    def agent_instructions():
        return jsonify(instructions=instructions_text(ws.root, request.host_url.rstrip('/')))

    @app.get('/api/tasks')
    def task_board():
        board = ws.tasks.read(request.args.get('revision', type=int))
        return ('', 304) if board is None else jsonify(board)

    @app.get('/api/tasks/<int:identifier>/activity')
    def task_activity(identifier):
        activity = ws.tasks.activity(identifier, limit=request.args.get('limit', 100, type=int),
                                     before=request.args.get('before', type=int), known_revision=request.args.get('revision', type=int))
        return ('', 304) if activity is None else jsonify(activity)

    @app.post('/api/tasks')
    def change_task_board():
        data, files = comment_body()
        board = ws.tasks.comment_with_attachments(data, files) if files else ws.tasks.mutate(data)
        return jsonify(board)

    @app.get('/api/task-attachments/<int:entry_id>/<int:identifier>')
    def download_task_attachment(entry_id, identifier):
        item = ws.tasks.attachment(entry_id, identifier)
        path = ws.attachments.directory / item['storage_key']
        if not path.is_file():
            raise Problem('Attachment file not found.', 404)
        return send_file(path, mimetype=item['media_type'], as_attachment=True, download_name=item['name'])

    @app.get('/api/project')
    def project():
        return jsonify(root=str(ws.root))

    @app.get('/fragments/threads')
    def discussion():
        all_files = request.args.get('scope') == 'all'
        items = ws.threads(None if all_files else request.args.get('path'))
        if all_files:
            items.sort(key=lambda t: (t['path'], t['start'], t['id']))
        return render_template('threads.html', threads=items, all_files=all_files, active=request.args.get('active',type=int))

    @app.get('/api/thread-index')
    def thread_index():
        return jsonify(ws.thread_index(request.args.get('review',type=int)))

    @app.get('/api/discussions')
    def discussions():
        # Browsing discussions must not reread every document. Opening/polling
        # the active file reconciles anchors before passage navigation.
        path=request.args.get('path') or None
        all_files=request.args.get('scope')=='all'
        review=request.args.get('review',type=int)
        items=ws.threads(None if all_files else path,reconcile=False,review=review) if all_files or path else []
        items.sort(key=lambda t:(t['path'],t['start'],t['id']))
        index=ws.thread_index(review)
        tag=hashlib.sha256(json.dumps([items,index,ws.state_generation],ensure_ascii=False).encode()).hexdigest()
        if request.if_none_match.contains(tag):
            return Response(status=304,headers={'ETag':'"'+tag+'"','X-Looking-Glass-State-Generation':str(ws.state_generation)})
        for thread in items:
            thread['activity'] = thread_activity(thread)
        response=jsonify(threads=items,index=index,html=render_template('threads.html',threads=items,all_files=all_files,active=None))
        response.set_etag(tag)
        response.headers['X-Looking-Glass-State-Generation'] = str(ws.state_generation)
        return response

    @app.get('/api/thread-search-index')
    def thread_search_index():
        items=ws.thread_search_index(request.args.get('review',type=int))
        tag=hashlib.sha256(json.dumps(items,ensure_ascii=False).encode()).hexdigest()
        if request.if_none_match.contains(tag):
            return Response(status=304,headers={'ETag':'"'+tag+'"'})
        response=jsonify(items)
        response.set_etag(tag)
        return response

    @app.get('/api/workspace')
    def workspace():
        listing = ws.file_listing()
        return jsonify(root=str(ws.root), files=listing['files'], files_truncated=listing['truncated'], file_limit=listing['limit'])

    @app.post('/api/workspace')
    def switch_workspace():
        nonlocal ws, git, marker_tree
        # Every route reads ws and git at call time, so this swap acts like a
        # restart in the new directory. The client reloads to get the new token.
        path = body().get('path')
        if not isinstance(path, str) or not path:
            raise Problem('Choose a directory.')
        new_root = Path(directories(path)['path'])
        # A CLI server keeps every visited project's maintenance lease until
        # shutdown, so a directory switch cannot race an offline restore.
        if 'database_locks' in app.extensions and new_root not in app.extensions['database_locked_roots']:
            from .database import project_lock
            try:
                app.extensions['database_locks'].enter_context(project_lock(new_root, serving=True))
            except ValueError as error:
                raise Problem(str(error), 409) from error
            app.extensions['database_locked_roots'].add(new_root)
        ws = Workspace(new_root)
        git = Revisions(ws)
        marker_tree = MarkerTree(ws)
        previews.clear()
        downloads.clear()
        app.extensions['workspace'] = ws
        if app.config.get('LOCAL_SERVER_URL'):
            register_project(ws.root, app.config['LOCAL_SERVER_URL'])
        print(f'Looking Glass · {ws.root}', flush=True)
        return jsonify(root=str(ws.root))

    @app.get('/api/directories')
    def list_directories():
        return jsonify(directories(request.args.get('path') or str(ws.root)))

    @app.get('/api/locate')
    def locate():
        return jsonify(path=ws.locate(request.args.get('path')))

    @app.get('/api/explorer')
    def explorer_info():
        from .file_operations import FileOperations
        return jsonify(FileOperations(ws).info(request.args.get('path')))

    @app.post('/api/explorer')
    def explorer_change():
        from .file_operations import FileOperations
        data=body()
        return jsonify(FileOperations(ws).change(data.get('path'),data.get('version'),data.get('destination'),data.get('delete') is True))

    @app.post('/api/explorer/create')
    def explorer_create():
        from .file_operations import FileOperations
        data = body()
        return jsonify(FileOperations(ws).create(data.get('path'), data.get('kind'))), 201

    @app.get('/api/file')
    def read_file():
        if request.args.get('version') and ws.unchanged(request.args.get('path'),request.args['version']):
            return Response(status=304)
        return jsonify(ws.read(request.args.get('path')))

    @app.get('/api/pdf')
    def read_pdf():
        result = ws.pdfs.read(request.args.get('path'), request.args.get('version'), request.args.get('bookmark_revision'))
        return Response(status=304) if result is None else jsonify(result)

    @app.put('/api/pdf/bookmarks')
    def pdf_bookmarks():
        data = body()
        return jsonify(ws.pdfs.save_bookmarks(data.get('path'), data.get('bookmarks'),
                                             data.get('bookmark_revision'), data.get('version')))

    @app.put('/api/file')
    def save_file():
        data = body()
        return jsonify(ws.save(data.get('path'),data.get('content'),data.get('version')))

    @app.post('/api/python/definition')
    def python_definition():
        from .python_navigation import definitions
        return jsonify(definitions(ws, body()))

    @app.get('/api/reviews')
    def list_reviews():
        return jsonify(reviews=ws.reviews.list())

    @app.post('/api/reviews')
    def start_review():
        data=body()
        return jsonify(ws.reviews.start(data.get('path'),data.get('version')))

    @app.get('/api/reviews/<int:identifier>')
    def read_review(identifier):
        # Check only small metadata on unchanged polls, not file content/diffs.
        with ws.connection() as db:
            row=db.execute('SELECT id,revision,status FROM review_heads WHERE id=?',(identifier,)).fetchone()
        if not row: raise Problem('Review draft not found.',404)
        if row['status']=='pending' and request.args.get('version')==ws.reviews.version(row):
            return Response(status=304)
        return jsonify(ws.reviews.read(identifier))

    @app.patch('/api/reviews/<int:identifier>')
    def edit_review(identifier):
        data=body()
        return jsonify(ws.reviews.update(identifier,data.get('version'),data.get('operations'),data.get('author'),data.get('role'),minimal=data.get('minimal') is True))

    @app.get('/api/reviews/<int:identifier>/edits')
    def review_edits(identifier):
        return jsonify(ws.reviews.history(identifier,request.args.get('after',0),request.args.get('limit',100)))

    @app.post('/api/reviews/<int:identifier>/approve')
    def approve_review(identifier):
        return jsonify(ws.reviews.approve(identifier,body().get('version')))

    @app.get('/api/binary')
    def binary():
        p = ws.path(request.args.get('path'))
        types = {'.stl':'application/octet-stream', '.png':'image/png', '.jpg':'image/jpeg',
                 '.jpeg':'image/jpeg', '.svg':'image/svg+xml', '.pdf':'application/pdf'}
        if p.suffix.lower() not in types:
            raise Problem('Choose an STL, PNG, JPEG, SVG, or PDF file.')
        if p.stat().st_size > MAX_BINARY:
            raise Problem('Binary viewer files are limited to 64 MiB.',413)
        if p.suffix.lower() == '.pdf' and request.args.get('version'):
            # Hash and serve the same bounded snapshot, even if an external
            # writer replaces the file after metadata was read.
            with p.open('rb') as stream:
                raw = stream.read(MAX_BINARY + 1)
            if len(raw) > MAX_BINARY:
                raise Problem('Binary viewer files are limited to 64 MiB.',413)
            if hashlib.sha256(raw).hexdigest() != request.args['version']:
                raise Problem('PDF changed. Reload before displaying passages.',409)
            return send_file(io.BytesIO(raw), mimetype='application/pdf', as_attachment=True, download_name=p.name)
        return send_file(p, mimetype=types[p.suffix.lower()], as_attachment=True)

    @app.get('/api/stat')
    def file_stat():
        p = ws.path(request.args.get('path'))
        info = p.stat()
        limit = MAX_BINARY if p.suffix.lower() in ('.stl','.png','.jpg','.jpeg','.svg','.pdf') else MAX_TEXT
        return jsonify(version=f'{info.st_mtime_ns}:{info.st_size}',size=info.st_size,limit=limit,too_large=info.st_size > limit)

    def download_path(path):
        p = ws.path(path)
        if p.suffix.lower() not in ('.html', '.htm', '.jsonl'):
            raise Problem('Choose an HTML or JSONL file.')
        return p

    def send_download(path):
        # Let the server and browser stream disk bytes without viewer limits.
        p = download_path(path)
        return send_file(p, mimetype='application/octet-stream', as_attachment=True,
                         download_name=p.name)

    @app.get('/api/download')
    def download_file():
        return send_download(request.args.get('path'))

    @app.post('/api/download')
    def prepare_download():
        p = download_path(body().get('path'))
        key, now = secrets.token_urlsafe(24), time.monotonic()
        # A narrow, short-lived capability lets native downloads authenticate
        # without putting the workspace API token in a URL or buffering a Blob.
        with ws.lock:
            for stale in [k for k, (_, expires) in downloads.items() if expires <= now]:
                del downloads[stale]
            if len(downloads) >= 128:
                del downloads[next(iter(downloads))]
            downloads[key] = (p.relative_to(ws.root).as_posix(), now + 60)
        return jsonify(url='/download/' + key)

    @app.get('/download/<key>')
    def native_download(key):
        origin = request.headers.get('Origin')
        if origin and origin != request.host_url.rstrip('/'):
            raise Problem('Cross-origin requests are not allowed.', 403)
        with ws.lock:
            item = downloads.get(key)
            if not item or item[1] <= time.monotonic():
                downloads.pop(key, None)
                raise Problem('Download link expired. Click Download again.', 404)
            path = item[0]
        # Recheck workspace boundaries and symlinks at the actual download.
        return send_download(path)

    @app.post('/api/preview')
    def make_preview():
        data = body()
        ws.path(data.get('path'))
        if Path(data['path']).suffix.lower() not in ('.html','.htm') or not isinstance(data.get('content'),str):
            raise Problem('Choose an HTML document.')
        if len(data['content'].encode('utf-8')) > MAX_TEXT:
            raise Problem('This HTML file is too large to render. The limit is 8 MiB.',413)
        # A separate short-lived capability reads only this preview. It is never
        # the API token, which report scripts must not receive in their URL.
        key = secrets.token_urlsafe(24)
        now = time.monotonic()
        for stale in [k for k, (_,expires) in previews.items() if expires < now]:
            del previews[stale]
        if len(previews) >= 128:
            del previews[next(iter(previews))]
        previews[key] = (data['content'],now+3600)
        return jsonify(url='/preview/'+key)

    @app.get('/preview/<key>')
    def preview(key):
        item = previews.get(key)
        if not item or item[1] < time.monotonic():
            raise Problem('Preview expired. Switch to source and back to render again.',404)
        bridge = (Path(app.static_folder)/'html-preview.js').read_text()
        # The bridge has no API token. It only sends selections and receives
        # highlight/navigation commands through the parent window.
        config = json.dumps(dict(channel=key,parentOrigin=request.host_url.rstrip('/')))
        return Response(item[0]+'<script data-looking-glass-overlay>\n(()=>{const config='+config+';\n'+bridge+'\n})();\n</script>',mimetype='text/html')

    @app.get('/api/threads')
    def threads():
        options = {key: request.args[key] for key in
                   ('status', 'q', 'author', 'anchor_status', 'limit', 'offset', 'summary')
                   if key in request.args}
        if options:
            return jsonify(ws.query_threads(path=request.args.get('path'),review=request.args.get('review',type=int), **options))
        return jsonify(ws.threads(request.args.get('path'),review=request.args.get('review',type=int)))

    @app.post('/api/threads')
    def new_thread():
        data,files = comment_body()
        if 'git_target' in data:
            if any(key in data for key in ('path','start','end','render_anchor','pdf_anchor')):
                raise Problem('Choose either a Git target or a file passage.')
            return jsonify(save_review(lambda empty:ws.create_git_thread(data['git_target'],data.get('body'),data.get('author'),allow_empty=empty),files,new_thread=True)),201
        ws.path(data.get('path'))
        if Path(data['path']).suffix.lower() in ('.stl','.jsonl','.png','.jpg','.jpeg','.svg'):
            raise Problem('This viewer does not support annotations.')
        if 'pdf_anchor' in data:
            if any(key in data for key in ('start','end','render_anchor','review_id','removed_anchor')):
                raise Problem('Choose a single PDF passage anchor.')
            return jsonify(save_review(lambda empty:ws.pdfs.create_thread(data.get('path'), data['pdf_anchor'], data.get('body'), data.get('author'), data.get('version'), allow_empty=empty), files, new_thread=True)),201
        if 'review_id' in data:
            draft=ws.reviews.read(data['review_id'])
            if draft['path']!=data['path']: raise Problem('Review belongs to another file.')
            if 'removed_anchor' in data:
                return jsonify(save_review(lambda empty:ws.reviews.create_removed_thread(data['review_id'],data.get('version'),data['removed_anchor'],data.get('body'),data.get('author'),allow_empty=empty),files,new_thread=True)),201
            if 'render_anchor' in data:
                return jsonify(save_review(lambda empty:ws.reviews.create_rendered_thread(data['review_id'],data.get('version'),data['render_anchor'],data.get('body'),data.get('author'),allow_empty=empty),files,new_thread=True)),201
            return jsonify(save_review(lambda empty:ws.reviews.create_thread(data['review_id'],data.get('version'),data.get('start'),data.get('end'),data.get('body'),data.get('author'),allow_empty=empty),files,new_thread=True)),201
        if 'render_anchor' in data:
            return jsonify(save_review(lambda empty:ws.create_rendered_thread(data.get('path'),data['render_anchor'],data.get('body'),data.get('author'),data.get('version'),allow_empty=empty),files,new_thread=True)),201
        return jsonify(save_review(lambda empty:ws.create_thread(data.get('path'),data.get('start'),data.get('end'),data.get('body'),data.get('author'),data.get('version'),allow_empty=empty),files,new_thread=True)),201

    @app.get('/api/threads/<int:identifier>')
    def thread(identifier):
        if 'context_lines' in request.args:
            return jsonify(ws.thread_context(identifier, request.args['context_lines'],review=request.args.get('review',type=int)))
        return jsonify(ws.get_thread(identifier,review=request.args.get('review',type=int)))

    @app.get('/api/threads/<int:identifier>/original')
    def original_thread(identifier):
        return jsonify(ws.origins.read(identifier))

    @app.get('/api/threads/<int:identifier>/messages/<int:message_id>/original')
    def original_message(identifier, message_id):
        return jsonify(ws.origins.read(identifier,message_id))

    @app.post('/api/threads/<int:identifier>/replies')
    def reply(identifier):
        data,files = comment_body()
        review = data.get('review_id')
        return jsonify(save_review(lambda empty:ws.reply(identifier,data.get('body'),data.get('author'),allow_empty=empty,review=review),files,reply_to=identifier,review=review)),201

    @app.patch('/api/threads/<int:identifier>/messages/<int:message_id>')
    def edit_message(identifier,message_id):
        text = body().get('body')
        with ws.lock:
            previous = thread_activity(ws.get_thread(identifier))
            return jsonify(comment_activity(ws.edit_message(identifier,message_id,text),previous))

    @app.patch('/api/threads/<int:identifier>')
    def update_thread(identifier):
        data = body()
        if not set(data).issubset({'resolved','start','end','version','render_anchor','render_attached','review_id','pdf_anchor'}):
            raise Problem('Unknown thread update fields.')
        if 'pdf_anchor' in data:
            if set(data) != {'pdf_anchor', 'version'}:
                raise Problem('Reattach a PDF passage with its current version only.')
            return jsonify(ws.pdfs.reattach(identifier, data['pdf_anchor'], data.get('version')))
        return jsonify(ws.update_thread(identifier,**data))

    @app.post('/api/images')
    def add_image():
        upload = request.files.get('file')
        if not upload: raise Problem('Choose an image.')
        return jsonify(ws.images.add(upload.stream, upload.filename)), 201

    @app.post('/api/images/import')
    def import_image():
        return jsonify(ws.images.import_file(body().get('path')))

    @app.get('/api/images/<identifier>')
    def image_metadata(identifier):
        return jsonify(ws.images.public(ws.images.get(identifier)))

    @app.get('/api/images/<identifier>/content')
    def image_content(identifier):
        row = ws.images.get(identifier)
        raw = row['original'] if request.args.get('original') == '1' else row['current']
        return send_file(io.BytesIO(raw), mimetype=ws.images.validate(raw), download_name=row['name'])

    @app.patch('/api/images/<identifier>')
    def update_image(identifier):
        if request.mimetype == 'multipart/form-data':
            upload = request.files.get('file')
            if not upload: raise Problem('Choose an image.')
            from .images import MAX_IMAGE
            return jsonify(ws.images.update(identifier, request.form.get('version'), raw=upload.stream.read(MAX_IMAGE + 1)))
        data = body()
        return jsonify(ws.images.update(identifier, data.get('version'), name=data.get('name'), restore=data.get('restore') is True))

    @app.post('/api/images/<identifier>/comments')
    def image_comment(identifier):
        with ws.lock:
            return jsonify(comment_activity(ws.images.comment(identifier, body()))), 201

    @app.patch('/api/images/<identifier>/comments/<int:thread_id>')
    def move_image_comment(identifier, thread_id):
        return jsonify(ws.images.move_comment(identifier, thread_id, body()))

    @app.post('/api/threads/<int:identifier>/attachments')
    def upload_attachment(identifier):
        upload=request.files.get('file')
        if upload is None:
            raise Problem('Choose a file to attach.')
        message_id=ws.query_integer(request.form['message_id'],'Comment',1) if 'message_id' in request.form else None
        return jsonify(ws.attachments.add(identifier,upload.stream,request.form.get('name') or upload.filename,message_id)),201

    @app.get('/api/attachments/<int:identifier>')
    def download_attachment(identifier):
        item=ws.attachments.get(identifier)
        return send_file(ws.attachments.directory/item['storage_key'],mimetype=item['media_type'],
                         as_attachment=True,download_name=item['name'])

    @app.patch('/api/attachments/<int:identifier>')
    def rename_attachment(identifier):
        return jsonify(ws.attachments.rename(identifier,body().get('name')))

    @app.delete('/api/attachments/<int:identifier>')
    def delete_attachment(identifier):
        return jsonify(ws.attachments.delete(identifier))

    @app.get('/api/git')
    def git_status():
        return jsonify(git.status())

    @app.get('/api/git/baseline')
    def git_baseline():
        return jsonify(git.baseline(request.args.get('path')))

    @app.get('/api/git/history')
    def git_history():
        branches = request.args.getlist('branch') if 'branch' in request.args else None
        return jsonify(git.history(branches, request.args.get('limit', 100), request.args.get('offset', 0),
                                   request.args.getlist('tip') if 'tip' in request.args else None))

    @app.delete('/api/threads/<int:identifier>')
    def delete_thread(identifier):
        return jsonify(ws.delete_thread(identifier))

    @app.delete('/api/threads/<int:identifier>/messages/<int:message_id>')
    def delete_message(identifier, message_id):
        return jsonify(ws.delete_message(identifier,message_id))

    @app.post('/api/git/init')
    def git_init():
        data = request.get_json(silent=True)
        if data is None:
            data = {}
        elif not isinstance(data, dict):
            raise Problem('Send a JSON object.')
        return jsonify(git.init(
            name=data.get('name'),
            email=data.get('email'),
            enable_sync=data.get('enable_sync') is True,
        ))

    @app.post('/api/git/identity')
    def git_identity():
        data = body()
        return jsonify(git.set_identity(data.get('name'), data.get('email')))

    @app.get('/api/git/sync')
    def git_sync_status():
        from . import git_sync
        return jsonify(git_sync.status(ws.root))

    @app.post('/api/git/sync/enable')
    def git_sync_enable():
        from . import git_sync
        data = request.get_json(silent=True) or {}
        if not isinstance(data, dict):
            raise Problem('Send a JSON object.')
        return jsonify(git_sync.enable(
            ws.root,
            init_git=data.get('init_git') is True,
            name=data.get('name'),
            email=data.get('email'),
            live_workspace=ws,
        ))

    @app.post('/api/git/sync/disable')
    def git_sync_disable():
        from . import git_sync
        return jsonify(git_sync.disable(ws.root))

    @app.post('/api/git/sync/export')
    def git_sync_export():
        from . import git_sync
        data = request.get_json(silent=True) or {}
        if not isinstance(data, dict):
            raise Problem('Send a JSON object.')
        return jsonify(git_sync.export_snapshot(ws.root, force=data.get('force') is True))

    @app.post('/api/git/sync/restore')
    def git_sync_restore():
        from . import git_sync
        data = request.get_json(silent=True) or {}
        if not isinstance(data, dict):
            raise Problem('Send a JSON object.')
        return jsonify(git_sync.restore_snapshot(ws.root, force=data.get('force') is True, live_workspace=ws))

    @app.post('/api/git/sync')
    def git_sync_run():
        from . import git_sync
        data = request.get_json(silent=True) or {}
        if not isinstance(data, dict):
            raise Problem('Send a JSON object.')
        prefer = data.get('prefer')
        if prefer not in (None, 'local', 'snapshot'):
            raise Problem('Choose prefer=local or prefer=snapshot.')
        return jsonify(git_sync.sync(ws.root, prefer=prefer, live_workspace=ws))

    @app.post('/api/git/diff')
    def git_diff():
        return jsonify(diff=git.diff(body().get('paths')))

    @app.post('/api/git/checkpoint')
    def checkpoint():
        data = body()
        return jsonify(git.checkpoint(data.get('paths'), data.get('message'),
                                      include_state=data.get('include_state') is True)), 201

    return app
