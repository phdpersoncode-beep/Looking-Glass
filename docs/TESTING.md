# Regression suite

The suite protects the whole application. New features add checks alongside the
existing ones; browser sharding changes where tests run, never which cases run.

| Behavior | Main coverage |
| --- | --- |
| Marker Tree syntax and discovery, cached results on restart, incremental refresh, preservation of legacy TODO/NOTE discussions, Python Ctrl/Cmd+click, imports/scopes/Unicode/CRLF, draft/history/undo preservation, stale-result rejection, ambiguity picker, worker deadlines/busy handling and static-only inference | `test_marker_tree.py`, `test_marker_tree_browser.py`, `test_source_markers.py`, `test_python_navigation.py`, `python-navigation.test.mjs`, `test_coding_support_browser.py` |
| Image paste, PNG/JPEG validation, disk updates, rename aliases/escaped filenames, original recovery, drawing/eraser, persistent image threads, large/narrow themed layouts and edge markers, symbol controls, keyboard comment/reply submission, duplicate-send/error handling, exact-embed deletion/cancel/undo in Edit/Review, stale saves, stable arrow navigation, centered per-embed resize/undo/Review/table/CRLF persistence, draggable markers with cancellation/conflicts and automatic drop exit, per-comment/whole-thread deletion with cancel/retry/draft retention/last-marker cleanup, portable synthetic Firefox paste, and themed application dialogs | `test_images.py`, `markdown-images.test.mjs`, `test_images_browser.py`, `test_dialogs_browser.py` |
| Edit/save, undo/redo, find/replace, tabs, external changes and conflict recovery | `test_browser.py`, `test_workspace.py`, `test_app_integration_browser.py` |
| Non-destructive review, human/agent provenance, removed text, autosave, approval and concurrent edits | `test_reviews.py`, `review-model.test.mjs`, `test_review_mode_browser.py` |
| Passage anchors, reattachment, immutable context and restart persistence | `test_anchors.py`, `test_origins.py`, `test_context_return_browser.py`, `test_cli.py` |
| Comments, replies, editing/deletion, attachments, resolution/reopening and quiet polling | `test_discussion_workflow.py`, `test_requested_features.py`, `test_app_integration.py` |
| Reply forms mount on demand, preserve focus and separate drafts during detached sends, clear progress after success, and retain failed replies and attachments for retry | `test_reply_sending_browser.py` |
| Fuzzy thread search, ranking, thread numbers, file/resolved scopes and draft passages | `thread-search.test.mjs`, `test_thread_search_browser.py` |
| Live/source/preview Markdown, numbered lists/tasks, wide tables, syntax highlighting and local Mermaid | `test_markdown_discussions.py`, `test_requested_features.py`, `test_navigation_browser.py`, `test_context_return_browser.py` |
| LaTeX delimiters/fences, core notation, local fonts/MathML, math in tables/discussions/context, real mouse drags and exact repeated/Unicode/CRLF source annotations, centered equations with compact vertical spacing, source editing/undo, Review provenance, errors and untrusted commands | `markdown-math.test.mjs`, `test_markdown_math_browser.py`, `tests/fixtures/markdown-math.md` |
| HTML source mapping, runtime anchors, report interactions and iframe isolation | `html-source.test.mjs`, `test_html_annotations.py`, `test_html_annotations_browser.py`, `test_browser.py` |
| Stable Edit/review controls, confirmation/cancellation and revision races, JSON/HTML exclusion, quiet autosave, dense-highlight DOM stability, selectable thread cards and passage navigation | `test_interaction_polish_browser.py` |
| Spotlight, unchanged reading positions, sidebar geometry, zen mode and navigation | `test_discussion_reading_browser.py`, `test_spotlight_navigation_browser.py`, `test_navigation_browser.py` |
| Escape from spotlight reply/search returns to the current card and all arrow shortcuts; a second Escape returns to the list | `test_spotlight_controls_browser.py`, `test_spotlight_navigation_browser.py` |
| Repeated spotlight arrows, unavailable anchors, explicit original context, stable reading surfaces, thin themed reading scrollbars and native scrolling | `test_spotlight_regressions_browser.py` |
| Native oversized downloads without browser buffering, expiring file-scoped download URLs, document top/copy controls, stable spotlight search, scoped keyboard navigation, contextual Ctrl/Cmd+Enter, and resolution that preserves reading position in Markdown and HTML | `test_file_downloads.py`, `test_reading_controls_browser.py`, `test_spotlight_controls_browser.py`, `test_navigation_browser.py`, `app-state.test.mjs` |
| Monospace line numbers through editing and narrow layouts, uniform rounded fenced code, quiet multiline blockquotes in both themes | `test_reading_pane_polish_browser.py` |
| Recent-file Back/Forward shortcuts from editor and rendered HTML, history dropdown/clear, rapid and failed navigation, saved visits, preserved drafts/scroll, Python outline parsing/jumps/live edits/review, wheel scrolling, and layouts | `file-history.test.mjs`, `python-outline.test.mjs`, `test_file_navigation_outline_browser.py` |
| Git explorer colors/ignore rules/status-only refresh, recent-first fuzzy picker, resizable outline persistence/keyboard limits, whole-document occurrence markers/jumps/clearing and bounded dense matches | `test_explorer_status.py`, `test_navigation_additions_browser.py`, `match-overview.test.mjs` |
| Discussion scrollbar markers alongside search matches, grouped thread navigation, resolved and deleted threads, live Markdown contents jumps and persisted resizing, card reference copying, and inline subtask creation with cancellation and retry | `test_navigation_additions_browser.py`, `test_navigation_browser.py`, `test_task_popup_browser.py`, `test_task_hierarchy_browser.py` |
| Board background and detail-close deselection, inline sidebar creation through polling, card comment screenshot paste and pending attachments, TODO rendering with passage anchors, and unread filtering and tracking across local and external replies | `test_task_hierarchy_browser.py`, `test_tasks_browser.py`, `test_discussion_reading_browser.py` |
| Explorer new-file/new-folder creation at root or in selected folders, collision/cancel/dirty-tab preservation, visible file-cap warnings and ignore refresh, Alt+Z from editor/HTML with preserved undo, immediate movable image draft pins with failed-send retry, and explorer rename/delete/copy, recoverable trash, stale/collision/protected-path rejection, preserved review/discussion/image/PDF metadata, empty-folder drag/drop, Alt+Q, Python outline folding, file-mention fuzzy completion/ignore rules, agent references and navigation | `test_file_operations.py`, `test_explorer_creation_browser.py`, `test_workspace_ignore.py`, `test_workspace_ignore_browser.py`, `test_explorer_browser.py`, `file-references.test.mjs`, `file-history.test.mjs` |
| Thread references across files/resolved/HTML/unattached targets, preserved replies, literal interval brackets, horizontal filters, unattached-only lists/search/navigation and status counts | `markdown-links.test.mjs`, `app-state.test.mjs`, `test_thread_reference_polish_browser.py` |
| Per-project author popover, default identity, cancel/dismiss, comment/reply/review attribution, sidebar controls and layouts, immediate popover placement when reopened after resizing | `test_sidebar_controls_browser.py`, `test_navigation_browser.py` |
| Compact search/replace toggles, search options and regex navigation, replacement undo, read-only context, full reading height and stable toolbar position across modes | `test_document_search_browser.py`, `test_reading_controls_browser.py`, `test_interaction_polish_browser.py` |
| PDF text selection, passage discussions/context, version-bound bytes, external replacement/reattachment, cancelled reloads, retained HTML reports, bookmark CRUD/hierarchy/concurrency, restart persistence and original-byte preservation | `test_pdfs.py`, `pdf-bookmarks.test.mjs`, `test_pdf_browser.py` |
| Indented bullet/numbered/mixed/task lists through three levels, wrapped continuations, edits/undo and nested annotations | `markdown-lists.test.mjs`, `test_markdown_lists_browser.py` |
| Horizontal rules, full-width compact display equations, HTML state across tabs/modes/context, and visible agent/checkpoint controls | `test_pr18_hotfixes_browser.py` |
| Git graph/branches, durable commit/branch discussions and selected checkpoints preserving the index | `history.test.mjs`, `test_history.py`, `test_history_browser.py`, `test_git_discussions.py`, `test_revisions.py` |
| JSON/JSONL folding, formatting/search/navigation/download, images, STL and software fallback | `json-format.test.mjs`, `test_requested_features.py`, `test_navigation_browser.py`, `test_browser.py` |
| Local agent CLI, project discovery, token/origin checks and bounded reads/work | `test_cli.py`, `test_reviews.py`, `test_workspace.py`, `test_anchors.py`, `test_discussion_workflow.py` |
| Offline SQL dump/restore/check, deterministic Unicode/CRLF/NUL/BLOB round trips across roots, WAL snapshots, backups, malformed/unsafe SQL rejection, legacy upgrades, CLI server maintenance leases and restored discussions/review/context after browser reload | `test_database.py`, `test_database_browser.py` |
| Automated Git version control setup (`.looking-glass/state.sql` and `.looking-glass/.gitignore`), root `.gitignore` unblocking, non-destructive hook chaining/cleanup (`pre-commit`, `post-merge`, `post-checkout`), fresh-clone auto-bootstrap, divergence/merge-conflict safety, live server/browser reloads without restarts, in-dialog Git identity, and checkpoint state inclusion | `git-dialog.test.mjs`, `test_git_sync.py`, `test_git_sync_browser.py` |
| Pure application transitions, awaited navigation, stale completions, independent mode undo and unchanged node/cursor identity | `app-state.test.mjs`, `navigation.test.mjs`, `passages.test.mjs`, `review-sync.test.mjs`, `discussion-lifetime.test.mjs`, `test_architecture_browser.py` |
| Shared Python/JavaScript Unicode/CRLF review operations | `tests/fixtures/review-operations.json`, `test_review_operations_shared.py`, `review-model.test.mjs` |
| Cross-feature approval, discussion origins/attachments, stale writes, other file drafts and Git staging | `test_app_integration.py`, `test_app_integration_browser.py` |

