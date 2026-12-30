# Milestone boundaries

- One open workspace at a time per server. Switching workspaces reloads the page
  and drops tabs from the previous workspace. No multi-user collaboration, built-in model calls, or editing-pass orchestration.
- Rendered HTML annotations cover selectable document text, including script-generated
  text. Canvas, images, nested frames, and shadow DOM have no text anchors.
  Authored text maps to source ranges; script-generated/replaced text and selections
  whose source order differs from DOM order use explicit rendered-only anchors.
  Existing rendered-only threads keep their original anchor mode. Source ranges
  reconcile on disk even with the preview closed. Only rendered-only matching
  requires an open report, and runtime text must reappear after reopening.
  Highlights require the browser's CSS Custom Highlight API.
  Large DOM updates can delay matching. Reports that replace the entire document,
  block injected scripts with their own security policy, or contain malformed script
  markup can prevent the annotation bridge from running.
  HTML reports should be self-contained: no local relative CSS, JavaScript or image
  resources. External HTTPS resources may still be loaded by report scripts.
  Report navigation, nested frames, form submission and application-origin
  requests are restricted. HTML is not a general unrestricted browser.
- Live Markdown supports heading styling, emphasis, inline code, links, quote
  styling, list markers, interactive task checkboxes, editable rendered tables, and
  syntax exposure at the active line. Fenced Python, Bash, JSON, and HTML have basic
  highlighting; unrecognized languages remain plain text. Markdown images and
  other block layouts are best viewed in the reading preview. It is a first inline
  Markdown editor, not feature parity with Obsidian.
- PDFs are read only, up to 64 MiB. Passage comments require selectable text
  on a single page; scanned pages can be read but there is no built-in OCR.
  Password-protected PDFs are unsupported. Embedded scripts, forms, links,
  multimedia, signatures, and editing/export of PDF bytes are not exposed.
  Bookmark targets are page-level; embedded vertical offsets are not imported.
  Outlines import at most 2,000 entries and 32 nesting levels. They belong to
  the workspace database and follow files moved through the explorer; external
  filesystem moves do not remap bookmarks or discussions.
  If PDF bytes change, all existing geometry anchors require explicit
  reattachment and bookmark targets must be checked and saved again. Original
  discussion context retains the selected text and page metadata, not a copy
  of the original PDF or its complete visual layout. PDF reading uses its own
  selectable text surface; CodeMirror find/replace is unavailable there.
- PNG/JPEG/SVG, JSONL and STL are viewers without editing or annotations.
  Image zoom and pan are view-only; SVG scripts are inert in the image viewer. The JSONL left side
  is a raw row list; basic JSON syntax highlighting is on the formatted right.
  STL uses WebGL with an SVG software fallback when WebGL is unavailable.
  Large software previews sample up to 12,000 triangles, which can omit small
  features; use WebGL for full detail. Unsupported/broken STL shows an error
  inside the viewer instead of geometry.
- Text files must be UTF-8 and at most 8 MiB. Uniform CRLF/LF line endings and
  executable mode are preserved. Mixed line endings are normalized to the first
  detected style during editing. PDF, STL and image files are limited to 64 MiB. The file list
  is capped at 10,000 visible entries after workspace-root `.looking.ignore`
  filtering; ignored directories are pruned before scanning. Nested ignore files
  are not read. No lazy tree or large-file virtualization yet.
- Source anchor reconciliation shares bounded work per changed file. Unique
  exact passages and unchanged ranges survive; modest edits require surviving
  unique context and substantial matching text. Large rewrites, ambiguous
  duplicates, and exhausted work budgets require manual reattachment through
  the browser or `agent reattach`. Text matching cannot infer semantic replacements.
- External changes use polling while the browser tab is visible. A stale save
  is checked again just before an atomic file replacement, but another process
  can still race in the final interval because ordinary filesystem writes have
  no universal compare-and-swap. Coordinate saves when multiple tools edit the
  same file simultaneously. Multi-server use of one workspace is unsupported.
- Drafts live in the current browser session. Tab switches retain undo history;
  a browser reload/close warns about unsaved work but does not restore drafts.
  Pending pasted files remain in the browser until sent or cancelled. Thread history
  is durable in SQLite and can be synced through Git via `.looking-glass/state.sql`
  when Git sync is enabled (`looking-glass git enable` or **Changes & checkpoints**);
  uploaded attachment bytes remain local under `.looking-glass/attachments/`.
  Clipboard image paste uses the browser paste event; operating-system
  clipboard formats must be exposed to the browser as an image.
- Tab pinning and author/theme preferences are local browser metadata. Close
  other tabs preserves pinned tabs. The UI is desktop-focused.
- Git gutter indicators compare the current draft with HEAD. Diff computation has
  a time limit for large rewrites, which can reduce marker detail. Reading previews
  and image/JSONL/STL viewers have no Git gutter. Ignored untracked files also
  have no gutter; tracked files still show changes regardless of ignore patterns. Font controls apply to editor documents,
  Markdown reading previews, and JSONL; isolated HTML reports keep their own styling.
- Checkpoints preserve unrelated changes, but selected pre-staged files and
  in-progress merges/cherry-picks/reverts must be handled in the terminal. No
  amend, branch management, push or automatic commit exists. The read-only history
  graph includes local and already-fetched remote branches; fetching remains a terminal action.
  Checkpoints use Git plumbing; commit hooks and automatic commit signing are
  not invoked (checkpoints can explicitly include `.looking-glass/state.sql` when
  Git sync is enabled). Independent concurrent database edits on separate machines
  are not merged automatically; resolve divergence explicitly by keeping local state
  or loading the Git snapshot (which saves a local SQLite backup first).
  Avoid concurrently changing Git's HEAD/index while creating a checkpoint.
- The server is for trusted local use on loopback, without remote account auth
  or TLS. It runs the lightweight Werkzeug server with no debugger. Filesystem
  confinement blocks ordinary traversal and symlinks, not hostile local processes
  replacing directories in the middle of a request. The API also opens files outside
  the workspace by absolute path, so the token grants read/write access to every
  file your user can access. Only grant it to agents you trust with that.
- SQLite live snapshots contain last-observed text to map anchors. Separate immutable,
  compressed review snapshots preserve exact discussion/comment context, including
  deleted files and uncommitted content. They are deduplicated and removed when no
  discussion references them. Disk files remain authoritative for editing. Legacy
  context is labelled recovered because its original commit was never recorded.
- Agent commands require a running server. The project registry keeps the last
  address for each root; stopped or switched-away projects remain listed as unreachable.
  Servers started before an upgrade must restart to expose updated API routes.
  Search covers one selected project per call. It loads threads before filtering;
  pagination limits output, but does not yet reduce database or reconciliation work.
