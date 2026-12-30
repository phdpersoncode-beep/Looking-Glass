# Application architecture

One Flask process serves a loopback-only application and a small JSON HTTP API.
Files under the chosen project root are authoritative; SQLite stores threads,
messages, anchor positions and the last observed file text used for reconciliation.
CodeMirror 6 owns document editing and undo history. HTMX refreshes the file tree;
the discussion view patches changed cards and messages by identity. The application store owns navigation intent, focus and preferences; document
sessions own content/undo; surface adapters own decorations and Three.js viewers; Tailwind is compiled locally.

```
looking_glass/
  app.py         HTTP routes, loopback/token protection
  workspace.py   file reads, optimistic saves and public discussion facade
  discussion_store.py SQLite schema and connection lifetime
  discussion_queries.py queries and shared review visibility
  discussion_reconciliation.py anchor reconciliation and refresh
  anchors.py     conservative anchor mapping across edits
  revisions.py   selected-file Git checkpoints with a temporary index
  git_sync.py    automated .looking-glass/state.sql Git sync, ignore hygiene, and managed hooks
  database.py    deterministic SQLite snapshot dump/restore/check and maintenance leases
  cli.py         server, Git sync, database, task, and agent commands
  projects.py    user-level project registry and root/address inference
  instructions.py portable browser/CLI agent instructions
  templates/     application shell and HTMX fragments
  static/        committed local build assets
frontend/        client source and Tailwind source
demo_dir/        Markdown, text, code, JSONL, HTML, ASCII and binary STL
tests/          persistence, conflict, anchors, isolation, Git and browser checks
```

The server opens one directory per invocation. A root-bound database at
`.looking-glass/state.sqlite3` and a persistent local API token sit inside it.
The browser can switch the running server to another directory. The new workspace
has its own token and database. A user-level SQLite registry records known roots
and server addresses without tokens. CLI requests verify the server's root.

Thread search, filters, pagination, summaries, and source context live in
`discussion_queries.py` behind the `Workspace` facade and are exposed through the HTTP API. Existing unpaginated calls
remain available for the browser. The CLI uses the shared query implementation.

Discussion bodies remain Markdown in SQLite and API responses. The client uses
`frontend/markdown-render.mjs` for sanitized rendering, shared table overflow,
syntax highlighting, and diagrams. Comment markup cannot supply application
controls or styling. Compact typography uses the document's Markdown rules.
`markdown-math.mjs` configures a shared Marked parser that recognizes math before
Markdown consumes TeX syntax. Per-render random placeholders survive sanitization;
only those placeholders receive trusted KaTeX-generated markup afterward, with
`trust: false`, bounded expansion/size, and fresh per-formula macro state. Authored
markup cannot impersonate math slots. KaTeX HTML plus MathML, CSS, all referenced
fonts, and its license are bundled locally, including in Python distributions.
`markdown-source.mjs` maps each equation to one atomic source passage. Highlight
updates recolor its wrapper without replacing KaTeX's layout or duplicating its
hidden MathML in source coordinates. Live math and tables share the mapped widget
lifecycle; a cached shared parse prevents re-lexing on focus/annotation updates.
Display widgets keep their edit control outside normal layout, use intrinsic
equation widths, and compact adjacent blank source lines without changing the
document or its offsets. A mouse drag contained in mapped math keeps a valid
native selection; if browser caret hit testing collapses it in positioned math,
the renderer selects the visible equation as its atomic source passage. It
ignores clicks and horizontal scrollbar drags and releases temporary handlers on
pointer completion/cancellation or window blur.
`frontend/text-selection.mjs` paints selected text runs instead of block boxes,
without changing selection contents or anchor coordinates. CodeMirror uses a
measurement layer; native rendered selections use CSS Custom Highlights.
Live tables update annotation marks in place while their source and offset stay
unchanged, preserving native cell selections through background discussion updates.
The application store derives the clicked passage's discussions; sidebar
filtering projects them onto the existing cards. `frontend/thread-spotlight.mjs`
projects the passage heading and retains list geometry. Cards never move or acquire copies. A compact
header provides the passage thread count and an All discussions return control
with an Esc key hint and accessible shortcut metadata.
The original list scroll is retained across passage changes and restored on
return or Escape; incidental focus changes do not dismiss the view. Markdown
marks and the HTML bridge carry overlapping thread IDs. Refreshes include new
threads on the passage and preserve reply drafts, focus/cursor positions, and
sidebar scroll. Only explicit passage navigation moves the reading pane;
opening a document highlight or collapsing a focused discussion does not scroll it.
Resolving preserves reading position, including in zen mode. A collapsed sidebar icon or general card click explicitly navigates and opens
spotlight without first revealing its card in the full list, so Escape restores
the saved list position. Spotlight keyboard navigation derives the full scoped
queue and uses the resolved passage as its starting point after resolution.
Zen deletion captures that queue before the write and advances through open
threads after success. Search stays above the heading and total-count row.

During a highlight inspection click, live Markdown retains its current syntax
visibility and CodeMirror defers caret scrolling. A short measurement sequence
preserves the clicked source character's screen position through sidebar reflow;
mapped Markdown uses its source offset because annotation updates replace marks.
Live table widgets use their editor scroller and native selection, independently
of any prior source selection. The HTML bridge retains a report-local text range
through iframe resizing. New pointer gestures, dragging, wheel input, and keys
cancel the protection, keeping selection, scrolling, and editing available.