The comment composer reserves permanent row spacing for focus outlines.
`test_comment_layout_browser.py` checks actual focus-ring clearance for HTML source
and rendered-only anchor notes, Markdown/plain-text selections, wrapped quotes,
attachments, and submission errors in both themes and narrow windows.

Fast feedback (no browser installation needed):

```bash
uv sync --locked
npm ci
npm test
uv run pytest -m 'not browser' -q
```

The complete browser run remains available locally:

```bash
uv run playwright install chromium firefox
LOOKING_GLASS_BROWSER=installed uv run pytest -m browser -q --durations=10
```

Automatic CI runs only fast checks on PR updates and pushes to `main`, avoiding
duplicate push/PR runs for feature branches. Run relevant tests during iteration;
start the full browser collection after the final code push, rather than at each
intermediate push.

To start the final browser run, add the **run-browser-tests** label to the PR,
or use **Actions → Regression tests → Run workflow** and select the branch.
With GitHub CLI, the manual equivalent is:

```bash
gh workflow run tests.yml --ref <branch>
```

Only adding the label triggers browsers; leaving it present does not rerun them
on subsequent pushes. To request another run after changes, remove and re-add
the label. Fast checks and browsers have separate concurrency groups, so a new
fast-check run does not cancel an explicitly requested browser run.

