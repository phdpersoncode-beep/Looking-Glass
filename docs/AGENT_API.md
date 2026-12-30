# Local discussion interface

Base URL: `http://127.0.0.1:8765/api`. The server must already be running on
the same machine and opened on the selected project. Restart servers started
before a CLI upgrade so their API supports the new commands.

## Installed CLI

```bash
uv tool install --editable /absolute/path/to/Looking-Glass
looking-glass projects list
looking-glass projects show /absolute/path/to/project
looking-glass agent --root /absolute/path/to/project list --status open
looking-glass agent search 'shebang' --status open --author Altay
looking-glass agent read 2 --context-lines 10
looking-glass agent reattach 2 --quote 'Exact replacement passage'
looking-glass agent reply 2 --author OpenCode --body 'My explanation.'
looking-glass agent instructions
looking-glass agent --help
looking-glass agent search --help
```

Every command provides `--help` with options and an example. Put `--root` and
`--url` before the agent operation. Without `--root`, the CLI searches current-directory
ancestors for project metadata or a registered root. Without `--url`, it uses the
registered address, falling back to `http://127.0.0.1:8765`.

`serve` registers its root and address. Browser directory switches register the
new root. The registry defaults to `~/.config/looking-glass/projects.sqlite3`.
`XDG_CONFIG_HOME` changes the configuration base. `LOOKING_GLASS_CONFIG_DIR`
overrides the configuration directory. The registry stores roots and URLs, never tokens.
Projects remain listed when stopped; reachability requires an authenticated root match.
`projects show` returns file paths and all/open/resolved thread counts.

`list` and `search` share `--status`, `--path`, `--author`, `--anchor-status`,
`--limit`, `--offset`, and `--full`. Search matches literal, case-insensitive text
in anchored quotes and all comment bodies. Author matching uses an exact,
case-insensitive label on any message. Filters combine.

Results contain `threads`, `total`, `limit`, `offset`, and `next_offset`.
Threads are ordered by ID. The default page size is 50; the maximum is 1000.
Summaries include IDs, paths, quotes, state, message count, and the last message
with its body limited to 240 characters. Use `--full` for complete messages.
`read` includes current passage context with 10 surrounding lines by default.
Commands print JSON; `instructions` prints text. Errors use stderr and a nonzero exit code.

## File references in messages

Use `@src/part.py` or `@"notes/design sketch.md"` in a comment/reply body to
reference a workspace file. The browser renders a clickable link with the same
styling as thread references; CLI/API bodies remain plain Markdown. Code spans,
code blocks, existing links, and email addresses are left alone. The human's
comment editor offers fuzzy `@` completion respecting `.looking.ignore`.
References are explicit paths and are not rewritten after file moves. See
[explorer behavior](EXPLORER.md) for moving files while preserving discussions.

## Non-destructive review drafts

In review mode, edit the saved draft through the local interface; direct filesystem
writes change the original file. Discover the review ID and current version first:

```bash
looking-glass agent review list
looking-glass agent review read 1
looking-glass agent review history 1 --after 0 --limit 100
looking-glass agent review edit 1 --version 'review:1:0' --author Codex --operations-file edits.json
looking-glass agent list --review 1
looking-glass agent read 2 --review 1
looking-glass agent create notes.md --review 1 --quote 'Proposed passage' --body-file comment.md
looking-glass agent reply 2 --review 1 --author Codex --body-file reply.md
```

Use the exact version returned by `review read`, rather than the example version.
`edits.json` is an array of sequential operations, for example
`[{"start":0,"end":3,"insert":"New"}]`. Offsets count Unicode code points in
accepted draft content, excluding removed display text. A stale revision returns
409 without applying edits; reread and reconcile deliberately. History includes
removed/inserted text, author, human/agent role, and UTC timestamps.

Each operation uses positions after the previous operation; `end` is exclusive.
Count CRLF as two code points, rather than normalizing line endings. A batch
allows 1–1000 operations. `--operations-file -` reads standard input. History
returns `next_after` for pagination; pass it as `--after` for the next page.

