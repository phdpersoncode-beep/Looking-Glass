"""Server, offline database snapshots, and agent interface over the local HTTP API."""
import argparse
from contextlib import ExitStack
import json
import re
import sqlite3
import sys
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

from .projects import known_projects, project_root, project_url, register_project


def api(root, url, route, method='GET', data=None, timeout=15):
    token = (root/'.looking-glass'/'token').read_text().strip()
    req = Request(url + '/api/' + route,
                  data=json.dumps(data).encode() if data is not None else None,
                  headers={'Content-Type':'application/json', 'X-Looking-Glass-Token':token}, method=method)
    with urlopen(req, timeout=timeout) as response:
        return json.load(response)


def check_project(root, url, timeout=15):
    project = api(root, url, 'project', timeout=timeout)
    if project['root'] != str(root):
        raise ValueError(f'Server has a different project open: {project["root"]}. Use projects list to find its address.')


def project_status(project):
    try:
        root = Path(project['root'])
        url = project_url(root, project['url'])
        check_project(root, url, timeout=1)
        return {**project, 'reachable':True}
    except (OSError, URLError, ValueError) as e:
        return {**project, 'reachable':False, 'error':str(e)}


def source_selection(parser, file, quote, occurrence):
    from .anchors import occurrences
    if occurrence is not None and occurrence < 1:
        parser.error('Occurrence is out of range; use a one-based positive number.')
    # Only enumerate enough hits to establish uniqueness or reach the chosen one.
    hits = occurrences(file['content'], quote, limit=occurrence if occurrence is not None else 2)
    if not quote or not hits or (len(hits) > 1 and occurrence is None):
        parser.error('Quote is empty, missing, or ambiguous. Provide --occurrence for a repeated quote.')
    occurrence = occurrence if occurrence is not None else 1
    if occurrence > len(hits):
        parser.error('Occurrence is out of range.')
    start = hits[occurrence-1]
    return dict(start=start, end=start+len(quote), version=file['version'])


def card_id(value):
    match = re.fullmatch(r'(?:#?[Cc])?(\d+)', value)
    if not match:
        raise argparse.ArgumentTypeError('Use a card number or a reference such as #C12.')
    return int(match[1])