After starting a remote run, confirm that it is queued/running, record its URL
and tested commit, and hand it back to the user without waiting or polling.
Ask the user to return in about 5–10 minutes. On return, inspect that run's jobs
and compare its tested commit to the latest PR head; an older run does not
validate newer edits.

The full browser run uses the same collection in four jobs, with zero-based `--browser-shard=0/4`
through `--browser-shard=3/4`. Each job includes Chromium and Firefox cases. Cases
are sorted by their full pytest IDs and distributed round-robin, so added tests
automatically enter a shard. `uv run python scripts/verify_browser_shards.py 4`
checks that their union is the full collection, with no duplicates. Failure of
one shard does not cancel the other jobs; failures are not automatically retried.

Browser processes and the Playwright driver are reused within each job. Every
test still receives a fresh browser context, viewport, page, disposable workspace,
app/server and isolated project registry. Cookies, local/session storage,
permissions, routes and event listeners belong to the context and are discarded
even when a test fails. The software-rendering end-to-end test retains its
separate launch arguments. Real polling/selection checks and their deadlines are
unchanged. Test servers use a shorter idle polling interval so shutdown doesn't
wait up to half a second per case; application polling is unchanged.

Reading-position checks finish preceding navigation and wait for stable editor
geometry/fonts before recording their baseline. Low-passage checks confirm that
the target text is reachable at the bottom edge after virtual lines settle.
HTML alignment uses instant scrolling to stop an earlier sidebar animation.
The preservation assertions and
deadlines remain unchanged; separate cases also exercise reports that request
smooth scrolling during a highlight click and verify normal wheel navigation.
JSONL comparison checks sample frames starting at the row click and again after
restoration, so neither a transient reset nor a late editor-anchor jump can pass.
Row changes restore inside CodeMirror's layout cycle before it captures the new
scroll anchor; shorter entries clamp naturally and ordinary wheel scrolling stays
available.