`--review` also controls the context saved with a reply on an existing ordinary
thread. Omit it for ordinary disk context. New draft discussions remain separate
until approval; ordinary threads have independent draft anchors. Humans approve
the active file in the browser. Approval writes only accepted text, promotes its
discussion anchors, and refuses to overwrite an original that changed on disk.

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/reviews` | List pending drafts |
| POST | `/reviews` | Start/resume with `{path,version}` from the disk file |
| GET | `/reviews/1` | Read base, accepted content, segments, revision and version |
| GET | `/reviews/1?version=review:1:0` | Return 304 when unchanged |
| PATCH | `/reviews/1` | Apply `{version,author,role,operations}` |
| GET | `/reviews/1/edits?after=0&limit=100` | Paginated chronological operations |
| POST | `/reviews/1/approve` | Apply `{version}` after the human's approval |

Thread list/read use the `review` query parameter; create/reply/anchor updates use
`review_id` in their JSON body. All routes require the existing local token. Human
autosaves may request `minimal:true` for a small acknowledgement.

## Repairing source anchors

Read the discussion and its original review context before deciding which current
passage replaces the old one. Then use:

```bash
looking-glass agent reattach 32 --quote 'The 8/8 dev/test split is accepted.'
looking-glass agent reattach 32 --quote 'Repeated passage' --occurrence 2
```

`reattach` uses the thread's existing file, finds the exact quote, and sends its
Unicode offsets and current file hash through `PATCH /threads/32`. A repeated
quote requires a one-based `--occurrence`. Empty/missing/ambiguous quotes and stale
file versions fail without changing the anchor. Reattachment preserves comments,
attachments, immutable original context, and open/resolved state. It also repairs
an already attached thread pointing at the wrong passage. It never edits the file.
Rendered selections from authored HTML create ordinary source threads with raw
HTML quotes and offsets. Rendered-only threads (legacy or script-generated content)
require selecting visible text in the browser; source quotes cannot reliably
identify runtime-generated content.

After a file edit, automatic source reconciliation shares work across all its
threads. Unchanged ranges and unique exact quotes remain attached. Repeated quotes
need unique context; a changed quote additionally needs unique unchanged context
on both sides and substantial surviving text. Character diffs and searches have
per-file work limits. Deleted, uncertain, or over-budget matches become
`needs_reattachment`, retaining their last quote and original review context.
Polling an unchanged file does not retry failed matches. Use `reattach` once the
replacement is clear; ask for guidance if the discussion does not establish it.

## Markdown bodies and shell quoting

`create` and `reply` accept exactly one of `--body`, `--body-file FILE`, or
`--body-stdin`. `--body-file -` also reads standard input. Files use UTF-8.
Bash executes backticks and `$(...)` inside double quotes before the CLI sees
anything. Use single quotes for short literal text, or a file/quoted here-document:

````bash
looking-glass agent reply 2 --body-file explanation.md
looking-glass agent reply 2 --body-stdin <<'MARKDOWN'
Use `width` as the named parameter.
```python
width = 12
```
MARKDOWN
````

## HTTP API

Each request needs the `X-Looking-Glass-Token` header. Its value is the contents
of `<project>/.looking-glass/token`. This file is created with owner-only access
on Unix. The CLI reads it automatically. The server rejects cross-origin calls
and accepts only loopback hostnames. HTML report previews never receive this token.
There are no built-in model calls or automatic editing passes.

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/threads?path=welcome.md` | List threads; omit `path` for all files |
| GET | `/threads/1/original` | Exact saved review source and anchor metadata |
| GET | `/threads/1/messages/2/original` | Saved source when that comment was added |
| GET | `/threads/1` | Read one thread and all messages |
| POST | `/threads` | Create an anchored thread |
| POST | `/threads/1/replies` | Append a reply |
| PATCH | `/threads/1` | Resolve/reopen or reattach |
| DELETE | `/threads/1` | Delete a thread and all its comments |
| DELETE | `/threads/1/messages/2` | Delete one comment; remove an empty thread |
| POST | `/threads/1/attachments` | Upload a multipart `file` field (up to 64 MiB) |
| GET | `/attachments/1` | Download the original attachment bytes |
| PATCH | `/attachments/1` | Rename with `{"name":"feedback.json"}` |
| DELETE | `/attachments/1` | Remove an attachment |
| GET | `/file?path=welcome.md` | Read current disk text and version |
| PUT | `/file` | Save with a required current version hash |
| GET | `/workspace` | Workspace root and available file paths |
| GET | `/project` | Workspace root only, for inexpensive identity checks |
| GET | `/agent-instructions` | Copyable instructions for this workspace and server |
| GET | `/git` | Repository status, changed workspace files, Git identity, and Looking Glass Git sync status |
| POST | `/git/init` | Initialize Git, protect `.looking-glass/`, optionally set local identity and enable Git sync |
| POST | `/git/identity` | Configure repository-local Git `user.name` and `user.email` |
| GET | `/git/sync` | Looking Glass Git sync status (`.looking-glass/state.sql`, hooks, ignore rules, 3-way state) |
| POST | `/git/sync/enable` | Configure `.looking-glass/.gitignore`, managed hooks, and initial export/restore |
| POST | `/git/sync/disable` | Remove managed Git hooks and restore private-only `.looking-glass/.gitignore` |
| POST | `/git/sync/export` | Export local SQLite state to `.looking-glass/state.sql` |
| POST | `/git/sync/restore` | Validate and restore `.looking-glass/state.sql` live without stopping the server |
| POST | `/git/sync` | Smart 3-way sync (optional `{"prefer":"local"|"snapshot"}` to resolve divergence) |
| POST | `/git/checkpoint` | Create a selected-file local commit (optional `include_state: true` for `.looking-glass/state.sql`) |
| GET | `/git/history?limit=100` | Paged branch graph metadata and commit messages |
| GET | `/git/baseline?path=welcome.md` | Last committed text for editor gutter markers |