def build_parser():
    parser = argparse.ArgumentParser(
        prog='looking-glass', description='Open local projects and review anchored discussions with coding agents.',
        epilog='Start here: looking-glass projects list; looking-glass agent --help. Agent commands require a running server; database commands work offline.')
    sub = parser.add_subparsers(dest='command', required=True)

    def command(parent, name, help, example, description=None):
        return parent.add_parser(name, help=help, description=description or help,
                                 epilog='Example: ' + example)

    serve = command(sub, 'serve', 'Serve a local project on loopback and register its address.',
                    'looking-glass serve ~/project --port 8766')
    serve.add_argument('directory', type=Path, help='Existing project directory to open.')
    serve.add_argument('--port', type=int, default=8765, help='Local HTTP port (default: 8765).')

    database = command(sub, 'database', 'Dump, restore, or check local project state without a server.',
                       'looking-glass database --root ~/project dump -o looking-glass.sql',
                       'Store deterministic SQL snapshots in Git. Put --root before the operation. '
                       'Dumps contain discussions, review drafts/history, and bookmarks; tokens and attachment bytes stay local. '
                       'Stop the server before restoring. Restore replaces state; it does not merge concurrent histories.')
    database.add_argument('--root', type=Path, help='Project root; defaults to the nearest project ancestor.')
    database_ops = database.add_subparsers(dest='operation', required=True)
    dump = command(database_ops, 'dump', 'Write a consistent, deterministic UTF-8 SQL dump.',
                   'looking-glass database dump --output looking-glass.sql')
    dump.add_argument('-o', '--output', type=Path, default=Path('-'), help='Output file, or - for stdout (default).')
    restore = command(database_ops, 'restore', 'Validate and restore a SQL dump; preserve a backup when replacing state.',
                      'looking-glass database --root ~/clone restore looking-glass.sql')
    restore.add_argument('input', type=Path, help='UTF-8 SQL dump, or - for stdin.')
    restore.add_argument('--force', action='store_true', help='Back up and replace an existing database. Stop the server first.')
    command(database_ops, 'check', 'Check SQLite integrity, schema, foreign keys, and attachment availability; return JSON.',
            'looking-glass database check')

    git_cmd = command(sub, 'git', 'Enable and manage Git version control and automated state sync.',
                      'looking-glass git enable',
                      'Track Looking Glass state in .looking-glass/state.sql with a self-contained .looking-glass/.gitignore '
                      'and repo-local Git hooks (pre-commit, post-merge, post-checkout). Restores coordinate live reloads with a running server.')
    git_cmd.add_argument('--root', type=Path, help='Project root; defaults to the nearest project ancestor or current directory.')
    git_ops = git_cmd.add_subparsers(dest='operation', required=True)
    git_enable = command(git_ops, 'enable', 'Enable Git state sync (.gitignore rules, .looking-glass/state.sql, and Git hooks).',
                         'looking-glass git enable --init')
    git_enable.add_argument('--init', action='store_true', help='Run git init first if the directory is not in a Git repository.')
    git_enable.add_argument('--name', help='Configure repository-local Git user.name.')
    git_enable.add_argument('--email', help='Configure repository-local Git user.email.')
    command(git_ops, 'disable', 'Disable Git state sync hooks and restore private-only .looking-glass/.gitignore.',
            'looking-glass git disable')
    command(git_ops, 'status', 'Show Git repository, identity, hook, and state sync status as JSON.',
            'looking-glass git status')
    git_sync_op = command(git_ops, 'sync', 'Synchronize local SQLite state and .looking-glass/state.sql (live-reloads a running server).',
                          'looking-glass git sync')
    prefer_group = git_sync_op.add_mutually_exclusive_group()
    prefer_group.add_argument('--prefer-local', action='store_true', help='Resolve divergence by exporting local SQLite state.')
    prefer_group.add_argument('--prefer-snapshot', action='store_true', help='Resolve divergence by backing up local state and loading .looking-glass/state.sql.')
    git_sync_op.add_argument('--url', help='Override the registered HTTP loopback server address for live reload.')
    git_export = command(git_ops, 'export', 'Export local SQLite state to .looking-glass/state.sql.',
                         'looking-glass git export')
    git_export.add_argument('--force', action='store_true', help='Overwrite an externally modified .looking-glass/state.sql.')
    git_restore = command(git_ops, 'restore', 'Restore .looking-glass/state.sql into SQLite (live-reloads a running server).',
                          'looking-glass git restore')
    git_restore.add_argument('--force', action='store_true', help='Back up and replace unsynced local SQLite changes.')
    git_restore.add_argument('--url', help='Override the registered HTTP loopback server address for live reload.')
    git_hook = command(git_ops, 'hook', 'Run a Looking Glass managed Git hook.',
                       'looking-glass git hook pre-commit')
    git_hook.add_argument('hook_name', choices=('pre-commit', 'post-merge', 'post-checkout'))
    git_hook.add_argument('hook_args', nargs='*')

    projects = command(sub, 'projects', 'Discover known local projects and inspect their files.',
                       'looking-glass projects list')
    project_ops = projects.add_subparsers(dest='operation', required=True)
    command(project_ops, 'list', 'Return known roots, server URLs, and reachability as JSON.',
            'looking-glass projects list',
            'List projects registered by serve or the browser directory switch. Probe each saved address. Stopped projects remain listed.')
    show = command(project_ops, 'show', 'Show a running project, its file paths, and thread counts as JSON.',
                   'looking-glass projects show ~/project',
                   'Inspect a running project. Omit the directory to infer the nearest project from the current directory.')
    show.add_argument('directory', nargs='?', type=Path, help='Project directory; defaults to the nearest project ancestor.')
    show.add_argument('--url', help='Override the registered HTTP loopback server address.')

    tasks = command(sub, 'tasks', 'Read and change the shared task board.',
                    'looking-glass tasks --root ~/project list')
    tasks.add_argument('--root', type=Path)
    tasks.add_argument('--url')
    task_ops = tasks.add_subparsers(dest='operation', required=True)
    task_list = task_ops.add_parser('list', help='Return board revision and cards as JSON.')
    task_list.add_argument('--status', choices=('backlog','in_progress','to_review','done'))
    task_list.add_argument('--milestone-id', type=card_id, help='Include this milestone and its tasks.')
    task_list.add_argument('--query', help='Fuzzy subsequence search across title and description.')
    task_list.add_argument('--archived', action='store_true', help='Include archived cards.')
    task_read = task_ops.add_parser('read', help='Read one card and its child tasks.')
    task_read.add_argument('id', type=card_id)
    task_create = task_ops.add_parser('create', help='Create a task in backlog or a chosen column.')
    task_create.add_argument('title')
    task_create.add_argument('--author', default='Agent')
    task_create.add_argument('--status', choices=('backlog','in_progress','to_review','done'), default='backlog')
    task_create.add_argument('--parent-id', type=card_id, help='Create a checklist subitem under this card.')
    for operation in ('update', 'delete', 'move', 'outline-move'):
        task_op = task_ops.add_parser(operation, help='Change cards with a required board revision from list/read.')
        task_op.add_argument('ids', nargs='+', type=card_id)
        task_op.add_argument('--author', default='Agent')
        task_op.add_argument('--revision', required=True, type=int)
        if operation == 'update':
            task_op.add_argument('--title')
            task_op.add_argument('--description-file', type=Path, help='UTF-8 description; - reads stdin.')
            task_op.add_argument('--status', choices=('backlog','in_progress','to_review','done'))
            task_op.add_argument('--milestone', action=argparse.BooleanOptionalAction, default=None)
            task_op.add_argument('--milestone-id', type=card_id, help='Use 0 to unassign.')
            task_op.add_argument('--parent-id', type=card_id, help='Nest under a card; use 0 for the top level.')
            task_op.add_argument('--archived', action=argparse.BooleanOptionalAction, default=None)
        elif operation == 'move':
            task_op.add_argument('--status', required=True, choices=('backlog','in_progress','to_review','done'))
            task_op.add_argument('--before', type=card_id)
        elif operation == 'outline-move':
            task_op.add_argument('--parent-id', type=card_id, default=0)
            task_op.add_argument('--before', type=card_id)

    activity = task_ops.add_parser('activity', help='Read a card conversation and automatic updates.')
    activity.add_argument('id', type=card_id)
    activity.add_argument('--limit', type=int, default=100)
    activity.add_argument('--before', type=int, help='Read entries older than this activity entry ID.')
    comment = task_ops.add_parser('comment', help='Append a card comment without overwriting concurrent edits.')
    comment.add_argument('id', type=card_id)
    comment.add_argument('--author', default='Agent')
    comment_body = comment.add_mutually_exclusive_group(required=True)
    comment_body.add_argument('--body')
    comment_body.add_argument('--body-file', type=Path)
    comment_body.add_argument('--body-stdin', action='store_true')
    delete_activity = task_ops.add_parser('delete-activity', help='Delete one comment or update belonging to a card.')
    delete_activity.add_argument('id', type=card_id)
    delete_activity.add_argument('entry_id', type=int)
    delete_activity.add_argument('--author', default='Agent')

    agent = command(sub, 'agent', 'Read, search, and update discussions through the local HTTP API.',
                    'looking-glass agent --root ~/project list --status open',
                    'Use a running local project. Infer the nearest project from the current directory, or set --root. '
                    'Use its registered address, or set --url. Put --root and --url before the operation. '
                    'Results are JSON, except instructions, which prints text. Errors go to stderr with a nonzero exit code.')
    agent.add_argument('--root', type=Path, help='Project root; defaults to the nearest project ancestor.')
    agent.add_argument('--url', help='Override the registered address (fallback: http://127.0.0.1:8765).')
    operations = agent.add_subparsers(dest='operation', required=True)
    for name in ('list', 'search'):
        op = command(operations, name,
                     'List paginated thread summaries.' if name == 'list' else 'Search comment bodies and anchored quotes.',
                     'looking-glass agent list --status open' if name == 'list' else 'looking-glass agent search "shebang" --status open',
                     'Return JSON with threads, total, limit, offset, and next_offset, ordered by thread ID. '
                     'Filters combine. Search uses literal case-insensitive text. Use read for full messages and passage context.')
        if name == 'search':
            op.add_argument('query', help='Literal text to find in any comment body or anchored quote.')
        op.add_argument('--path', help='Exact workspace-relative file path, or a canonical absolute path for an outside file.')
        op.add_argument('--status', choices=('all', 'open', 'resolved'), default='all', help='Thread status (default: all).')
        op.add_argument('--author', help='Match a thread with any message by this author; exact, case-insensitive label.')
        op.add_argument('--anchor-status', choices=('attached', 'needs_reattachment'), help='Filter by anchor attachment status.')
        op.add_argument('--limit', type=int, default=50, help='Threads per page, 1–1000 (default: 50).')
        op.add_argument('--offset', type=int, default=0, help='Number of matching threads to skip (default: 0).')
        op.add_argument('--full', action='store_true', help='Include full thread fields and all messages instead of compact summaries.')
    read = command(operations, 'read', 'Read a thread, all messages, and current passage context.',
                   'looking-glass agent read 4 --context-lines 10',
                   'Return a JSON thread with context. Source context includes one-based line numbers and a current file version. '
                   'Rendered HTML context contains visible quote, prefix, and suffix. Detached anchors have no source context.')
    read.add_argument('id', type=int, help='Thread ID from list, search, or create.')
    read.add_argument('--context-lines', type=int, default=10, help='Source lines before and after the passage, 0–100 (default: 10).')
    create = command(operations, 'create', 'Create a discussion anchored to an exact source passage.',
                     'looking-glass agent create notes.md --quote "A passage" --author Agent --body "Please explain."')
    create.add_argument('path', help='Workspace-relative text file path, or canonical absolute outside path.')
    create.add_argument('--author', default='Agent', help='Comment author label (default: Agent).')
    reattach = command(operations, 'reattach', 'Reattach an existing source thread to an exact current passage.',
                       'looking-glass agent reattach 4 --quote "The replacement passage"',
                       'Read the discussion and original context before choosing the replacement. '
                       'Keep messages, original review context, and resolved/open state. '
                       'Rendered HTML threads must be reattached by selecting visible text in the browser.')
    reattach.add_argument('id', type=int, help='Thread ID from list, search, or read, including an already attached thread.')
    for op in (create, reattach):
        op.add_argument('--quote', required=True, help='Exact nonempty source passage; must be unique unless --occurrence is set.')
        op.add_argument('--occurrence', type=int, help='One-based occurrence to select when the quote repeats.')

    reply = command(operations, 'reply', 'Append a comment to an existing thread.',
                    'looking-glass agent reply 4 --author Agent --body "Here is my explanation."')
    reply.add_argument('id', type=int, help='Thread ID from list, search, or create.')
    reply.add_argument('--author', default='Agent', help='Comment author label (default: Agent).')
    reply.add_argument('--review', type=int, help='Capture reply context from this review draft instead of the disk file.')
    for op in (create, reply):
        bodies = op.add_mutually_exclusive_group(required=True)
        bodies.add_argument('--body', help='Literal text. Use single shell quotes for Markdown: double quotes execute backticks and $(...).')
        bodies.add_argument('--body-file', type=Path, help='Read UTF-8 text from a file; use - for standard input.')
        bodies.add_argument('--body-stdin', action='store_true', help='Read text from standard input. Use a quoted here-document to preserve backticks.')
    for name in ('resolve', 'reopen'):
        op = command(operations, name,
                     'Mark a completed thread as resolved.' if name == 'resolve' else 'Mark a resolved thread as open again.',
                     f'looking-glass agent {name} 4')
        op.add_argument('id', type=int, help='Thread ID from list, search, or create.')
    delete = command(operations, 'delete', 'Permanently delete a thread or one comment.',
                     'looking-glass agent delete 4 --message 8',
                     'Delete the whole thread unless --message is supplied. Deleting its last message also removes the thread.')
    delete.add_argument('id', type=int, help='Thread ID to delete or modify.')
    delete.add_argument('--message', type=int, help='Delete only this message ID, obtained from read.')
    command(operations, 'instructions', 'Print copyable agent instructions for the current workspace.',
            'looking-glass agent instructions')
    review = command(operations,'review','Read and edit persistent review drafts without writing source files.',
                     'looking-glass agent review list')
    review_ops = review.add_subparsers(dest='review_operation',required=True)
    command(review_ops,'list','List pending review drafts.','looking-glass agent review list')
    for name in ('read','history','edit'):
        op = command(review_ops,name,{'read':'Read a review draft and its current revision.',
            'history':'Read chronological edits with authors and UTC timestamps.',
            'edit':'Apply sequential Unicode-code-point edits with a revision check.'}[name],
            f'looking-glass agent review {name} 1')
        op.add_argument('id',type=int,help='Review ID from review list.')
        if name=='history':
            op.add_argument('--after',type=int,default=0); op.add_argument('--limit',type=int,default=100)
        if name=='edit':
            op.add_argument('--version',required=True,help='Exact version from the latest review read.')
            op.add_argument('--author',default='Agent')
            op.add_argument('--operations-file',type=Path,required=True,
                help='UTF-8 JSON array of {start,end,insert}, applied sequentially; - reads stdin.')
    create.add_argument('--review',type=int,help='Anchor the comment in this review draft instead of the disk file.')
    for name in ('list','search'):
        # Operations are parser objects, not separate transport mechanisms.
        operations.choices[name].add_argument('--review',type=int,help='Include draft discussions and review-local passage positions.')
    operations.choices['read'].add_argument('--review',type=int,help='Read passage context from this review.')
    return parser