Anchors use Unicode character offsets plus quotes and context. Sequence matching
maps unchanged passages and ordinary edits inside a passage. Removed passages,
duplicate relocation candidates and uncertain matches become `needs_reattachment`.
Dirty editor ranges are mapped immediately by CodeMirror; server reconciliation
is authoritative after save or external change. Thread creation first saves a
dirty document and verifies the current content hash.

HTML uses a sandboxed iframe without `allow-same-origin`. Creating a preview needs
the application token; its separate temporary URL grants access only to that HTML.
Report scripts receive no API token and cannot read the parent or call protected APIs.
`frontend/html-source.mjs` uses parse5 source locations to add temporary identities
only to existing tags in the preview copy. The bundled `frontend/html-preview.js`
bridge binds unchanged text nodes, decodes entity/line-ending boundaries, and sends
raw UTF-16 selection ranges. The parent converts these to Python code points and
uses ordinary source threads; source highlights project back into visible text.
Mappings are conservative: dynamic or reordered selections without a provable
contiguous source range retain rendered-only quote/context anchors. Runtime DOM
changes cannot mark a valid on-disk source anchor detached. Navigation falls back
to source when its text is not visible. The parent requests a fresh selection
before posting or reattaching, and validates the preview window/channel/origin.
Local linked assets remain unsupported; reports should be self-contained.

Git is optional until a user explicitly initializes a repository. Initializing Git
from Looking Glass immediately writes `.looking-glass/.gitignore` so local tokens,
live SQLite files, backups, caches, and uploads stay out of Git. Saving never
commits. Checkpoints build a temporary index from HEAD, add only selected paths
(plus `.looking-glass/state.sql` when opted in), create a commit, and advance HEAD
with compare-and-swap. Selected pre-staged files are rejected. Unrelated staged
files, unstaged files and untracked files stay intact. Enabling Git sync configures
`.looking-glass/.gitignore` to track only `.looking-glass/state.sql`, installs
non-destructive repo-local `pre-commit`, `post-merge`, and `post-checkout` hooks,
bootstraps fresh clones automatically on first open, and coordinates live SQLite
reloads through the running server's workspace lock (`X-Looking-Glass-State-Generation`).

Verification focuses on data preservation: edits, stale saves, deleted/ambiguous
anchors, SQLite restarts, token isolation, path traversal, selected checkpoints,
and the browser workflow. No models are called and no files are executed.

## State and controller boundaries

See [STATE_CONTRACTS.md](STATE_CONTRACTS.md) for ownership and interaction rules.

| Module | Responsibility |
| --- | --- |
| `frontend/app-state.mjs` | Pure transitions, focus/spotlight/search/scope/preferences and visible-thread selectors |
| `frontend/navigation.mjs`, `thread-navigation.mjs` | Request completion, supersession, destination policy and explicit reveal effects |
| `frontend/document-session.mjs` | Compatible per-mode editor snapshots; suspended reading-surface lifetimes |
| `frontend/coordinates.mjs`, `passages.mjs`, `markdown-source.mjs` | Named Unicode/CRLF boundaries, conservative resolution, passage groups and source mapping without browser objects |
| `frontend/review-sync.mjs` | Per-document operations, frozen save batches, remote revision guards, conflicts and confirmed approval targets |
| `frontend/discussion-view.mjs`, `composer.mjs` | Keyed cards/messages; one owner for reply body, attachments and sending state |
| `frontend/discussion-lifetime.mjs` | Authoritative index observations; retain hidden mode scopes and retire observed deletions |
| `looking_glass/discussion_store.py` | Existing SQLite schema and connection lifetime |
| `looking_glass/discussion_reconciliation.py` | Conservative ordinary-file reconciliation and refresh |
| `looking_glass/discussion_queries.py` | Shared review visibility plus specialized lean navigation/search queries |

`app.js` composes these owners and contains surface adapters and browser event
bindings. It does not choose focus while filtering or rendering. Navigation
resolves as ready or superseded, rejects load failures, and never cancels a write.
Discussion, index and review requests reject obsolete session/revision results.
An HTML surface becomes ready after its isolated bridge handshake.

Mode changes prepare all affected sessions before committing any visible mode or
preference change. Compatible Edit and Review snapshots retain independent
CodeMirror selections and undo histories. Review preference remains separate from
the effective session mode, so JSON and HTML still open in Edit.

Review synchronization uses `clean`, `pending`, `saving`, `conflicted`, and
`approving` statuses. Operations sent to the backend are frozen; later edits form
a separate batch. User editing is locked during mode preparation/approval.
Approval validates the confirmed session, draft ID, revision and local epoch.

Discussion polling reconciles nodes by thread/message/attachment identity.
Unchanged cards and messages keep their native nodes; composers are retained even
when their own thread receives a reply. Scoped views reuse cached cards, and only
actual deletion prunes drafts/attachments. Existing API payloads, SQLite layouts,
CLI contracts and review approval/recovery checks remain compatible.
Review-only cards and pending attachments survive switching to Edit and back.
Cached presentation data cannot retire IDs; a newer authoritative index for the
same visibility universe establishes deletion.
