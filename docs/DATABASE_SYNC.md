# Database snapshots and Git sync

## Automated Git version control (`looking-glass git`)

The cleanest way to version-control Looking Glass state (discussions, review drafts/history,
immutable origins, managed images, PDF bookmarks, and Kanban tasks) is enabling Git sync
once per repository—either from **Changes & checkpoints** in the browser or via:

```bash
looking-glass git enable           # inside an existing Git repository
looking-glass git enable --init    # initialize Git first if needed
```

Enabling Git sync:

- Writes a self-contained `.looking-glass/.gitignore` that ignores `*` (tokens, live
  `state.sqlite3*`, `maintenance.sqlite3`, backups, caches, trash, and upload bytes) and
  tracks only `.looking-glass/.gitignore` and `.looking-glass/state.sql`. If an existing
  repository `.gitignore` ignores `.looking-glass/` as a whole directory, Looking Glass
  updates that rule cleanly and verifies with `git check-ignore` that all private files
  remain ignored.
- Exports `.looking-glass/state.sql` (or restores from it if the clone already contains a
  snapshot and no local database data exists yet) and keeps the project root and File Tree
  clutter-free.
- Installs non-destructive repo-local Git hooks (`pre-commit`, `post-merge`,
  `post-checkout`), chaining safely with any existing shell hooks and respecting
  `core.hooksPath` and Git worktrees:
  - `pre-commit` exports and stages `.looking-glass/state.sql` automatically when local
    state is ahead. During an active merge/rebase/cherry-pick it never overwrites conflict
    resolutions and rejects conflict markers in staged `state.sql`.
  - `post-merge` and `post-checkout` restore `.looking-glass/state.sql` automatically when
    local SQLite state has not diverged, and coordinate a live reload with a running
    `looking-glass serve` instance so you do not need to stop or restart the server.
  - Set `LOOKING_GLASS_NO_GIT_SYNC=1` (or pass `--no-verify` to `git commit`) to bypass
    hook execution for a single command.
- Fresh clones that contain `.looking-glass/state.sql` automatically bootstrap
  `.looking-glass/state.sqlite3` the first time Looking Glass opens the workspace.

Additional `looking-glass git` commands:

```bash
looking-glass git status
looking-glass git sync                   # 3-way sync (auto export or live restore)
looking-glass git sync --prefer-local    # resolve divergence by keeping local SQLite state
looking-glass git sync --prefer-snapshot # resolve divergence by backing up local DB and loading state.sql
looking-glass git export [--force]
looking-glass git restore [--force]      # live-reloads a running server when reachable
looking-glass git disable                # removes managed hooks and restores private-only .gitignore
```

Three-way tracking (stored locally in gitignored `.looking-glass/sync-state.json`) prevents
silent overwrites: if both local SQLite state and `.looking-glass/state.sql` changed
independently, hooks leave your local database intact and prompt you to resolve explicitly
in **Changes & checkpoints** or with `looking-glass git sync --prefer-local` /
`--prefer-snapshot`.

## Low-level offline commands (`looking-glass database`)

`looking-glass database` works directly on a project's
`.looking-glass/state.sqlite3`, without HTTP or an API token. Set `--root PATH`
before the operation. Without it, the CLI finds the nearest ancestor containing
a token, database, or `.looking-glass/state.sql`.
For a fresh directory with no local metadata yet, use `--root .`.

```bash
looking-glass database --root ~/project dump -o .looking-glass/state.sql
looking-glass database --root ~/project dump -o looking-glass.sql
looking-glass database --root ~/project dump > looking-glass.sql
looking-glass database --root ~/clone restore looking-glass.sql
looking-glass database --root ~/clone restore --force looking-glass.sql
looking-glass database --root ~/clone restore - < looking-glass.sql
looking-glass database --root ~/clone check
```

`dump` writes SQL only, with no progress text on stdout. `--output` / `-o` defaults
to `-` (stdout). SQL stdin/stdout and database command JSON output explicitly use
UTF-8, including redirected pipes on non-UTF-8 systems; SQL output uses LF line
endings. Invalid UTF-8 input is rejected before the target database is changed.
File output uses a temporary file in the output directory and
atomic replacement, so an invalid database or failed export leaves the earlier
snapshot intact (and skips rewriting identical bytes). The parent directory must exist.
The CLI allows `.looking-glass/state.sql` or paths outside `.looking-glass/` and refuses
to overwrite any private runtime file inside `.looking-glass/`.

Export is safe while the server is running: SQLite's backup API takes a consistent
snapshot, including committed write-ahead-log (WAL) changes and excluding
uncommitted writes. Export validates the snapshot before writing any SQL.

`restore` validates the dump in a disposable database before opening the target.
It accepts the versioned SQL format produced by `dump`; other formats are rejected.
The SQL authorizer allows ordinary tables/indexes, inserts, transaction controls,
the format's pragmas, and its text-escape function. Attached databases, virtual
tables, triggers, and arbitrary functions or extensions are rejected.