def main(argv=None):
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        if args.command == 'serve':
            from .app import create_app
            from .database import project_lock, root_path
            from werkzeug.serving import run_simple
            if not 1 <= args.port <= 65535:
                parser.error('Port must be 1–65535.')
            with ExitStack() as locks:
                root = root_path(args.directory)
                locks.enter_context(project_lock(root, serving=True))
                app = create_app(root)
                app.extensions['database_locks'] = locks
                app.extensions['database_locked_roots'] = {root}
                url = f'http://127.0.0.1:{args.port}'
                app.config['LOCAL_SERVER_URL'] = url
                register_project(root, url)
                print(f'Looking Glass · {root}\nOpen {url}', flush=True)
                run_simple('127.0.0.1', args.port, app, threaded=True, use_debugger=False, use_reloader=False)
            return
        if args.command == 'projects' and args.operation == 'list':
            print(json.dumps([project_status(p) for p in known_projects()], indent=2, ensure_ascii=False))
            return
        if args.command == 'database':
            from . import database
            # SQL and JSON are portable UTF-8 payloads even when redirected
            # standard streams default to a legacy locale encoding.
            if hasattr(sys.stdout, 'reconfigure'):
                sys.stdout.reconfigure(encoding='utf-8', errors='strict', newline='\n')
            root = project_root(args.root)
            if args.operation == 'dump':
                if str(args.output) == '-':
                    database.dump(root, sys.stdout)
                else:
                    database.dump_file(root, args.output)
                return
            if args.operation == 'restore':
                if str(args.input) == '-' and hasattr(sys.stdin, 'reconfigure'):
                    sys.stdin.reconfigure(encoding='utf-8', errors='strict')
                sql = sys.stdin.read() if str(args.input) == '-' else args.input.expanduser().read_text(encoding='utf-8')
                result = database.restore(root, sql, force=args.force)
            else:
                result = database.check(root)
            print(json.dumps(result, indent=2, ensure_ascii=False))
            return
        if args.command == 'git':
            from . import git_sync
            if hasattr(sys.stdout, 'reconfigure'):
                sys.stdout.reconfigure(encoding='utf-8', errors='strict', newline='\n')
            if args.operation == 'hook':
                for message in git_sync.run_hook(args.hook_name, args.hook_args):
                    print(message, file=sys.stderr)
                return
            if args.root is not None:
                root = args.root.expanduser().resolve()
            else:
                try:
                    root = project_root(None)
                except ValueError:
                    cwd = Path.cwd().resolve()
                    if args.operation in ('enable', 'status') or git_sync.git_root(cwd) is not None:
                        root = cwd
                    else:
                        raise
            if args.operation == 'enable':
                result = git_sync.enable(root, init_git=args.init, name=args.name, email=args.email)
            elif args.operation == 'disable':
                result = git_sync.disable(root)
            elif args.operation == 'status':
                result = git_sync.status(root)
                result['identity'] = git_sync.get_identity(root)
            elif args.operation == 'sync':
                prefer = 'local' if args.prefer_local else 'snapshot' if args.prefer_snapshot else None
                result = git_sync.sync(root, prefer=prefer, server_url=args.url)
            elif args.operation == 'export':
                result = git_sync.export_snapshot(root, force=args.force)
            else:
                result = git_sync.restore_snapshot(root, force=args.force, server_url=args.url)
            print(json.dumps(result, indent=2, ensure_ascii=False))
            return
        root = project_root(args.directory if args.command == 'projects' else args.root)
        url = project_url(root, args.url)
        check_project(root, url)

        def call(route, method='GET', data=None):
            return api(root, url, route, method, data)

        if args.command == 'tasks':
            if args.operation in ('list', 'read', 'create'):
                result = call('tasks')
                if args.operation == 'list':
                    def matches(card):
                        text = iter((card['title'] + ' ' + card['description']).lower())
                        query = (args.query or '').strip()
                        if re.fullmatch(r'#?[Mm]\d+', query):
                            return card.get('milestone_reference') == '#M' + str(int(re.sub(r'^#?[Mm]', '', query)))
                        if re.fullmatch(r'#?[Cc]\d+', query):
                            return card['id'] == card_id(query)
                        return all(char in text for char in query.lower())
                    result['cards'] = [card for card in result['cards']
                                       if (args.archived or not card['archived'])
                                       and (not args.status or card['status'] == args.status)
                                       and (args.milestone_id is None or card['id'] == args.milestone_id or card['milestone_id'] == args.milestone_id)
                                       and matches(card)]
                elif args.operation == 'read':
                    descendants = {args.id}
                    for _ in range(32):
                        descendants.update(card['id'] for card in result['cards'] if card['parent_id'] in descendants)
                    result['cards'] = [card for card in result['cards'] if card['id'] in descendants]
                    if not any(card['id'] == args.id for card in result['cards']):
                        raise ValueError('Card does not exist.')
                elif args.operation == 'create':
                    result = call('tasks', 'POST', dict(action='create', revision=result['revision'], title=args.title, status=args.status, parent_id=args.parent_id or None, author=args.author))
            elif args.operation == 'activity':
                query = {'limit':args.limit}
                if args.before is not None:
                    query['before'] = args.before
                result = call(f'tasks/{args.id}/activity?' + urlencode(query))
            elif args.operation in ('comment', 'delete-activity'):
                data = dict(action=args.operation.replace('-', '_'), id=args.id, author=args.author)
                if args.operation == 'comment':
                    if args.body_file and str(args.body_file) != '-':
                        data['body'] = args.body_file.expanduser().read_text(encoding='utf-8')
                    elif args.body_stdin or args.body_file:
                        data['body'] = sys.stdin.read()
                    else:
                        data['body'] = args.body
                else:
                    data['entry_id'] = args.entry_id
                result = call('tasks', 'POST', data)
            else:
                data = dict(action=args.operation, ids=args.ids, revision=args.revision, author=args.author)
                if args.operation == 'update':
                    changes = {key:getattr(args,key) for key in ('title','status','milestone','milestone_id','archived','parent_id') if getattr(args,key) is not None}
                    for key in ('milestone_id','parent_id'):
                        if key in changes:
                            changes[key] = changes[key] or None
                    if args.description_file:
                        changes['description'] = sys.stdin.read() if str(args.description_file) == '-' else args.description_file.read_text(encoding='utf-8')
                    data['changes'] = changes
                elif args.operation == 'move':
                    if len(args.ids) != 1:
                        raise ValueError('Move takes exactly one card ID; use update --status for bulk moves.')
                    data.update(id=args.ids[0], status=args.status, before=args.before)
                elif args.operation == 'outline-move':
                    data.update(action='outline_move',parent_id=args.parent_id or None,before=args.before)
                result = call('tasks', 'POST', data)
        elif args.command == 'projects':
            result = call('workspace')
            result.update(url=url, reachable=True, thread_counts={
                status:call('threads?' + urlencode({'status':status, 'limit':1}))['total']
                for status in ('all', 'open', 'resolved')})
        elif args.operation == 'instructions':
            print(call('agent-instructions')['instructions'])
            return
        elif args.operation == 'review':
            if args.review_operation=='list': result=call('reviews')
            elif args.review_operation=='read': result=call(f'reviews/{args.id}')
            elif args.review_operation=='history': result=call(f'reviews/{args.id}/edits?'+urlencode(dict(after=args.after,limit=args.limit)))
            else:
                raw=sys.stdin.read() if str(args.operations_file)=='-' else args.operations_file.read_text(encoding='utf-8')
                result=call(f'reviews/{args.id}','PATCH',dict(version=args.version,operations=json.loads(raw),author=args.author,role='agent'))
        elif args.operation in ('list', 'search'):
            query = dict(status=args.status, limit=args.limit, offset=args.offset,
                         summary='false' if args.full else 'true')
            if args.review is not None: query['review']=args.review
            for key, value in (('path', args.path), ('author', args.author),
                               ('anchor_status', args.anchor_status), ('q', getattr(args, 'query', None))):
                if value is not None:
                    query[key] = value
            result = call('threads?' + urlencode(query))
        elif args.operation == 'read':
            query={'context_lines':args.context_lines}
            if args.review is not None: query['review']=args.review
            result = call(f'threads/{args.id}?' + urlencode(query))
        elif args.operation == 'reattach':
            thread = call(f'threads/{args.id}')
            if thread['anchor_kind'] != 'source':
                parser.error('Rendered HTML anchors require selecting the replacement text in the browser.')
            file = call('file?' + urlencode({'path':thread['path']}))
            selection = source_selection(parser, file, args.quote, args.occurrence)
            result = call(f'threads/{args.id}', 'PATCH', selection)
        elif args.operation in ('create', 'reply'):
            if args.body_file is not None and str(args.body_file) != '-':
                message_body = args.body_file.expanduser().read_text(encoding='utf-8')
            elif args.body_stdin or args.body_file is not None:
                message_body = sys.stdin.read()
            else:
                message_body = args.body
            if args.operation == 'reply':
                result = call(f'threads/{args.id}/replies', 'POST', dict(body=message_body, author=args.author,
                              **({'review_id':args.review} if args.review is not None else {})))
                print(json.dumps(result, indent=2, ensure_ascii=False))
                return
            file = call(f'reviews/{args.review}') if args.review else call('file?' + urlencode({'path':args.path}))
            if file.get('path')!=args.path: parser.error('Review belongs to another file.')
            selection = source_selection(parser, file, args.quote, args.occurrence)
            result = call('threads', 'POST', dict(path=args.path, **selection, author=args.author, body=message_body,
                          **({'review_id':args.review} if args.review else {})))
        elif args.operation == 'delete':
            route = f'threads/{args.id}' + (f'/messages/{args.message}' if args.message is not None else '')
            result = call(route, 'DELETE')
        else:
            result = call(f'threads/{args.id}', 'PATCH', dict(resolved=args.operation == 'resolve'))
        print(json.dumps(result, indent=2, ensure_ascii=False))
    except HTTPError as e:
        print(e.read().decode(), file=sys.stderr)
        raise SystemExit(1)
    except Exception as e:
        from .workspace import Problem
        if isinstance(e, Problem):
            print(str(e), file=sys.stderr)
            raise SystemExit(1)
        if isinstance(e, (URLError, OSError, ValueError, sqlite3.Error)):
            print(f'Cannot access local project: {e}', file=sys.stderr)
            raise SystemExit(1)
        raise


if __name__ == '__main__':
    main()