Paths above are relative to `/api`. Full thread responses include `attachments`
with `id`, `thread_id`, `name`, `size`, and `media_type`. Display names can change;
download bytes remain unchanged. Attachments belong to the thread, survive server
restarts, and are removed when the thread or its last message is deleted. All four
attachment endpoints require the same token as other API requests.

### Thread queries and context

`GET /threads` without query options retains its full-array response for existing callers.
An optional `path` alone also retains that response. Supply any option below
to request a paginated response:

| Parameter | Meaning |
| --- | --- |
| `status` | `all` (default), `open`, or `resolved` |
| `q` | Literal, case-insensitive substring in quotes or message bodies |
| `author` | Exact, case-insensitive author label on any message |
| `anchor_status` | `attached` or `needs_reattachment` |
| `limit` | Page size, 1–1000; default 50 |
| `offset` | Nonnegative matching-thread count to skip; default 0 |
| `summary` | `true` (default) for compact summaries; `false` for complete threads |

```json
{"threads": [], "total": 0, "limit": 50, "offset": 0, "next_offset": null}
```

`GET /threads/1?context_lines=10` adds a `context` object. The allowed range is 0–100.
Source context contains the current `version`, one-based `start_line` and `end_line`,
one-based `first_line` and `last_line`, and unmodified `content` for those lines.
Rendered context contains `kind: "rendered"`, `quote`, `prefix`, and `suffix`.
Unreliable source anchors return `kind: "unavailable"` with a `reason`.
Without `context_lines`, the original thread response remains unchanged.

### Creating and updating discussions

Create body:

```json
{
  "path": "welcome.md",
  "start": 0,
  "end": 10,
  "version": "<version returned by GET /file>",
  "author": "Codex",
  "body": "Explain this passage."
}
```

Offsets are zero-based **Unicode code points**, with an exclusive `end`, in the
actual disk text (including CRLF when present). Do not count UTF-8 bytes or
JavaScript UTF-16 code units. For `🪞 Hello`, `Hello` starts at offset 2. Use the
CLI's exact `--quote` option to avoid manual offsets.

Reply body: `{"author":"Codex","body":"A proposed explanation."}`.
Resolve body: `{"resolved":true}`. Reopen: `{"resolved":false}`.
Reattach body: `{"start":12,"end":30,"version":"<current file version>"}`.

Deletion returns `{"deleted":true}`. Message IDs come from a thread's `messages` array.
The CLI supports `delete THREAD_ID` and `delete THREAD_ID --message MESSAGE_ID`.
Deleting the last message removes the thread and its anchor. Deletion is permanent.

A response thread includes `id`, `path`, `start`, `end`, `quote`, `anchor_status`,
`resolved`, timestamps, and a `messages` array. `anchor_status` is either
`attached` or `needs_reattachment`. Treat an orphan as a question for a human,
not permission to guess another passage.