Production assets must rebuild without differences after the intended asset
changes are committed. CI also builds wheel/source distributions. See
`VERIFICATION.md` for measured results and environment details; timing is
diagnostic rather than a brittle per-test assertion.

`editor-input.test.mjs` covers multiline native/composition text, mixed clipboard
newlines, Unicode, CRLF serialization, multiple selections, and Review operation
coordinates. The coding-support browser journeys verify LF clipboard input in
CRLF Edit/Review files, definition navigation, saved bytes, and single-step undo.
`keyboard-shortcuts.test.mjs` and the editor/HTML journey protect AltGr character
input while retaining Alt+Z aliases. Image draft-pin cancellation uses global
Escape during a direct Ctrl-drag, without a locator setting focus on its behalf.
Sidebar geometry checks test every button pair and both axes of the heading
bounds, including wrapped rows at the minimum pane width. The spotlight controls
journey forces the discussion heading across its wrap threshold, then checks that
search keeps the same vertical position during keyboard resizing in both engines;
this covers platform font differences without relaxing the geometry assertion.

Task board checks cover saved `#M` numbers separately from permanent `#C` identity.
Fast Python/JavaScript checks exercise sidebar ordering, reserved archived numbers,
migration preserving old labels, archive/restart/snapshot persistence, exact
reference search, stale edits, and stable assignment/history targets.
Chromium/Firefox journeys cover milestone drag and keyboard ordering, number
changes in open editors with drafts, restoring card IDs after demotion, the
larger Tasks SVG, and compact update rows in light/dark themes and a narrow window.

Hierarchy checks (`test_task_hierarchy.py`, `task-outline.test.mjs`, and
`test_task_hierarchy_browser.py`) cover old-board migration, subtree assignment,
cycle/depth/stale-move rejection with rollback, independent sibling/column order,
parent deletion/demotion, CLI subtree reads/moves, and database snapshot round trips.
Both browser engines exercise inline names, preserved draft/caret during agent
polls, explicit conflict review, Tab/Shift+Tab indentation, Alt+arrow ordering,
keyboard/checklist creation, sibling ordering by dragging titles, drag exclusion
for row controls, text-free drop previews, cross-parent drag rejection,
shared Ctrl+click/context actions, clickable references/card popups, and
discussion/task sidebar resize/collapse/restoration in both themes and narrow panes.
Task list journeys also exercise click to select, Enter or pen to open, double-click to rename, mouse
caret placement, and folding an individual branch in both lists. Board-to-detail
checks cover selection transfer and clearing, Markdown source editing, sanitized
descriptions and comments, and document references. The board
journey verifies insertion at the sidebar cursor, sidebar-only milestones,
truncated filter labels with full hover text, status symbols, and filtered Done
archiving with archived rows hidden until the sidebar archive toggle is enabled.
Drag previews are checked in Kanban, the sidebar, and card checklists. Browser
checks sample moving neighbors and verify cancellation, reduced motion, and
saved placement.

`task-dialog.test.mjs` protects complete backdrop-click gestures, all four edges,
text-selection gestures, pointer cancellation, and Escape dismissal. The
Chromium/Firefox `test_task_popup_browser.py` journeys exercise measured popup
geometry in light/dark themes from 390px to 1600px wide, editable headings without
duplicate title fields, draft-preserving dismissal/reopening, Cancel/Save behavior,
reference navigation, native modal focus boundaries and restoration after polls,
multiline Unicode headings, required-name validation, checklist context menus and
completion feedback in the modal layer, and internal scrolling above a stable
visible board. Hierarchy creation waits for
the previous detail to close and scopes its Title locator to the create dialog.
`test_tasks_browser.py` checks animated completion with reduced motion and
sound muted, plus compact columns with zero, one, or several cards.

`test_task_controls_browser.py` exercises compact symbol-bearing metadata below
the editable heading and above Description, header icon Save/archive/restore/delete
behavior, confirmation and surviving-child handling, independent per-card/plan
collapse state, branch controls, preserved drafts and collapse through
agent polling and tab switches, and toolbar/control geometry in both themes down
to 390px. Fast outline tests cover local top-level collapse without mutating data
or order, newly added descendants, and archived ancestor context.