Restore refuses an existing target unless `--force` is supplied. With `--force`,
the current state, including committed WAL changes, is backed up to a uniquely
named `.looking-glass/state-backup-*.sqlite3` before replacement. The JSON result
contains `ok`, integrity and foreign-key results, table counts, and `backup`
(an absolute path, or `null` for a fresh target). Installation uses a SQLite
backup transaction, preserving WAL bookkeeping rather than deleting sidecars or
swapping a file beneath open SQLite connections. Invalid input leaves the target
unchanged and creates no backup.

Stop **all** servers for the project before restoring, including servers embedded
outside the CLI. CLI servers hold shared cross-process SQLite maintenance leases;
restore requires an exclusive lease and is rejected while any CLI server is running. Browser
directory switches retain leases for visited projects until that server exits;
this also protects requests finishing against the previous workspace. The lease
is automatically released on process exit. The local maintenance database is
ignored with the rest of `.looking-glass/`.

`check` opens the existing database read-only, without initializing or migrating
the project. It verifies the core Looking Glass schema, SQLite `integrity_check`,
and all declared relationships with `foreign_key_check`, and reports row counts
for every user table. Missing or size-mismatched attachment files appear as
warnings, because those bytes are stored separately. A healthy database returns
`ok: true`; integrity/schema/SQL/filesystem failures go to stderr and exit nonzero.
Missing databases are errors, never silently created. Legacy core schemas are
accepted; opening the restored project in the app applies existing migrations.

## What moves between machines

The snapshot contains every ordinary database table and explicit index:
discussions and messages (IDs, authors, timestamps, resolved state, anchors),
source-marker metadata, snapshots, immutable review origins, compressed original
context, review drafts/edits/heads/anchors, managed images and annotations, PDF
bookmarks, and attachment metadata.

Tokens, the user-level project registry and server addresses, attachment upload
bytes, recoverable trash, browser tabs/selection/undo/layout, ordinary project
files, and Git history are outside the database. Restore never writes project
documents or approves review drafts. It neither copies credentials nor registers
an address. Starting the app generates a new token if needed; existing tokens
and upload files are preserved. Copy `.looking-glass/attachments/` separately by
your chosen file-transfer method if those uploads are needed on the other machine.
Managed images' original/current bytes are already in the database; local cached
image copies can be regenerated by the app.

Workspace-relative file keys work at a different checkout location. References
to files opened outside the workspace remain absolute and require the same files
at those paths. Historical Git-root metadata stays as captured; it is not
rewritten to the new machine. Keep project documents, embedded source markers,
and Git history in sync alongside the SQL snapshot so current anchors and
review baselines match the content being restored.

## Git workflow and conflicts

Keep `.looking-glass/` in `.gitignore`. Choose one named snapshot outside that
directory and commit it explicitly alongside the project files it describes.
No command stages, commits, pulls, or pushes automatically.

Before moving to another machine, export, inspect the diff, and commit/push.
On the receiving machine, stop the server, export any local changes you want to
keep, pull, restore (with `--force` if state already exists), check, and restart.
This is whole-state transfer, not bidirectional database merging. Two machines
can allocate identical IDs for unrelated messages, threads, or reviews. Resolve
SQL conflicts by selecting a complete snapshot and retaining the other snapshot
separately for reference; a clean Git merge alone does not prove the combined
state is meaningful. Do not restore conflict markers or hand-merged histories.

Dumps have a fixed `-- Looking Glass database dump v1` header, no export timestamp
or machine-specific header, sorted tables/indexes, and rows sorted by primary
key with binary ordering and remaining columns as tie breakers. Each row is one
`INSERT` line with explicit columns. SQL quotes are escaped, Unicode remains
readable, and CR/LF/NUL characters use bounded `replace(..., char(...))` expressions to keep rows on one
physical line. BLOBs use hexadecimal literals; compressed review context and
managed image bytes remain lossless binary content represented as text, with
less readable diffs than discussion text. `PRAGMA user_version` is preserved.
Unchanged logical state produces identical dumps, independent of WAL/checkpoint,
insertion order, and vacuuming. Changing a large row replaces its whole SQL line.

Snapshots include discussion text, original document contents, review proposals,
and image data. Review the snapshot and repository access before sharing.

## Recovering a local backup

Backups stay local and are full SQLite databases. To turn a returned backup into
a validated SQL snapshot without changing the active state, copy it into a
disposable project's `.looking-glass/state.sqlite3`, then export it:

```bash
mkdir -p /tmp/looking-glass-recovery/.looking-glass
cp /path/to/project/.looking-glass/state-backup-EXAMPLE.sqlite3 \
  /tmp/looking-glass-recovery/.looking-glass/state.sqlite3
looking-glass database --root /tmp/looking-glass-recovery dump -o recovered.sql
looking-glass database --root /path/to/project restore --force recovered.sql
```

Stop the project's server before the final command. Keep the backup until the
restored project has been checked. A failed backup prevents replacement.