HTML selections with provable source mappings use `anchor_kind: "source"`, raw HTML
`quote`/offsets, ordinary source context, and CLI reattachment. No preview markup is
saved in the workspace. Rendered-only threads use `anchor_kind: "rendered"` and have
`render_anchor` containing `quote`, `prefix`, and `suffix`. Its `start` and `end`
are placeholders, not HTML-source positions. Agents can list, read, reply, resolve,
reopen, and delete rendered threads through the existing CLI.

To create a rendered thread through the API, replace `start` and `end` with:

```json
{"render_anchor":{"quote":"Visible report text","prefix":"","suffix":""}}
```

The quote must match rendered text. Prefix and suffix each allow up to 48 characters.
The browser checks attachment while the report is open. Reattach with a PATCH body
containing `render_anchor` and the current file `version`. Source-offset reattachment
is rejected for rendered threads.

```bash
token="$(cat ./demo_dir/.looking-glass/token)"
curl -H "X-Looking-Glass-Token: $token" \
  'http://127.0.0.1:8765/api/threads?path=welcome.md'
curl -X POST -H "X-Looking-Glass-Token: $token" \
  -H 'Content-Type: application/json' \
  -d '{"author":"Codex","body":"I can clarify the example."}' \
  http://127.0.0.1:8765/api/threads/1/replies
```

Errors are JSON objects with an `error` string. `409` means the disk file or
selection became stale; read the file again and reconcile deliberately. `401`
means the token is missing or invalid. `403` means an origin/path is forbidden.
`404` means a file/thread is missing. Invalid input returns `400`.


### Commit anchors and original context

Thread and message objects include `commit_hash` and small `origin` metadata.
The hash records HEAD when the discussion/comment was captured. An immutable,
compressed source snapshot preserves the exact reviewed content, including
uncommitted changes and untracked files. Reattachment changes the live anchor;
it never overwrites the original. File deletion keeps discussions and replies.
The two `/original` routes return `{path,content,origin}`, with original quote,
positions, rendered quote context, commit hash, and snapshot hash. They require
the local token and do not read or restore the working file.

Legacy discussions are marked `recovered` (last observed source) or
`recovered_quote` (only the quote survived). Their hash is captured at migration,
not an invented historical commit. Without Git or a first commit, the hash is
null and the review snapshot still survives. A reply on a missing passage uses
`inherited` context and records the current HEAD. Runtime-generated HTML text is
retained as quote/prefix/suffix; the snapshot preserves the HTML source.

### Comments with files

`POST /threads` and `POST /threads/1/replies` also accept multipart form data:
a `data` field containing the existing JSON request, and repeated `files` fields.
A comment may have an empty body when it includes a file. Maximum: 16 files and
64 MiB combined, with multipart framing allowed by the request limit. On a file
failure, the new comment and its partial uploads are removed so a retry is safe.
Attachment metadata includes nullable `message_id`: legacy/thread-level files
have null; files sent with a comment belong to that comment. Deleting a comment
removes its own files. The standalone attachment endpoint accepts an optional
`message_id` form field, verified to belong to the target thread.

### Git graph pagination

`GET /git/history` returns local and fetched remote `branches`, `commits`, `tips`,
and `next_offset`. Commits include parents, author/committer identities, date,
short subject, and full message. Use repeated `branch=refs/heads/name` parameters
to select branches. The default includes all branches and detached HEAD.
For the next page, repeat the returned `tip` hashes and send `offset=next_offset`;
this freezes the traversal while new commits are made. The limit is 1–200
(default 100). History is newest first with ancestry order preserved. No fetch,
checkout, index mutation, or automatic commit occurs.

## Commit and branch discussions

Create a history discussion with `POST /threads` and
`{"git_target":{"kind":"commit","ref":"FULL_COMMIT_HASH"},"author":"Altay","body":"Review"}`.
For branches use `kind: "branch"`, the full `refs/heads/...` or `refs/remotes/...`
reference, and optionally `commit_hash` to reject a branch that moved since selection.
Do not include file-passage fields in the same request.

