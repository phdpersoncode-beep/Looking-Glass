# Looking Glass

A local editor for reviewing files with coding agents. Select a passage, start
a persistent discussion, and let an agent read or reply from its own terminal.
Project files on disk stay authoritative. Saving writes a file; a Git checkpoint
is a separate, explicit action.

## Install and run

Requires [uv](https://docs.astral.sh/uv/), Git, and a modern browser. uv installs
Python 3.10+ for you when none is available. WebGL accelerates STL viewing;
a software preview is available when it is unavailable.
The local frontend build is included, so Node is needed only to change the frontend.

```bash
uv sync --no-dev
uv run looking-glass serve ./demo_dir
```

`uv sync` creates `.venv/` and installs the locked dependencies from `uv.lock`.
`uv run` syncs the environment before each command. To use the `looking-glass`
command without the `uv run` prefix, run `source .venv/bin/activate` first.

To install the CLI (command-line interface) as a user-level tool available from any directory:

```bash
uv tool install --editable /absolute/path/to/Looking-Glass
looking-glass --help
looking-glass serve /absolute/path/to/project
```

Editable installation follows changes in this checkout. Ensure `~/.local/bin` is
on your `PATH`; `uv tool update-shell` can configure your shell if needed.

Open http://127.0.0.1:8765. To work on another local directory:

```bash
uv run looking-glass serve /absolute/path/to/project --port 8765
```

The server binds to loopback and serves one directory at a time. **Open directory**
browses the filesystem and switches the running server to another workspace.
The terminal prints the new root, and the API token changes with it.
**Open file** opens any readable file by path, e.g. `~/notes.md` or
`/home/you/.claude/projects/<project>/<session>.jsonl`. Files outside the
workspace are keyed by their resolved absolute path. Their discussions are stored
in the current workspace. The file sidebar lists files recursively
as a collapsible tree and supports filtering. Open **Marker Tree** above it to
browse saved TODO, NOTE, and P0–P3 comments in Markdown, source code, and
Jupyter notebook cells. Filter by text or path, jump to a source marker, or copy a
notebook path. Drag the divider between the expanded trees to resize them.
Click a file or folder in the breadcrumb path above the reading
pane to choose its neighbors. Use **Collapse all folders** or **Alt+Q** to fold
the tree. Right-click files/folders to rename, delete, or copy paths; drag them
onto another folder to move them. Python outlines support individual and
collapse/expand-all controls. Type **@** in a discussion to find and reference a
file with fuzzy completion respecting `.looking.ignore`. See
[explorer and file references](docs/EXPLORER.md) for controls and data preservation. Drag the sidebar divider to resize the explorer; its width persists across
refreshes. The focused divider also supports arrow keys, Home/End, and double-click
to reset. Folder expansion persists across refreshes. Common dependency, Git and application metadata folders
are excluded. Symlinks are not opened. No project code is executed.

## Edit and review modes

The toolbar's **Edit / Review** toggle changes how text edits are saved.
Edit mode saves ordinary files. Review mode autosaves a separate, persistent
proposal: human additions appear green, agent additions blue, and removed original
text red with a strike-through. Hover change marks for authorship and time, or
open **Review history** for chronological edits.

Switch to Edit to see the original; switch back to resume the saved proposal.
Markdown tables, syntax highlighting, comments and navigation work in both modes.
**Approve reviewed version**, in the reading pane’s lower-right corner, asks
for confirmation before replacing the active file and returning to Edit.
Approval refuses to overwrite an original changed on disk; concurrent draft edits
preserve unsent work for explicit comparison and merge. JSON and HTML files
always use Edit mode and hide the review toggle.

Agents use `looking-glass agent review` instead of writing the source file.
See [the review contract](docs/REVIEW_MODE.md) and
[agent commands](docs/AGENT_API.md#non-destructive-review-drafts).

To keep an agent available during a review, copy the bundled
`looking-glass-watcher` directory into your agent client's skills directory
and invoke `/looking-glass-watcher` while the local server is running. Its
default human author label is `User`. Pass `--human` if you use a different
label. [Watcher skill](looking_glass/skills/looking-glass-watcher/SKILL.md)

## Ignore generated files

Create `.looking.ignore` in the directory opened as your workspace to hide build
outputs, logs, datasets, or other clutter from the file explorer:

```gitignore
# Directory names match at any depth; / anchors a pattern to the workspace root.
outputs/
/build/
*.log
**/checkpoints/

# Keep one file from an otherwise filtered directory.
reports/*
!reports/summary.md
```

Rules use Git ignore syntax: `*`, `?`, character ranges, `**`, `#` comments,
escaped characters, and `!` exceptions; later matching rules take precedence.
As with Git, an exception cannot restore a file inside an excluded parent
directory; exclude its contents instead, as in the `reports/*` example.
Only the workspace-root `.looking.ignore` is read. `.gitignore` remains independent.

Ignored folders are skipped before scanning their contents, and ignored files
do not count toward the 10,000-file explorer limit. Click **Refresh files** in the
left sidebar after adding, editing, or removing rules; no server restart is needed.
The root `.looking.ignore` stays visible so you can edit it in Looking Glass.
It must be a regular UTF-8 file, not a symlink.
If discovery exceeds 10,000 files, a warning in the explorer suggests adding
generated or unused paths to `.looking.ignore`. Refresh after updating the rules
to remove the warning when the visible workspace fits within the limit.

Use **New file** or **New folder** in the explorer header or right-click menu.
Header actions create inside the last selected folder (or a selected file's parent);
right-click empty tree space to create at the workspace root. New files open for
editing, and new folders appear immediately, including empty ones. Existing files
and paths with retained review history are protected from replacement.

These rules only filter discovery. Already-open tabs, explicit **Open file** paths,
and saved discussions remain accessible. Built-in exclusions such as `.git/`,
`.looking-glass/`, `node_modules/`, and `.venv/` still apply and cannot be unignored.

## Review a file

1. Open Markdown, text or code from the left sidebar.
2. Edit directly. Markdown has inline live formatting, raw source and reading preview.
3. Select a passage and click the floating **＋ Add comment** button beside it
   (or the toolbar button, or Ctrl+Enter in the editor). Markdown stays stable
   while you drag across formatted passages.
4. Write in the compact composer next to your selection. Click **Start thread**
   or press Ctrl+Enter to post; Escape cancels. A dirty file is saved before its
   new thread is anchored.
5. Click a highlight or **View thread** beside a selected highlight to open its
   discussion in the sidebar. Reply, resolve/reopen, or use ↑/↓ to move between
   passages. Choose **Reply** on a thread to open its composer.
6. Save with Ctrl+S. The dot on a tab marks an unsaved draft.

Selections in live Markdown and reading preview highlight the text without
painting the side margins. Discussion messages render Markdown with compact
prose, tables, highlighted code, and diagrams; their stored text stays Markdown.
Clicking a highlight focuses the sidebar on that passage's discussions without
scrolling the document. A small “This passage” header shows the thread count;
**All discussions**, with its small Esc hint, or Escape from the thread card
restores the list's previous scroll position.
Cards keep their original order, and the focused view stays open while you read,
collapse threads, or write replies. Click the quoted passage, thread number, or
navigation arrows when you want to move the document to a discussion. Clicking a
collapsed comment icon also navigates to its passage and opens sidebar spotlight.
An amber dot marks a thread with unviewed activity, including new threads, reply
or attachment changes, and resolve or reopen actions. Opening the thread clears
the dot for the version you opened. The browser remembers this for each workspace.
Writing or editing your own comment keeps an already-read thread read. Unviewed
changes from another writer still show the dot.
The icons below **Search threads** toggle **Across files**, **Show resolved threads**,
**Only unattached**, and **Unread only**. The amber count also toggles the unread
filter in the current file scope. The count disappears when the last thread is
read. Use the **Unread only** icon in **All discussions** to clear the filter.
Clicking a thread card or its collapsed preview opens spotlight and the reply box.
Text selection, links, and embedded controls keep their normal behavior, and only
one reply box is mounted at a time. Search stays in the same position
above the spotlight header, with a total thread count for the selected file scope.
While spotlight is open and the sidebar or a thread has focus, **←/→** moves through
the scoped, filtered thread list, **↑** focuses search, and **↓** opens and focuses
the current reply. **Ctrl+Enter** (or **Cmd+Enter**) resolves a focused discussion card. In the
reply field, the same shortcut posts the reply. Text fields keep their native
arrow keys. Escape from the reply or search
field returns keyboard focus to the current thread, keeping spotlight, the search
query, and unsent replies/attachments intact. Arrow shortcuts work immediately;
press Escape again from the card to return to the list. Navigation preserves reply drafts.
These shortcuts are shown below the spotlight heading. Thread numbers, quotes,
comment icons, and general card clicks all enter spotlight and retain sidebar
keyboard focus. Repeated arrows choose the latest requested thread without flashing
the full list or queuing unfinished document reveals; the current spotlight stays
visible until its destination is ready.
Unanchored or unavailable threads focus in the sidebar without opening another
document or changing reading position. **Original context** opens the saved passage
only when clicked. Main reading surfaces show a thin, theme-matched scrollbar
with a transparent track. Wheel, touch, keyboard, and go-to-top scrolling remain
available; wide tables keep their compact horizontal scroll controls. Markdown
and text editors show monospace source line numbers alongside prose; source code
keeps the same numbered gutter. Fenced code uses one background and rounded
corners in live Markdown and preview; blockquotes use a quiet rule, upright text,
and a subtle themed background. Bare square brackets such as `[0, 1]` stay literal;
explicit Markdown links and references with definitions keep their link styling.
Standalone `TODO` tokens use monospace and a purple highlight in rendered
Markdown, including discussion replies and card descriptions.
In the editor, purple scrollbar markers jump to attached discussions and amber
markers jump to matches for the selected text. A purple marker with several nearby
discussions opens a list to choose from. Resolved discussions use a fainter marker.

Browse saved TODO and NOTE comments with the **Marker Tree** in the left sidebar.
Previously imported threads retain their replies and original context.

In Python, **Ctrl+click** (or **Cmd+click**) a name to go to its definition.
Functions, classes, methods, scoped variables and imports resolve through
static analysis of the current buffer and saved workspace modules. Ambiguous
names offer a definition chooser. **Alt+←** and **Alt+→** move through file
history and preserve drafts and undo.
Local completion suggestions already work with **Ctrl+Space** and **Enter**;
**Tab** continues to indent. See [coding support and completion options](docs/CODING_SUPPORT.md)
for scope, limits and estimates.

Your author name defaults to **User**. Use the pen icon beside the discussion
collapse/expand controls to change it in a small popover. **Save** remembers the
name for the current project in this browser; Cancel, Escape, or clicking outside
leaves it unchanged. New comments, replies, and human review edits use that name.

Use **×** beside a comment to delete that comment. **Delete thread** removes the
whole discussion and its highlight. Deleting the last comment also removes its thread.
The application asks for confirmation before deletion. Turn on **Across files** above
the discussions to see threads throughout the workspace, including outside files
opened in this workspace. ↑/↓ always traverses discussions across files, even when
the toggle is off, and preserves unsaved drafts. Navigation stays at the top.
The horizontal filters also include **Show resolved** and **Only unattached**.
All three checkboxes stay side by side; labels sit below them in a narrow sidebar.
With **Only unattached** off (the default), attached and unattached threads appear
normally. Turn it on to show only threads needing reattachment in the list, search
results, and navigation. Changing this filter leaves the current spotlight;
**Show resolved** and the file scope still apply. The concise summary
shows total, open, and closed counts for the current file or across-files scope,
including threads hidden by filters or search. Click **Search threads** to open a
picker ordered by passage position within each file. Type to fuzzy-search thread
numbers, passages, comments, and replies. Use ↑/↓ and Enter or click a result to
jump to its passage. The picker floats over the sidebar and follows the current
scope and filters. Press Tab or click outside the picker to dismiss it and keep
the search text. **Clear thread search** empties the field and dismisses the picker.

In comments and replies, `#123` becomes a clickable thread reference. It opens
that thread and its file in spotlight, including resolved or unattached threads
hidden by the current filters. Code spans, code blocks, and existing links stay
unchanged. Missing references show a quiet error. An unattached reference opens
its current file without guessing a passage or opening original context. The
copy icon beside each expanded thread number copies its `#123` reference.

Both sidebars use stacked-panel minus/plus icons to collapse/expand all folders
or threads, and panel icons to hide/show the sidebar itself.
Sidebar tools share a horizontal centerline with the hide/show control in their
row. When the right sidebar is narrow, its label moves below the tools.
Drag the discussions divider to resize it; the width persists. Collapse a thread
with its chevron and reopen it from the preview showing its comment icon, thread
number, and first few words. In the current file, collapsed previews follow
their passages as you scroll. Threads on the same passage share a stack with
two previews and a **+N more** control for the rest. The header also has
collapse-all and expand-all controls. **Zen mode** (top-bar button or **Alt+Z**; the existing
**Ctrl+Alt+Z** and **Cmd+Alt+Z** shortcuts also work) hides the file explorer and tabs
and expands the focused thread by default. Use **Expand all threads** to open
all visible threads while staying in zen. The shortcut also works inside HTML
reports. Leaving zen restores the normal collapse settings. **Ctrl+Z remains undo.**
Resolving a discussion keeps you at the same passage. With focus in the sidebar
in zen mode or spotlight, use **←/→** to move from that passage through the
filtered thread list. Deleting a thread or comment in zen mode advances to the
next open thread.

The small copy icon beside the document path copies that file's displayed path in
one click. The **Go to top** arrow in the toolbar, just before the text-size controls,
scrolls the current document to its beginning, including HTML reports, without
changing its contents or selection.
It keeps the same position through reading/editing mode changes and reserves no
space below the document. Review approval stays at the bottom right and still asks
for confirmation.

Use **Attach files** on a thread to upload images, STL, JSON, or other files
(up to 64 MiB each). Images can be previewed; all attachments can be downloaded,
renamed, or removed. They live with discussion data in `.looking-glass/attachments/`,
not beside the reviewed document. Deleting a thread removes its attachments.

The JSON toolbar's **Format JSON** button indents a compact JSON document without
rounding large numbers or removing duplicate keys. Formatting is undoable and stays
unsaved until you save. Invalid JSON stays unchanged and produces an error.

Ctrl+P opens fuzzy file search throughout the application and overrides browser printing.
Recent file visits appear first. Type parts of a filename or path, use ↑/↓ to
select, and press Enter to open.
Escape closes the picker. The picker includes workspace files and open outside files.
The arrows to the left of the file path move backward and forward through recent
file visits. The dropdown beside them jumps to a visit or clears the history.
History is kept per workspace in this browser, up to 100 visits. Opening a new
file after going back replaces the forward branch. Clearing history keeps open
tabs and unsaved drafts intact; temporary original-context and Git-history tabs
are not recorded as file visits.

Python files have a compact **Outline** strip on the right of the reading pane.
Expand it to browse classes, functions, methods, and module-level assigned
variables. Click a name to jump to its definition. The outline highlights the
class, function, method, or module variable at the cursor. When a class or
function definition scrolls above the editor, its signature stays pinned in a
single row at the top. Click the row to return to the definition. The outline follows unsaved edits and the active Edit/Review
content. Its expanded/collapsed preference is remembered.
Live Markdown has a matching **Contents** strip. It highlights the heading for
the section at the cursor. Click a heading to jump to it while keeping the list
open. Drag the left edge to set the width or focus the separator and use the
arrow keys. The browser remembers the width and open state.

Use **A− / A+** in the document toolbar to adjust document text size.
The setting persists. Toolbar, sidebar, and search controls keep their size.
Live Markdown task lists display clickable checkboxes. The active line exposes
ordinary Markdown syntax. Checkbox clicks update the Markdown draft; save to write it.
Bullet and numbered lists are indented from prose. Nested and mixed lists keep
clear levels in live Markdown, reading previews, discussions, and original
context; wrapped lines and continuation paragraphs align beneath the item text.
Use two spaces per nested bullet level and align nested numbering beneath the
parent item's text, for example:

```markdown
- Parent
  - Child
    - Grandchild

1. Parent
   1. Child
      1. Grandchild
```

Source bytes, starting numbers, task checkboxes, editing, undo, and passage
annotations are preserved. Raw source mode shows the original indentation.

Rendered Markdown uses lavender for inline code and the Marker Tree colors for
monospace P0, P1, P2, P3, and TODO markers.
Markdown tables use horizontal rules above and below the header and at the
bottom of the table. Click a live table to edit its source. Fenced Python,
Bash, JSON, HTML, YAML (`yaml` or `yml`), and TOML blocks have basic syntax
highlighting in live/source mode and reading preview. Inactive fence markers and
language labels are hidden in live mode.

Markdown thematic breaks (`---`, `***`, and `___`) render as horizontal lines
in live Markdown, reading previews, and discussions. Live mode reveals their
source when the caret moves to the rule; raw source remains editable. Standard
Setext headings, fenced code, and table separators retain their Markdown meaning.

LaTeX math renders in live Markdown, reading previews, original context, comments,
and replies, including formulas inside table cells. Use `$x_i^2$` or `\(x_i^2\)`
inline; use `$$ … $$` or `\[ … \]` for display equations, on one or multiple lines.
Fenced `math`, `latex`, and `tex` blocks also render as display equations. KaTeX
supports fractions, roots, Greek letters, scripts, sums, integrals, limits,
matrices, `cases`, `aligned`, text, operators, accents, and local macro definitions.
Its JavaScript, stylesheet, fonts, and license ship with the app for offline use.

Display equations are centered, use a smaller font and compact vertical spacing,
and can use the full document width like tables. Equations scroll horizontally
only when they exceed that available width; short equations keep their natural
width. In live mode, hover over or focus a display formula to reveal **Edit source**. For inline formulas,
double-click or focus the formula and press Enter. **Done editing math** returns
to rendering; raw source mode always exposes the complete Markdown. Editing keeps
ordinary undo/save and Review mode behavior. Selecting any portion of a rendered
formula annotates its complete LaTeX source, including delimiters; source mode
allows narrower selections. Passage and review colors preserve the equation's
layout. Invalid or unsupported formulas show their source with an error tooltip.
Mouse drags within fractions and other positioned math also select an equation
when the browser cannot place a text caret; ordinary clicks still open its
anchored discussion, and horizontal scrolling keeps working.
Code spans/ordinary code fences and escaped dollars stay literal; currency such
as `$5 and $10` stays text. For literal pipes in Markdown table formulas, use
`\vert`, `\Vert`, or an escaped `\|` so the table parser keeps the cell intact.
KaTeX renders its supported math subset rather than full LaTeX documents; commands
that load external resources, add HTML, or create links are disabled. Macros are
local to each formula.

Ctrl+A selects the active editor document. Ctrl+F toggles a compact search box at
the upper right of the reading pane. Ctrl+H toggles its additional replace row;
Ctrl+F in replace mode returns to search only. The query and options stay intact
when toggling rows. Icons provide case, whole-word and regular-expression options,
previous/next matches and selection of all matches; hover for a short description.
Enter/Shift+Enter find the next/previous match; Enter in Replace replaces the next
match. Escape or the close icon dismisses search and returns focus to the document.
Read-only contexts offer search without replacement. The panel overlays the document
without reducing its height. Ctrl+Z and Ctrl+Shift+Z undo/redo. On macOS, use
Command in place of Ctrl. Browser/input shortcuts retain their normal meaning
when focus is outside the document pane. Python, Bash, YAML (`.yaml`/`.yml`), and TOML
(`.toml`) files have basic syntax highlighting.
Text and Markdown use locally bundled Newsreader with Times/serif fallback; code/JSON use
your system monospace font. The top-right button switches light/dark themes.

Tabs have pin and close buttons. Right-click a tab to close the other unpinned
tabs. Unsaved tabs ask before discarding edits. Pinned tabs are protected by
“Close other tabs”, but can still be closed individually.

## Plan tasks and milestones

Open **Tasks** beside **Commit history** for a pinnable Kanban tab with draggable
cards, fuzzy search, milestone filtering, and bulk selection. Cards have stable
`#C01` identities and conversations with comments and change updates. The right
sidebar shows the active task hierarchy. Use its archive icon to show or hide
archived tasks.
Drag a milestone to reorder its branch and update its number. Use the Done
column's archive icon to archive the completed tasks currently shown.
Click a row in the sidebar or a card checklist to select it, press Enter or use its pen to open details, double-click
to rename it, and use its triangle to fold the branch. People and agents share
the same persisted board through `looking-glass tasks`. [Task board guide](docs/TASKS.md)

## Work alongside a coding agent

Keep the server running. Install the CLI with the user-level command above.
You can also use `uv run looking-glass ...` from this repository.
The CLI uses a small local HTTP API, documented in
[docs/AGENT_API.md](docs/AGENT_API.md).

You can use the following concise instructions for your coding agent as user level settings:
```
Use the looking-glass CLI if it is installed to collaborate with me. It is for reviewing project discussions. The local server must be running. Discover projects with `looking-glass projects list` and inspect files with `looking-glass projects show PATH`. From inside a project:
- Find open threads: `looking-glass agent list --status open`.
- Search comments: `looking-glass agent search "TEXT" --status open`.
- Read messages and passage context: `looking-glass agent read ID --context-lines 10`.
- Reply: write the Markdown reply to a UTF-8 file, then use `looking-glass agent reply ID --author "Agent" --body-file reply.md`.
- Resolve completed work: `looking-glass agent resolve ID`.

Read context before replying. Ask for guidance on detached anchors.

Use `looking-glass agent --root PATH ...` from another directory.

Follow `next_offset` with `--offset` for additional pages.

Append `--help` when you need help with a command. Run `looking-glass agent instructions` for the full guide.
```

Click **Agent instructions** beneath the file explorer, then **Copy instructions**.
Paste the instructions into your coding agent. Commands use the installed executable
and include the current workspace and server address.

```bash
looking-glass projects list
looking-glass projects show /absolute/path/to/project
looking-glass agent --root ./demo_dir list --status open
looking-glass agent --root ./demo_dir search 'example' --status open
looking-glass agent --root ./demo_dir list --path welcome.md --author Altay
looking-glass agent --root ./demo_dir read 1 --context-lines 10
looking-glass agent --root ./demo_dir create welcome.md \
  --quote 'Select this passage' --author Codex \
  --body 'Can we add a concrete example here?'
looking-glass agent --root ./demo_dir reply 1 --author Codex \
  --body 'I suggest explaining the disk-file workflow first.'
looking-glass agent --root ./demo_dir resolve 1
looking-glass agent --root ./demo_dir reopen 1
looking-glass agent --root ./demo_dir delete 1 --message 2
looking-glass agent --root ./demo_dir delete 1
looking-glass agent --root ./demo_dir instructions
looking-glass agent search --help
```

Omit `--root` when your current directory is inside the project. The CLI finds the
nearest ancestor with Looking Glass metadata or a registered root. Otherwise,
pass `--root` as the workspace the server has open now. For an outside file,
pass its absolute path, e.g. `create /home/you/notes.md --quote ...`.
The CLI uses the registered server address. Override it with `--url http://127.0.0.1:8766`
before the operation. The CLI verifies the server's project root before accessing threads.
`create` requires a unique exact quote. For repeated text, provide a one-based
`--occurrence`. Commands return JSON; `instructions` prints copyable text.
Thread IDs come from `list`, `search`, or `create`.
Comments never automatically apply edits.

For Markdown bodies, use `--body-file reply.md`, or pipe text into `--body-stdin`
(`--body-file -` also reads stdin). `create` and `reply` accept exactly one of these
or `--body`. Shell double quotes still execute backticks and `$(...)` before the
CLI runs; body files and quoted here-documents avoid that substitution. See the
[body input examples](docs/AGENT_API.md) for safe multiline replies.

`list` and `search` return paginated summaries with `threads`, `total`, `limit`,
`offset`, and `next_offset`. Use `--limit` and `--offset` to page through results.
Use `--full` for all messages. Filters include `--status all|open|resolved`,
`--path`, `--author`, and `--anchor-status attached|needs_reattachment`.
Search matches literal, case-insensitive text in quotes and all comment bodies.
`read` returns all messages and current passage context. Rendered HTML returns
the visible quote and its surrounding anchor text. Detached anchors have no source context.

`serve` registers projects under `~/.config/looking-glass/projects.sqlite3`.
Browser directory switches also register the new root. `projects list` reports
known roots, addresses, and reachability, including stopped projects.
`projects show` lists current disk file paths and thread counts for a running project.
`XDG_CONFIG_HOME` changes the configuration base; `LOOKING_GLASS_CONFIG_DIR`
overrides the Looking Glass configuration directory. The registry stores no tokens.
Append `--help` to any command for options and an example.

## Sync project state through Git

Enable Git version control for Looking Glass discussions, review drafts/history,
original review context, managed images, PDF bookmarks, and Kanban tasks in one
step—either from **Changes & checkpoints** in the browser or from the terminal:

```bash
# Machine 1 (once per repository):
looking-glass git enable          # or --init to run git init first
git add .
git commit -m 'Initial project'   # pre-commit exports & stages .looking-glass/state.sql
git push

# Machine 2:
git clone <repo-url>
looking-glass serve <repo>        # automatically bootstraps state from .looking-glass/state.sql
looking-glass git enable          # once on this clone (or click Enable hooks in Changes & checkpoints)
# Subsequent `git pull` / `git checkout` auto-restore and live-reload the running server!
```

Looking Glass tracks only `.looking-glass/.gitignore` and `.looking-glass/state.sql`
(keeping the project root and File Tree clean). A self-contained `.looking-glass/.gitignore`
guarantees that API tokens, live SQLite files, backups, caches, trash, and upload bytes
remain ignored; if an existing repository `.gitignore` blocks `.looking-glass/`, enabling
updates that rule cleanly and verifies every private file remains ignored.

Three-way sync tracking prevents silent overwrites: if both local Looking Glass state and
`.looking-glass/state.sql` changed independently, hooks leave your local database intact
and let you choose **Keep local state** or **Use Git snapshot** (with an automatic local
SQLite backup) in **Changes & checkpoints** or via `looking-glass git sync --prefer-local`
/ `--prefer-snapshot`. Run `looking-glass git disable` (or click **Disable**) anytime to
remove the managed hooks and restore a private-only `.looking-glass/.gitignore`.

Low-level offline commands (`looking-glass database dump`, `restore`, `check`) remain
available for custom snapshot paths, piping, and backup recovery. Dumps include private
discussion text and document history, so use a repository with appropriate access.
Attachment upload bytes remain local under `.looking-glass/attachments/`. See
[database sync](docs/DATABASE_SYNC.md) for hooks, live reload, recovery, and limitations.

## External edits and anchors

Open tabs are checked about every two seconds while the browser tab is visible.
Clean documents reload. Dirty documents retain their draft and show a conflict
banner. Compare the disk file with your editable draft, accept a merged draft,
then save. Saves check a content hash and reject stale writes. You may instead
copy the draft, or explicitly discard it and reload. Deleted files show a warning.
The file list refreshes every twelve seconds, with a manual refresh button.

Highlights map through ordinary edits and insertions. Removed or ambiguous
passages show **needs reattachment**. Select the correct new passage and click
**Attach to selection**. SQLite stores discussion history under
`<project>/.looking-glass/`; keep that directory to retain comments across restarts.
Do not share its API token or commit live database files. Initializing Git from Looking
Glass automatically creates `.looking-glass/.gitignore` so private runtime files stay ignored.

## Git checkpoints

Code, Markdown, and text editors show changes against the last Git commit in their
left gutter. Green bars mark added lines. Blue bars mark changed lines.
Red horizontal triangles mark removed lines. Markers include unsaved drafts and remain
after saving. They reset after a checkpoint. Files outside Git and ignored untracked files have no markers. Tracked files
continue showing changes even when they match an ignore pattern.

Choose **Changes & checkpoints**, select saved files, inspect their changes,
and give the checkpoint a name. Looking Glass reuses the enclosing repository.
When there is none, it offers an explicit **Initialize Git in this directory**
flow that immediately protects `.looking-glass/`, lets you configure repository-local
Git author identity right in the dialog if needed, and optionally enables Looking Glass
Git sync in the same step. When Git sync is enabled, checkpoints also offer an
**Include Looking Glass state (`.looking-glass/state.sql`)** checkbox (including
state-only checkpoints when only discussions or tasks changed).

Only selected paths are committed. Unrelated staged, unstaged and untracked work
is preserved. Selected files with existing staged changes are rejected; handle
them in your terminal first. Checkpoints do not push. Saving never commits.

## Viewers

- **PDF:** read pages with selectable text and purple passage discussions using
  **Add comment** or Ctrl+Enter. Replies, attachments, resolve/reopen, thread
  search, references, navigation, and immutable original text context use the
  same discussion sidebar as Markdown. Select text on one page per comment.
  Use the toolbar **+ / −** buttons to zoom; pages scale to fit narrow panes.
  The top **Contents** bar imports embedded bookmarks once. **Edit bookmarks**
  lets you rename, add, remove, change page targets, move groups up/down, and
  indent/outdent them. Save explicitly; Cancel discards changes. Removing a
  parent promotes its children. All changes live in the workspace SQLite
  database: the PDF bytes are never rewritten. **Reload contents** refreshes
  changes from another client; stale saves are rejected. If the file changes,
  check and save bookmark pages again and explicitly reattach old passages.
  PDFs are read only, limited to 64 MiB, and rendered with bundled offline
  PDF.js assets. Password-protected files and OCR are not supported.

- **PNG, JPEG, SVG:** view images with zoom buttons, wheel zoom, actual size, fit,
  and drag to pan. SVG runs as an image, so embedded scripts do not execute.
- **JSON:** collapse all objects/arrays, then unfold individual entries using their
  fold markers. **Expand all** restores the complete tree. The same controls appear
  in the formatted JSONL pane.
- **JSONL:** all raw lines on the left, selected JSON value formatted on the right.
  Malformed and empty lines are marked individually; other rows still work.
  Ctrl+F searches all raw rows, including malformed rows. Enter and Shift+Enter
  move between matching rows. Escape closes search. **Download** saves the JSONL
  file with its original filename.
- **STL:** ASCII (text) and binary STL; drag to orbit, right-drag to pan, scroll
  to zoom, and use **Fit to view**. Uses WebGL when available, with an SVG
  software fallback. Software previews of large models reduce detail to 12,000
  sampled triangles and are labeled accordingly. Invalid files show an error
  inside the viewer.
- **HTML:** rendered interactive report or raw editable source. Open report tabs
  retain their controls, JavaScript state, and scroll position through tab switches,
  source inspection, and original-context visits. Closing the tab, reloading the
  page, or changing report source resets its runtime state. The iframe has
  an opaque sandbox origin, no application API token and no access to parent
  state. Inline scripts and HTTPS report resources are allowed. Use self-contained
  reports; workspace-relative linked assets are not currently served to previews.
   Select visible report text and use **Add comment** or Ctrl+Enter to annotate
   rendered HTML. Highlights and passage navigation stay in the report.
   Ctrl/Cmd+P opens the application file picker even when the report has focus.
   **Download** saves the current HTML draft for opening directly in a browser,
   or the original bytes on disk when the report exceeds the viewer's size limit,
   without saving pending edits to the workspace. Self-contained reports retain
   their scripts and styling in the downloaded file. Oversized reports stream
   through the browser's native download manager without loading the whole file
   into the page's memory.
   Selections from authored HTML anchor to exact raw-source ranges, including
   inline tags, entities, and table cells. The same threads highlight in rendered
   and source views and retain their original reviewed content after edits.
   Missing or ambiguous source passages request reattachment; select replacement
   text in either view and choose **Attach to selection**.
   Script-generated text with no provable source range is labelled **Rendered-only**;
   these threads use visible quotes and context, as do older rendered threads.
   Comments persist in SQLite. Temporary preview markers never enter saved files
   or downloads.

## Development and checks

Use Node 20+ to rebuild all assets locally; no CDN (content delivery network)
is used for application dependencies.

```bash
npm ci
npm run build
uv sync   # includes the dev dependency group
npm test
uv run pytest -m 'not browser' -q  # fast backend and CLI contracts
uv run playwright install chromium firefox
LOOKING_GLASS_BROWSER=installed uv run pytest -m browser -q
```

For native Wayland selection checks, run Firefox with visible windows inside
your Linux Wayland desktop session (Firefox must be installed by Playwright):

```bash
MOZ_ENABLE_WAYLAND=1 LOOKING_GLASS_HEADED=1 LOOKING_GLASS_BROWSER=installed \
  uv run pytest tests/test_requested_features.py -k "linux_text_selection and firefox" -q
```

The selection regression covers Chromium and Firefox, forward/backward and
multiline drags, existing annotations, and recovery after missed release events.

For an already-installed Chromium, set `LOOKING_GLASS_BROWSER` to its executable
path. The browser test copies `demo_dir` into a disposable directory and verifies
editing/saving, UI and terminal discussions, a server restart, external changes,
JSONL/STL/HTML viewers, HTML isolation, and selected Git checkpoints.

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the repository plan,
[docs/LIMITATIONS.md](docs/LIMITATIONS.md) for deferred work, and
[docs/VERIFICATION.md](docs/VERIFICATION.md) for results.
See [docs/PERFORMANCE.md](docs/PERFORMANCE.md) for measurements, the Rust-port
decision, and regression requirements. GitHub Actions runs fast checks and a separate
Chromium/Firefox browser job on pushes and pull requests.

If this project was delivered as an archive, extract it into your checked-out
Looking-Glass repository and review the diff before committing. The archive
contains no Git history, environments, API tokens, or annotation databases.


### Review history and screenshots

Open **Commit history** at the top of the file sidebar. It opens a normal tab with
newest-first branch/merge lanes, a branch filter dropdown, colored identities,
branch labels, and older-commit pagination. Hover a row for its full message;
click for the full message and author/committer details. Remote branches reflect
what your local Git repository has already fetched.

Each thread and comment has a commit/context button. It opens the saved reviewed
source read-only, even after the file or passage disappears. New comments record
HEAD and keep the exact source snapshot; uncommitted work remains recoverable.
Existing discussions are labelled **Recovered context** when their original
commit was never recorded.

Use the dim paperclip beside a comment/reply box, or focus that box and paste a
clipboard screenshot with **Ctrl+V**. Small pending chips can be renamed or
removed before sending. Files belong to the posted comment; image-only comments
are supported. Click an image filename to preview it, or use **⋯** for download,
rename, and removal. Text and files stay in the composer if sending fails.
Reply progress clears after a successful send; text typed while sending stays
as the next unsent draft.

PNG/JPEG clipboard paste, Markdown image embeds, drawing annotations, and image-linked threads are described in [Images](docs/IMAGES.md).