The thread's `anchor_kind` is `commit` or `branch`; `git_target` contains its
identity, label, original commit hash, and discussion path. Reply, resolve,
attachments, deletion, search, and original-context endpoints work as usual.
Commit discussions preserve that exact commit. Branch discussions stay on the
branch reference as it moves; each reply captures the current tip when available.
Saved context survives branch deletion and does not require a live file.


## PDF reading and database bookmarks

`GET /api/pdf?path=paper.pdf` returns `version` (SHA-256 of original bytes),
`pages`, `bookmarks`, `bookmark_revision`, and `bookmarks_stale`. Optional
`version` and `bookmark_revision` query parameters return 304 when both match.
`GET /api/binary?path=paper.pdf` streams the original, token-authenticated bytes.
PDFs cannot be saved as text or used for review drafts.

`PUT /api/pdf/bookmarks` accepts `path`, current `version`, `bookmark_revision`,
and the complete ordered `bookmarks` list. Each entry is
`{"id":"stable-id","title":"Introduction","page":1,"level":0}`.
Pages are one-based; levels are a flat preorder starting at zero with no gaps.
IDs must be unique. The limit is 2,000 entries, 500 characters per title, and
32 levels of nesting. A stale file hash or bookmark revision returns 409.
An empty list persists removal of all bookmarks, including across restarts.
Saving confirms bookmark targets for the current PDF version. This operation
only updates `.looking-glass/state.sqlite3`, never the PDF.

`POST /api/threads` accepts the usual `path`, `body`, `author`, `version`, plus
`pdf_anchor: {"page":1,"quote":"selected text","rects":[[0.1,0.2,0.3,0.02]]}`.
Rectangles use normalized `[left, top, width, height]` coordinates of the rendered
page, including its rotation. The reader supplies these from actual text
selection. There may be 1–1,000 rectangles and up to 50,000 quote characters.
The stored thread has `anchor_kind: "pdf"` and its `render_anchor` also records
the exact PDF version. Replies, attachments, editing/deleting comments,
resolution, search, and original-context endpoints work as usual.
`GET /api/threads/<id>?context_lines=10` includes `context.kind: "pdf"`, page,
quote, rectangles, and version. `PATCH /api/threads/<id>` with `pdf_anchor` and
current `version` explicitly reattaches a PDF passage while retaining its
immutable original quote. PDF CLI creation/reattachment currently requires
these API calls; the source-offset CLI commands apply to text files.

## Shared planning

Use `looking-glass tasks` or the token-protected `/api/tasks` endpoints to plan alongside people. Read the board revision before changing cards; stale writes return 409. See [Tasks](TASKS.md) for the full CLI and API contract.

Card references such as `C01` are accepted by `tasks` commands (quote `'#C01'` in a shell). Use `tasks activity C01`, `tasks comment C01 --author Agent --body-file reply.md`, and `tasks delete-activity C01 ENTRY_ID` for the card conversation. Activity is read separately from board snapshots; field changes generate updates automatically. See [Tasks](TASKS.md#comments-and-activity).

Milestones use saved #M numbers. Use `tasks list --query M12` to resolve #M12, then
use the permanent `card_reference` for read/write commands. The sidebar reorders
milestones through the `milestone_move` action with `id` and `before` (an active
milestone ID or null to append). The action reassigns existing active numbers in
order and logs the changes. Archived numbers stay reserved.
The sidebar can insert a milestone with `create`, `milestone: true`, and
`before` using the same placement rules. The board sends `archive_done` with
the Done column's visible task IDs. Only active, completed tasks can be archived
by this action.

Each card also has `parent_id` and `outline_position` for the editable task sidebar
and checklists. Subitems are full cards; descendants inherit `milestone_id` from
their root milestone. Use `tasks create 'Subitem' --parent-id C02`,
`tasks update C03 --revision N --parent-id C02`, or
`tasks outline-move C03 --revision N --parent-id C02 --before C04`.
Use parent 0 for the root; omit `--before` to append. The API action is
`outline_move` with `ids`, `parent_id` (integer/null), and `before` (integer/null).
Task outline order is separate from column order; milestones stay at the root and
sort by number. `tasks read` includes the card's complete subtree. Cycles, nesting
milestones, and stale moves are rejected atomically. See [Task outline](TASKS.md#task-outline-and-keyboard-editing).
Snapshot `reference` is the display label; `card_reference` always retains the #C
identity. Existing displayed numbers are preserved on upgrade.
