# Architecture

How Kladde is built and why. For product decisions see [decisions.md](decisions.md), for tests
[testing.md](testing.md), for the workflow [development.md](development.md).

## Stack and why

- **Tauri 2** (Rust core, the system WebView2) instead of a native GUI toolkit. The Markdown preview with images,
  diagrams and math is a core requirement and comes almost for free in a web view; a native editor widget
  (selection, IME, wrapping, undo) would have been months of work. Trade-off accepted: WebView2 needs ~100 MB of
  RAM and a cold start takes a few hundred ms (measured ~0.25–0.5 s to the first window).
- **CodeMirror 6** as the editor: multi-cursor, search, folding, IME and accessibility are solved, it only renders
  the visible part, and Lezer parsing is incremental. Deliberately not used: autocompletion, linting (except the
  opt-in LanguageTool underlines), auto-closing brackets — Kladde is a text editor, not an IDE.
- **Svelte 5** (runes) for the small UI, no SvelteKit; Vite builds a static bundle that Tauri embeds.
- Windows only; Rust code that is Windows-specific is behind `cfg(windows)`.
- Other building blocks: [markdown-it](https://github.com/markdown-it/markdown-it) and
  [DOMPurify](https://github.com/cure53/DOMPurify) for the preview, with [Mermaid](https://mermaid.js.org) and
  [KaTeX](https://katex.org) loaded on demand; [Prettier](https://prettier.io) and
  [sql-formatter](https://github.com/sql-formatter-org/sql-formatter) for formatting;
  [docx-preview](https://github.com/VolodymyrBaydalka/docxjs) for Word documents. All open text tabs share one editor
  view and keep their own state, including undo history, so switching tabs is instant.

## Rust core (`src-tauri/src/`)

| Module | Responsibility |
|---|---|
| `lib.rs` | Tauri commands, plugins, startup (single instance, `--unregister-integration` CLI flag), `create_window` (the one place that makes a window); `read_document` (raw bytes as a binary IPC response) and `open_in_default_app` for the document viewer |
| `navigation.rs` | What the main webview may navigate to (own origin; web and mail links go to the system; the rest is cancelled) and what a new-window request does: pure URL classification, unit-tested (see "Security and Tauri configuration") |
| `files.rs` | Renaming a file in its folder without replacing anything (`rename_in_folder`, `check_file_name`); reading with encoding detection (BOM → UTF-8 validity → chardetng), BOM and line-ending handling, writing with `write_safely` (a user's files) and `write_atomic` (Kladde's own); `read_limited` (a document's bytes, refused above 50 MB, errors that say *too large* / *busy* / *gone*) |
| `large.rs` | The large file viewer backend: index, search, editing, streaming save, hot-exit journal |
| `mdz.rs` | MDZip archives (`.mdz`): open, images for the page, save, create, paste, unused images, extract; the only user of the `mdzip-core` crate (see "MDZip archives") |
| `pieces.rs` | The piece table behind large-file editing (pure data structure, no I/O, no encodings) |
| `recycle.rs` | "Move to Recycle Bin" and Restore: `IFileOperation` with a progress sink that makes a permanent delete impossible; the test folder hook (see "Recycle Bin") |
| `session.rs` | Data/config folders, session JSON, backups and backup versions, config files, the isolated profile |
| `windows.rs` | Several windows: labels and session files, what each window restores at the start, which window has a file open, the hand-over of a tab between windows, pruning on what all windows hold, quitting, where windows are on the screen (see "Several windows") |
| `integration.rs` | Windows registration (ProgID, capabilities, "Open with", context menu) under a passed-in registry root |
| `update.rs` | Update check/install on top of tauri-plugin-updater |
| `languagetool.rs` | HTTP client for LanguageTool (`ureq`, Windows TLS) |
| `lt_install.rs` | Download, verification and installation of the local LanguageTool and its Java runtime (pinned URLs and SHA-256, `zip`, `sha2`) |
| `lt_server.rs` | The managed local LanguageTool server: routing, lazy start, job object, idle stop |

Key mechanisms:

- **Text model at the boundary:** the editor always works with `\n`. `files::read` normalizes CRLF/CR and reports
  the original `eol`, `encoding`, `bom`, `binary` (NUL bytes) and `lossy` (invalid sequences); `files::write`
  converts back. UTF-16 is encoded by hand (encoding_rs only decodes it). Unmappable characters in a legacy
  encoding are an error, never silently replaced. This round trip is not the identity for files that are not text:
  CR bytes not followed by LF become LF, invalid sequences become U+FFFD. `binary` (a NUL byte anywhere in the file,
  except in UTF-16) and `lossy` are how the page learns to protect such files (see "Files that are not text").
  `lossy` is also set when a legacy encoding does not give back the file's bytes when the decoded text is encoded
  again (`round_trips`: Shift_JIS and Big5 decode several sequences to one character), so an edited save cannot change
  bytes nobody touched. UTF-16 without a BOM is detected (`utf16_without_bom`: zero bytes almost only in one column,
  no decoding error, no control characters but tab, line breaks, form feed and escape) and saved without one;
  otherwise it would open as binary. `mixedEol` says that the file has more than one kind of line ending: the page
  tells the user on opening, because a save of edits writes the dominant one (`eol`) everywhere (an unchanged tab
  writes nothing).
  The large viewer reports both for the first megabyte it reads anyway (`files::sniff_flags`, a streaming
  decode so a character cut by the end of the sample is not counted). A UTF-16 file of odd length is lossy there
  too: the document is a whole number of 2-byte units, so a save would drop the last byte (a large file without a
  BOM is detected as UTF-16 from its first megabyte, which cannot see the odd length).
- **Crash-safe saving (`write_safely`, `files::swap_in`):** write a temporary `.<name>.kladde-save` next to the file,
  `fsync`, then `ReplaceFileW`, which keeps attributes, ACLs and creation time (a hidden file stays hidden).
  Symlinks are resolved first. `ReplaceFileW` is not one step, though: it moves the old file away before it renames
  the new one in, so a process killed in between leaves nothing under the name (issue #28; one kill in five in a
  tight loop). `swap_in` therefore gives it a backup name of Kladde's own, `.<name>.kladde-old` in the same folder,
  instead of the `<name>~RF<hex>.TMP` that nobody owns, and deletes that backup after a successful swap (a stale one
  is removed before). Errors keep the user's content: `ERROR_UNABLE_TO_REMOVE_REPLACED` (1175) and
  `ERROR_UNABLE_TO_MOVE_REPLACEMENT` (1176, with a backup name) leave both files under their names;
  `ERROR_UNABLE_TO_MOVE_REPLACEMENT_2` (1177) leaves the old file under the backup name, which `swap_in` renames back.
  After a failed swap `write_safely` writes the bytes in place (the last resort, which gives up atomicity and
  metadata); so it does where no temporary file can be created (a folder that allows changing files but not creating
  them). It never writes in place after the temporary file could not be *written* (a full disk, a quota, a network
  error): that would most likely fail the same way half way through the user's file, so the save fails and the
  original stays (issue #35; it used to truncate the original and then run out of space). The in-place write
  (`write_in_place`) opens without truncating (which also works for hidden and system files), grows the file to its
  new size before the first byte is written (a full disk fails there, before anything is overwritten), writes and
  cuts. It reads the old bytes first and puts them back when the write fails half way; when even that fails, the
  error says that the file may be incomplete instead of "not changed". Before any of this, `check_writable` opens the target for writing (sharing everything) and fails the save
  when that fails: the read-only attribute and an ACL that denies writing (the swap only needs the right to delete,
  so it would have replaced such a file), and a file that another program holds without sharing write access (Word,
  Excel). The large save does the same check after its temporary file is written. The large save renames the
  finished temporary file over the target instead (it cannot write in place, see below). Errors of reading and
  saving are explained (`describe_read_error`, `describe_write_error`: read-only attribute, no permission
  or, when it is on, Defender's Controlled folder access, which reports a blocked write as "access denied"; another
  program holds the file, not enough space, write-protected drive, network location not reachable), followed by the
  system's message; the tab stays unsaved, so nothing is lost. A test hook simulates a full disk
  (`KLADDE_TEST_DISK_FREE`, isolated profile only; `write_safely_with` in the Rust tests).
- **Paths reach the file system as they read (`files::fs_path`):** every command that takes a user's path (read,
  write, stat, the large viewer, documents, finishing killed saves) turns an absolute `X:\…` or `\\server\share\…`
  path into its `\\?\` form, with `.` and `..` resolved by hand. Win32 path parsing would drop a trailing dot or
  space (`notes.` opened `notes`, and a save wrote that other file) and turn `nul` into the device (a save
  "succeeded" into nothing); it also lifts the 260-character limit for raw API calls (`ReplaceFileW`). Command line
  paths that are already absolute only get `.` and `..` resolved by hand (`files::normalize_lexically`;
  `std::path::absolute` would drop the dot), so one file is one tab. The page keeps
  the path as the user sees it. What the shell parses itself cannot get the `\\?\` form: the Recycle Bin refuses
  such names (`files::win32_renames`).
- **Blocking file I/O runs on the blocking pool (`lib.rs`, `blocking`):** reading, writing and stat of a user's file
  (and opening a large one) may take 20 s on a network share whose server is gone (measured: 21 s for the first
  lookup, then Windows answers at once for a while) or download a cloud file first. On the async runtime's worker
  threads (one per core) a few of those starved every other command, the backup and session writes of hot exit
  included; on the blocking pool they only wait themselves. `KLADDE_STAT_DELAY_MS` (isolated profile only) makes
  every change check hang, which `tests/e2e/robustness.test.mjs` uses to prove it.
- **Finishing a killed save (`files::finish_interrupted_save`, command `finish_interrupted_saves`):** at the start,
  `restoreSession` calls it before any tab is restored, so a text or large tab finds its
  file. It runs once per process, for the paths of all windows' sessions as they were read at the start; every window
  waits for it, and a window made later does not run it again (it could "finish" a save another window is in). For one path (a symlink is followed to its target, also when that is missing): the file is there and
  `.kladde-old` too: the save completed, the backup is deleted; `.kladde-save` too: killed before the swap, the
  temporary file may be partial, it is deleted. The file is missing and both leftovers are there: killed inside the
  swap, the temporary file is complete (flushed before the swap starts), so the old file is renamed back and the swap
  is done again (same attributes, ACL and creation time; if that fails, a plain rename of the new file). Only
  `.kladde-old`: it is renamed back. No `.kladde-old`: nothing is touched, because a lone `.kladde-save` may be partial
  or the start of a file that never existed. Not covered: a link whose target is missing as well, and the leftovers of
  a Save as under another path than the tab's. `files::tests::a_save_survives_a_kill` kills a writer 60 times and
  recovers every time (the file is missing before the recovery after about one kill in eight).
- **Kladde's own files (`write_atomic`):** `session.json`, text backups and large journals are written to
  `.<name>.kladde-save`, `fsync`ed and renamed over the old file (`MoveFileExW`/`FILE_RENAME_INFO` with replace:
  one step, the name always holds the old or the new content). They have no attributes worth keeping, and there
  is no fallback to writing in place: the rename is retried a few times (a scanner holding the file), then the
  error is reported and the old file stays. A session that vanished inside `ReplaceFileW` restored nothing, and
  the next save pruned every backup it no longer named (issue #26); `files::tests::atomic_write_survives_a_kill`
  kills a writer 30 times and fails with `ReplaceFileW`.
- **Large file viewer (`large.rs`):** never reads the whole file. A background thread builds a line-start index
  (8 MB chunks, `memchr`; 2-byte units for UTF-16), reads are positional (`seek_read`, no memory map, so other
  programs can keep appending), lines are cut at 64 KB for display. Search runs on the blocking pool in ~8 MB chunks
  cut at line breaks, supports regex (`regex` crate) and Unicode case-insensitivity, can be cancelled (generation
  counter) and starts before the index is complete. Growth is handled incrementally (`large_refresh`); a shorter or
  replaced file is reopened. Limits: a match cannot span chunks; inside a line longer than 8 MB chunks overlap by
  64 KB. Measured on a ~200 MB log (warm cache): index ~40 ms, full search 40–90 ms.
  Editing, saving and the hot-exit journal are described below; measured on a 190 MB / 1.8 M line log (release
  build of the Rust core, warm cache): an edit plus fetching 50 lines ~80 µs, deleting a million lines ~20 µs,
  a journal backup with 2000 pieces ~3 ms, search in the edited document ~30 ms, save 120 ms; in the debug app via
  the e2e harness typing shows up in the DOM after ~3 ms (median), save 160 ms.
- **Editing large files (`pieces.rs`, `large.rs`):** the first edit (the index must be complete) puts a piece table
  over the file. The document is a list of pieces, each a byte range of the original (read positionally, never
  loaded) or of an append-only add buffer that holds all inserted text. An edit splits and replaces piece
  descriptors, so it costs the same in any file size. Every piece caches how many line breaks end inside it
  (the original's come from the viewer's line index, the add buffer's from a list kept while appending), and
  prefix sums over pieces make `line_start`/`line_of` binary searches; reading, line fetching and search go
  through the table once a file is edited. Undo records the descriptors an operation removed and inserted; both
  sources are immutable, so undo is the same splice backwards. Typing, backspace and delete in a row (within
  500 ms) are one step; the history is bounded (10 000 steps); undoing everything merges the pieces back into
  one, which makes the tab clean again. Positions are line and UTF-16 column of the decoded line, so the page
  never needs byte offsets; Rust converts (column clamped to the end of the line, lines of any length). Inserted
  text is encoded into the file's encoding and its dominant line ending (`encode_text`), so untouched bytes,
  invalid sequences and mixed line endings are saved exactly as they were. A file that ends with a line break
  has an empty last line, like in the editor, so the caret has a place after the final break.
- **Saving a large file:** `LargeFile::write_to` streams the pieces (8 MB chunks from the original, the add
  buffer for inserted text) into `.<name>.kladde-save` next to the target, `fsync`s it and swaps it in with
  `ReplaceFileW` (`swap_in`, with `.<name>.kladde-old` during the swap) like `write_safely`, but without its in-place
  fallback: the document is partly read from the very file that would be overwritten (a failed swap renames the
  finished temporary file over the target). The viewer then continues on the new file, with a line index derived
  from the piece table instead of a rescan, and the journal is removed after the swap. Save as writes a new
  file and leaves the original untouched. Before streaming, the original is checked against the fingerprint
  taken when editing began: if it was rewritten or became shorter, nothing is written (the edits describe
  bytes that are not there any more) and the journal keeps them; if it only grew (a logger that already had
  it open), the appended bytes are saved behind the document.
- **Protecting the original while it has unsaved edits:** the edits are offsets into the original, so it must
  not change. Growth is not followed while the document is modified, and Kladde holds a read handle that
  denies other programs write access (share mode read/delete: they can still read, rename and delete the file).
  If another program already has the file open for writing the handle cannot be taken; the save-time check
  above is the safety net then. The page only warns (banner) about changes on disk, it never reloads a dirty
  large tab.
- **Hot-exit journal for large tabs:** `backup/<tab>.large.json` holds the piece list (written atomically with
  `write_atomic`), the original's size, mtime and the same head/tail fingerprint the viewer uses to detect
  rewrites, and the name of the add buffer file `backup/<tab>.<generation>.add`, which is appended to (it only
  grows) and `fsync`ed before the piece list that refers to it, so a crash in between leaves the previous,
  still valid journal. Disk I/O happens without the lock on the document, so typing never waits for a flush.
  The journal is written by `writeSession` for dirty large tabs (throttled like text backups, never debounced);
  `backup_prune` (`session::prune`) keeps it by tab id, as for `<id>.txt`. On restore the page asks Rust for every large tab,
  not only those with `hasBackup`: a crash between writing the journal and `session.json` leaves an older
  session file, and the journal must not be pruned unseen. That older session must list the tab, though, so
  the first journal of a tab the session on disk does not list yet comes after a session that names it (see
  "Session and hot exit", write order). `LargeFile::restore` applies it only if size, mtime
  and fingerprint match the file; otherwise the tab shows a banner (Apply anyway / Discard my changes), typing
  is refused until the user decides and the journal stays. A journal needs its file: when the file is missing at
  the restart (renamed, a drive not connected yet), the tab comes back without it (see "Large tab without its
  file" under "Session and hot exit").
- **Local LanguageTool (`lt_install.rs`, `lt_server.rs`):** grammar checking works without any setup by downloading
  LanguageTool and a Java runtime on request (see decisions.md for why, the sources and the hashes).
  - *Layout:* `<data>/languagetool/<version>/` and `<data>/jre/<version>/`. A version folder counts as installed
    when `.kladde-complete` (written last, after the archive was unpacked and its main file found) and
    `languagetool-server.jar` / `bin/java.exe` exist; `.download.part` is the download in progress. The folder is
    extracted in place and not renamed from a temporary one: right after the extraction a virus scanner holds the new
    files and Windows refuses the rename ("access denied", seen in the first real run). A failed or cancelled install
    deletes the folder and the part file; a Kladde killed half way leaves a folder without the marker, which the next
    install deletes first. Installing the pinned version also deletes the folders of other versions. The Java
    runtime goes first, so a failing LanguageTool download does not repeat it.
  - *Download:* `ureq` (the stack of the LanguageTool client, Windows TLS), streamed to the part file while the
    SHA-256 is computed, checked before extraction (mismatch: file deleted, error kind `hash`), cancellable through a
    flag (`languagetool_local_cancel`, checked between 64 KB chunks; a stalled connection only ends at the 30 s
    response or 30 min body timeout). Progress goes through a Tauri `Channel` (`downloading`: bytes of both archives
    together, `extracting`: bytes), at most ten events a second; the status bar shows it and a click cancels. Errors
    carry a kind (`cancelled`, `network`, `hash`, `disk`, `other`) and a message that is shown as a notice; a full
    disk is explained. Extraction (`zip` crate with flate2/zlib-rs) skips entries that would leave the target
    (`enclosed_name`) and drops the archive's top-level folder.
  - *Routing:* `languagetool_check` decides per request (`lt_server::route`): a non-empty `languageToolServer` goes to
    that server, whatever else is installed; an empty one goes to the managed server if the local LanguageTool is
    installed, otherwise the request fails with a `config` error. The frontend sends the same request either way, the
    server address is just empty for the local one.
  - *Lifecycle:* nothing runs at start. The first routed request starts `java.exe -Xmx768m -cp languagetool-server.jar
    org.languagetool.server.HTTPServer --port <free port>` (working directory the LanguageTool folder, no console
    window through `CREATE_NO_WINDOW`; the server binds the loopback interface only, which is its default, `--public`
    is never passed) and waits until `GET /v2/languages` answers (up to 120 s). Concurrent requests wait for the same
    start. A bind error on the chosen port (someone took it meanwhile) is retried with another port, up to three times.
    The child lives in a Windows **job object with `KILL_ON_JOB_CLOSE`**: when Kladde ends, is killed or crashes, the OS
    closes the handle and kills the server, so no Java process is left behind (the e2e test kills Kladde and checks).
    A monitor thread stops the server after 15 minutes without a request (`IDLE_TIMEOUT`; every request touches the
    timer before and after) and notices when it dies. `languagetool_local_stop` stops it when checking is turned off,
    when a server of the user's own is set, and (in Rust) before an install or removal, because the folders are in use.
    The frontend follows through the `languagetool-state` event (`starting`, `running`, `stopped`): the status bar says
    "Grammar: starting LanguageTool…" while a check waits for the start, and the request simply resolves afterwards,
    so no error shows in between. A request that fails because the server died says so ("exited (exit code N): <last
    output>. It starts again with the next check") and the next request restarts it; a start that fails (Java
    missing, an error at start) reports the exit code and the last lines of its output once, and the frontend's
    backoff retries. A request that outlives a stop (error kind `stopped`) is no failure.
  - *Heap and measurements* (real LanguageTool 6.8 and Temurin 21.0.13 on a Windows 11 development machine, text of
    English and German with many errors): `-Xmx768m`. (Heap limits were tried with 6.6; the real run with 6.8 gave the same picture.) At 384 MB a request of 15 000 German characters (the request
    limit) fails with HTTP 500; 512 MB works but is close to the edge (up to 27 s with `SerialGC`, 6–10 s with G1);
    768 MB takes 6–10 s for that worst case and 1–4 s for a normal paragraph. Working set of the Java process:
    ~250 MB right after the start (1.2–1.4 s until it answers), ~600 MB after the first English check (2 s), ~935 MB
    after English and German (the first German check ~4 s, 0.9 s once loaded). Download 49 MB + 259 MB, 566 MB on
    disk (152 MB runtime, 414 MB LanguageTool); the whole install takes ~30–60 s on a fast line.
  - *Test overrides* (isolated profile only, like `KLADDE_UPDATE_URL`): `KLADDE_LT_DOWNLOADS` (URLs, hashes and sizes
    of the two archives), `KLADDE_LT_COMMAND` (another program instead of Java; Kladde appends `--port <n>`),
    `KLADDE_LT_IDLE_SECS`. See [testing.md](testing.md).
- **Isolated profile:** `KLADDE_DATA_DIR` replaces the data and config folders, disables the single-instance plugin
  (so a test instance can run next to the normal one), switches registry writes to a test key and keeps the updater
  away from the real server. See [testing.md](testing.md).

## Frontend (`src/`)

| File | Responsibility |
|---|---|
| `App.svelte` | Layout, the command list (`registerActions`), window events (focus, close, drag and drop, single-instance hand-off), effects for fonts/theme/settings |
| `lib/workspace.svelte.ts` | The heart: tabs, open/save/close/reload, encodings, external changes, preview rendering, compare tabs, formatting, large-file glue, session (hot exit) |
| `lib/editor.ts` | CodeMirror extensions and compartments (language, wrap, indentation, gutters, active line, spelling, grammar, read-only), theme, search-panel phrases, keymap filtering |
| `lib/actions.ts`, `keys.ts`, `keymaps.ts`, `editor-actions.ts`, `shortcut-editor.svelte.ts`, `keyhint.svelte.ts` | Commands and keyboard handling (see below) |
| `lib/languages.ts` | ~145 languages from `@codemirror/language-data` plus own Batch and Log stream parsers; detection by extension, file name, shebang, first line; `saveAsName` (the extension Save As proposes for an untitled tab) |
| `lib/markdown-detect.ts` | `looksLikeMarkdown(text)`: the pure, conservative detector behind the Markdown switch of a first paste (see "Tabs and the editor"); rules in the file's header, corpus in `tests/unit/markdown-detect.test.mjs` |
| `lib/markdown.ts`, `math.ts`, `mermaid.ts`, `strikethrough.ts` | Preview: markdown-it → DOMPurify; KaTeX rules; Mermaid placeholders drawn after insertion; strikethrough with one tilde (also for the editor's parser) |
| `lib/live-preview-core.ts`, `lib/live-preview.ts`, `lib/live-preview-math.ts`, `lib/live-preview-blocks.ts`, `lib/math-scan.ts` | Live Preview of Markdown tabs: the pure decision (which ranges are hidden, styled or drawn instead, from the tree and the selection; unit-tested) and the extension that draws it (see "Live Preview") |
| `lib/native-menu.ts` | Which right clicks may show WebView2's native menu (editable text only) and the selected text for our own Copy menu |
| `lib/links.ts`, `lib/editor-links.ts` | Links: finding them in a line, what an href means, heading anchors and path helpers (pure, unit-tested); the editor extension for Ctrl+click and the hover hint (see "Links") |
| `lib/format.ts`, `format-xml.ts`, `formatters.ts` | Own JSON and XML formatters; dispatch by language to lazily loaded Prettier and sql-formatter |
| `lib/compare.ts` | Merge views for compare tabs (`@codemirror/merge`, custom diff for ignore whitespace/case) |
| `lib/grammar.ts`, `grammar-text.ts` | LanguageTool: lint integration (lazy) and the pure text side (Markdown masking via LanguageTool's `data` format, paragraphs, request budget, offset mapping) |
| `lib/languagetool-local.svelte.ts`, `components/LocalLanguageTool.svelte` | The local LanguageTool in the UI: install state, download progress, server state (event from Rust); the block in the settings page's "Spelling and grammar" section |
| `lib/theme.ts`, `src/themes.css`, `src/app.css` | Flavors, accents, role variables, user `theme.css` |
| `lib/integration.svelte.ts`, `components/DefaultEditor.svelte` | Default-editor offer and Explorer integration UI |
| `lib/updates.svelte.ts`, `components/UpdateBanner.svelte` | Update check banner |
| `lib/linehighlight.ts` | Highlights visible lines of the large viewer with the editor grammars (`tok-*` classes) |
| `components/LargeFileView.svelte` | The large file view: visible lines fetched from Rust, hand-drawn scrollbar, caret/selection as line/column pairs, a hidden `<textarea>` that receives typing, IME and paste at the caret, a queue (`enqueue`) that runs keys and edits one after another so positions are never stale, search toolbar |
| `lib/large-edit.ts` | Pure helpers of the large file view (caret movement over one line's text, words, spans for selection/caret, the editor commands it supports); unit-tested |
| `lib/settings-schema.ts`, `lib/settings.svelte.ts` | The `Settings` type, its defaults and the metadata of every setting (plain TypeScript, so unit tests can load it); the reactive store, `loadSettings` (only accepts keys whose type matches the default) and `updateSettingsFile` |
| `components/SettingsPage.svelte`, `lib/config-files.ts` | The settings page (a tab, loaded on first use); reading and writing the JSON files of the config folder, shared with the shortcut editor |
| `components/DocumentView.svelte` | The viewer of document tabs (loaded on first use, kept alive while hidden): reads, renders with docx-preview, cleans, shows in a sandboxed `srcdoc` frame with a CSP of its own; the bridges for keys, wheel, theme, focus, scroll, zoom, links, selection, errors (see "Document tabs") |
| `lib/archive-images.ts`, `lib/note-images.ts` | MDZip archives in the page: images as `blob:` URLs per tab; finding and rewriting the image addresses of a note (both pure, unit-tested) |
| `lib/documents.ts`, `lib/css-scan.ts`, `lib/document-clean.ts` | The document viewer's logic: extensions, container signatures, error texts, zoom and fit, the frame's policy, sandbox, starting document and event copies (pure, unit-tested); the CSS tokenizer that finds addresses in declaration values (pure, unit-tested); the cleaning of rendered nodes (DOM, tested in the app) |
| `lib/api.ts` | Typed wrappers of all Tauri commands |
| `lib/windows.ts` | Which window this page is (`windowLabel`, `isMainWindow`) and `thisWindow`, the handle for events addressed to it |

### Tabs and the editor

- Tab kinds: `text`, `large` (the document lives in Rust), `image`, `document` (a read-only view of a file by path, see
  "Document tabs"), `compare`, `settings`. Tab metadata lives in Svelte `$state` (`workspace.tabs`); editor
  state does not. The kind names are part of the session file (`session.json` stores `kind` per tab, a public format):
  never rename one, and give a new kind a restore path in `restoreTab` (an older Kladde that reads a session with an
  unknown kind opens the file as text).
- **One shared `EditorView`** for all text tabs. Inactive tabs keep their `EditorState` (with undo history) in the
  non-reactive `runtime` map; `activate()` swaps states with `view.setState` and restores the scroll position.
  View-wide options (wrap, indentation, gutters, spelling) are reapplied after a swap (`applyViewOptions`).
- Dirty tracking compares the document with the saved `Text` (`rt.saved`), plus `metaDirty` for encoding or
  line-ending changes that need saving although the text is unchanged.
- **Saving writes only what changed.** `save()` of a tab whose text equals `rt.saved` and without `metaDirty`
  writes nothing and succeeds (`unchanged`), so Ctrl+S on an untouched file keeps its bytes: mixed line endings,
  a .docx, anything the editor cannot round-trip. Exceptions: the file is gone from the disk (checked with
  `stat`; saving recreates it; large tabs likewise), and Save As, which always writes (`writeText(tab, true)`).
  Callers: Save all and the close prompt only reach `save` for dirty tabs; Save (Ctrl+S, `file.save`) calls it for any
  tab, which is why a clean tab must write nothing (it still calls `onConfigSaved`, so saving an unchanged
  settings, keybindings or theme file applies it). A failed or cancelled save keeps the tab open and dirty.
  A file that vanished sets `rt.gone` (dirty, so hot exit keeps the text, but not `metaDirty`): it clears when the file
  comes back with the same modification time, and a tab with `gone` is never "unchanged".
- **Files that are not text:** a tab with `binary` or `lossy` is read-only (`workspace.isReadOnly`: flags and not
  `tab.unlocked`) in text tabs (the `readOnly` compartment, `EditorState.readOnly`: CodeMirror's commands, typing,
  paste, drop and the search panel's replace refuse; `format` and the image paste check it themselves) and in the large
  view (`editable()`). `App.svelte` shows the banner with **Edit anyway** (`workspace.editAnyway`), which sets
  `unlocked`. The first write of such a tab (Save, Save as, or a dirty large tab) asks once through `ask`
  (`confirmNonTextWrite`, remembered in `rt.bytesConfirmed`; Cancel is the default button and keeps the tab dirty).
  Changing encoding or line ending of a read-only tab is refused. A reload (external change, F5) keeps `unlocked`
  while the file stays binary or lossy. On restore, a tab with edits (dirty after the backup was applied, or a large
  journal) comes back unlocked so the user can save them, an unedited one read-only (a discarded journal locks it
  again); a vanished file keeps its `binary`/`lossy` from the session (optional fields). `unlocked` is only ever set
  for a tab that is binary or lossy (so a restored text tab that later turns lossy is read-only). Read-only tabs are
  not grammar checked (`grammarEligible`) and a grammar fix refuses to edit a read-only view.
- `workspace.openPath(path, { asText: true })` opens a file in a text tab although its type would route it elsewhere
  (images today; a viewer for other types, offering "Open as text", later). It ignores a viewer tab that already
  shows the path (a text or large tab of the path is activated instead), and size still picks the large viewer.
- A reload is applied as the minimal change (`minimalChange`), as an undoable edit, so the cursor stays and
  following a log is cheap.
- Opening a file into an untouched empty "new N" tab replaces it (Notepad++ behaviour). Images open in an image tab and
  `.docx` files in a document tab (both by extension, before the size check); `openPath(path, { asText: true })`
  skips that routing and opens the file as text; files above `largeFileThresholdMB` (32) in the large viewer; "Open in editor…" loads large files up to 256 MB.
- Tab history (`Alt+Left`/`Alt+Right`, mouse back/forward) is a browser-like stack of activated tabs, not
  persisted.
- **Markdown on the first paste** (`maybeSwitchToMarkdown`, called from `onUpdate`): when a transaction of the update
  is the user event `input.paste`, the document was empty before it, and the tab is a text tab without a path, with
  language `null` and without `languageChosen`, the first 64 KB are given to `looksLikeMarkdown`; a yes calls
  `setLanguage(tab, "Markdown")` (so highlighting and the preview follow the usual path) in a microtask, because the
  update is still running, and shows a notice with the action **Keep Plain Text** (`keepPlainText`: back to `null`, the
  preview off, the focus back in the editor). Nothing else calls it: not opening files, not later pastes (the
  document is no longer empty), not drops (Tauri keeps HTML5 drops out of the page). Undo is untouched: switching the
  language is a reconfiguration effect, so Ctrl+Z removes the pasted text as one step and the language stays.
  `Tab.languageChosen` is set by `chooseLanguage` (the language picker, and Keep Plain Text) and not by `setLanguage`,
  which the automatic switch and Save As use. It is saved with the session (optional `languageChosen`), so a tab
  the user decided about stays so after a restart (an empty untitled tab is not saved at all, so its choice does not
  outlive a restart; there is nothing in it to lose).
- **Markdown by shortcut** (`shortcutToMarkdown`, issue #33): Markdown typed by hand is never detected, so the
  shortcut of a Markdown view is taken as the sign. `toggleLivePreview` (`Ctrl+E`) and `togglePreview`
  (`Ctrl+Shift+V`) in a text tab with language `null` (untitled or a file, `languageChosen` or not) call
  `chooseLanguage(tab, "Markdown")` instead of saying that the view is for Markdown only: Live Preview is on (a tab
  that was not Markdown has no `markdownSource`), the preview follows `markdownPreview` (default `off`; `Ctrl+Shift+V`: at least side
  by side), and a notice offers **Back to Plain Text** (`backToPlainText`: `chooseLanguage(tab, null)` while the tab is
  still Markdown). From then on both keys are the usual toggles. A tab of any other language keeps it and gets the
  old message. No detection while typing: a wrong guess would hide markup under the cursor.
- **Notices** (`showNotice(kind, text, action?)`, rendered by `App.svelte`) are one at a time and fade after 5 s
  (errors 10 s). An `action` `{ label, run }` adds a button (`runNoticeAction` closes the notice, then runs it), keeps the
  notice 8 s and never moves the focus: the button is an ordinary tab stop; the keyboard way to the same decision is
  "Change language mode…".
- **Empty-tab hint** (`components/EmptyHint.svelte`, issue #40): while the active tab is an untitled text tab whose document
  is empty and the editor is visible (not "preview only"), `App.svelte` puts an overlay (`.empty-hint`, `pointer-events:
  none`, `--fg-dim`, UI font) over the editor's share of the row. It is a sibling of the editor host, never inside
  `.cm-content`, so the text the tests and the user see is untouched. "Empty" is `workspace.cursor.empty`, set by
  `updateCursor` (so on every document change and tab switch, with a plain boolean: no CodeMirror object is read in a
  template); typing hides it and emptying the tab brings it back. The keys come from `shortcutLabel("view.commandPalette")`
  and `shortcutLabel("file.open")`, looked up again when `onBindingsChange` fires (preset, keybindings.json); a command
  without a key leaves its part out.
- **Save as** proposes `saveAsName(title, language)` for an untitled tab (`new 1.md`) and the path for a saved one.
  The language is detected again from the chosen path; for a tab that already has it, nothing changes (a Markdown tab
  saved as `.md` keeps its preview state).

### Session and hot exit (zero data loss)

- Closing the window never asks: `onCloseRequested` awaits `saveSession()` (with several windows: see "Several
  windows"). Closing a single dirty tab does ask.
- `scheduleSession()` is a **throttle**, not a debounce: the first change arms a timer (300 ms plus size/500 ms,
  at most 3 s), later changes do not push it back, so continuous typing is backed up. Focus loss saves immediately.
- `writeSession()` snapshots each tab's state and version together before awaiting writes, so edits made during a
  write are not marked as backed up. Writes are serialized through `sessionChain`.
- **The guarantee: every edit that reached the disk comes back after a crash, whenever the crash happens.** A
  text backup or a large tab's journal on disk is always named by the `session.json` on disk (a text backup with
  `hasBackup`, a journal by its tab), so the restore finds it and no pruning deletes it, and each of these files
  is replaced in one step (`write_atomic`), so a crash never leaves one of them missing. What a crash can still
  cost is only what never reached the disk: the last throttle interval (at most 3 s, usually a few hundred ms).
  (A journal also needs the original it describes: a large tab whose file is missing at the restart is kept without
  the file, see "Large tab without its file" below, until the file is back or the user discards the edits.)
  The write order below keeps that true; `tests/e2e/hot-exit.test.mjs` and `large.test.mjs` kill the app inside
  each window between two writes (`KLADDE_SESSION_DELAY_MS`, `KLADDE_BACKUP_DELAY_MS`).
- **Write order: the session never lags behind the backups.** The restore only looks for the backups of the tabs
  `session.json` lists, and the pruning after a save deletes every backup it does not list, so a backup written
  before the session that names it is lost by a crash in between (issue #15: a new tab's text was on disk, the
  restart showed fewer tabs). `writeSession()` therefore does: (0) `backup_keep`, which tells Rust the backups this
  window needs from now on (see "Several windows"), (1) `session.json` naming every tab whose backup is
  about to be written (`hasBackup: true`), (2) the backups whose text changed, (3) `session.json` again unless it
  is the same JSON as in step 1, (4) the pruning. `Workspace.backupListed` mirrors what the session on disk lists;
  step 1 only happens when a text tab needs a backup that it does not list yet (a tab turning dirty, a new
  untitled tab with text). Typing in a tab that is already listed writes the backup and one session, exactly as
  before, and a save with a new tab is still one session write, because step 3 is skipped (the snapshot is the
  same). A backup is only marked as written (`rt.backedUp = version`) after it was, and one that fails (disk full)
  tells the user and is retried with the next change; the session then names a backup that is missing or
  older, which the restore copes with.
- **A save that failed is tried again without another edit** (`retrySession`): a file that a virus scanner or a sync
  client holds longer than `write_atomic` tries (about 0.3 s) must not leave the last text unsaved until the next
  key press. 2 s after the failure, then doubling with each failed retry up to 30 s; an edit or a focus loss still
  saves as before. The notice goes away once everything is on disk; a session that could not be written is only
  reported when the retry fails too.
- **Restore after a crash between the writes:** a tab the session lists with `hasBackup` that has no backup
  file (nor an older version) opens from the file on disk, not dirty, without an error (the text of the last few hundred
  milliseconds never reached the disk, which no order of writes can change); an untitled tab with a missing
  backup is skipped; an older backup is restored as it is (dirty). Large tabs keep their journal order (journal,
  then session) once the session lists the tab: journals are asked for on restore whatever `hasBackup` says, so
  the first session of a save does not claim a journal that is not written yet (the restore would report the
  changes as lost). A large tab the session on disk does not list at all (opened and edited before the throttle
  wrote a session) gets step 1 like a text tab, naming it without `hasBackup`; `Workspace.sessionListed` mirrors
  every tab the session on disk lists. Without that, a crash between such a tab's first journal and the session
  after it left a journal that no restore asked for and the next save pruned (issue #26: the edits of a large file
  made right after opening it were lost).
- Data folder layout: `window-<n>.json` (the session of every window but the main one, same format) and
  `windows.json` (where those windows are, see "Several windows"); `session.json` (tab list, active tab, wrap, spell check, zoom, per-tab language/encoding/eol/
  preview/cursor/scroll, `hasBackup`, optional `languageChosen`, `markdownSource` and `binary`/`lossy` for a file that is gone), `backup/<id>.txt` (current text of dirty or untitled tabs) and
  `backup/<id>.<n>.txt` (up to 5 older versions, at least 5 minutes apart; a new version is a copy of
  `<id>.txt`, so the current backup never leaves its place, and restore falls back to the newest version if
  `<id>.txt` is missing), plus marker files
  (`no-default-editor-offer`, `last-update-check`) and the downloaded local LanguageTool (`languagetool/`, `jre/`). Config folder: `settings.json`, `keybindings.json`, `theme.css`.
- Restore reads disk + backup: a tab with a backup is dirty if it differs from disk; a vanished file stays as a
  dirty tab marked "deleted". Compare tabs are snapshots and are not restored. Before any tab, `restoreSession`
  finishes the saves a kill interrupted (`finish_interrupted_saves` for every path of the session, see "Crash-safe
  saving"): a file that was missing only because the app was killed inside a save is back by the time its tab opens.
- **Large tab without its file:** a large tab whose file is missing at the restore is not dropped (the next session
  save would prune its journal and add buffer). `restoreTab` makes it a `large` tab with the same id, no `largeId`,
  `journal = "missing"` and `dirty`, if the session says `hasBackup` or `large_journal_exists` finds a journal (the
  crash window of "Restore after a crash between the writes"); a tab with neither has nothing to keep and is dropped
  as before. It has a runtime entry, so `writeSession` keeps naming it (`needsBackup` puts its id on the
  `backup_prune` list) and writes no journal for it (that needs a `largeId`). `LargeMissing.svelte` takes the place of
  the large view: the file's path, that the edits are kept, **Try again** and **Discard edits** (the latter is
  `close`, which asks like for any tab with a journal; the next session save then prunes the journal). The status bar
  says "file missing". `retryMissing` opens the file in this tab (`largeOpen`, then the usual `restoreLargeJournal`, so
  a file that changed gets the conflict banner) when it exists; it runs from the button, F5 and the external-change
  check (window focus and every 2 s for the active tab: `checkExternalChanges` stats the path anyway), quietly there.
  Save, Save as, find, the line commands, go to line, "Open in editor" and Recycle are disabled for such a tab
  (`largeTab()` in `App.svelte`, `canRecycle`), and Save all skips it (it has a `journal`).
- External changes are checked on window focus and every 2 s for the active tab while focused: unmodified text tabs
  reload silently, dirty ones get a banner (Reload / Compare / Keep my version), large tabs follow growth. One check
  runs at a time (a full check asked for meanwhile runs after it): on a share that does not answer, a stat takes
  20 s. **Keep my version** holds for the state of the file it was chosen for (`rt.diskIgnored`, mtime and size, as
  for large tabs); a newer change shows the banner again. An automatic reload that fails (another program holds
  the file) is retried with every check, and its error is shown once. **Saving does not overwrite a change on disk
  unasked** (`confirmOverwrite`): when the file's mtime differs from the tab's and the user has not kept their
  version for that state, Save asks (Save anyway / Compare / Cancel, Cancel the default). Without it, Save all
  (background tabs are only checked on focus) or a quick Ctrl+S replaced what another program wrote. Save As always
  writes. Two saves of a tab share one question, and dialogs (`ask`) are shown one after the other: a second
  one used to replace the first, whose caller then waited forever (Save all or the close prompt behind it hung).
  A dirty
  large tab is never followed or reloaded silently (see "Editing large files"): the banner offers Reload (which
  asks first) and Keep my version.

### Several windows

One process, any number of windows (issue #45). Each has its own webview and its own `Workspace`; the Rust state
(large files, LanguageTool, config files) belongs to the process. The first window has the label `main`, the others
`w-<n>` (`windows.rs`; a number is not used twice while a file of it may be around). `lib/windows.ts` tells a page
which one it is.

- **One way to make a window:** `create_window` (`lib.rs`) builds every window from the `main` entry of
  `tauri.conf.json` under another label, so all of them get the same CSP, navigation guards (`on_navigation`,
  `cancel_unparseable_navigations`, `cancel_frame_navigations`), new-window answer, file drop, theme, DevTools port
  handling and test-mode flags. The capability names `main` and `w-*` with the permissions it had. A second way to
  make a window would be a window without the guards. WebView2 needs the same data folder and browser arguments for
  every window of a process, which this gives too.
- **Events are addressed.** A page's global `listen` also receives what Rust emits to another window (`emit_to`;
  the listener's target is `Any`). What is meant for one window is emitted with `emit_to(label, …)` and heard through
  `thisWindow.listen`: `open-paths`, `tab-incoming`, `activate-path`, `config-changed`, `flush-session`, `run-action`.
- **Session per window.** `session.json` stays the main window's, in the format it had; another window writes
  `window-<n>.json` in the same format (`session_save` takes the name from the calling window and ignores a window that
  was closed). Backups and journals stay in the one `backup/` folder, by tab id. `windows.json` holds position, size
  and maximized state of the other windows; Rust writes it shortly after a move or resize (`track`) and at the exit.
  The main window stays with the window-state plugin (filtered to `main`). At the start a place is moved onto a
  monitor that exists (`onto_monitors`: a window that is not reachable on any work area goes to the primary one, and
  is never larger than it).
- **Start.** `read_startup` reads every session file once, before any window exists; `plan_startup` decides what each
  window restores, and `session_load` hands each window its part. A session that loses nothing is passed on byte for
  byte, so a `session.json` from before this feature loads as it did. A window whose session has no tab left is not
  opened and its file is removed. A window file that is there but cannot be read (another program holds it) stays for
  the next start, and nothing is pruned in this run. The update check, the default editor offer and the update banner
  are only started by the main window (`isMainWindow` in `App.svelte`).
- **A file is open in one window only.** Every window reports the files of its tabs (`window_paths`, with every
  session write; until then the session files say it). `openPath` asks `path_elsewhere` first: the window that has
  the file stores what to show, gets `activate-path`, shows the tab and comes to the front. Save as and Rename onto
  such a path are refused. Image and document tabs never write, so only another *text or large* tab of the path counts
  for those two. Two windows that open the same new file in the same instant can both get it (the check and the
  report are two calls); the next start keeps one.
- **Files from outside** (Explorer, a second start) go to the window that had the focus last (`last_focused`,
  from the `Focused` window event).
- **Settings for all.** Whoever writes `settings.json`, `keybindings.json` or `theme.css` (the settings page, the
  shortcut editor, saving the file in a tab) calls `config_changed`, and every other window reads the file again
  (`reloadConfig`). Word wrap, spell check and grammar checking are per-window view options that follow the
  settings page: the event carries the switch that was flipped, and the other windows follow it
  (`followFromOtherWindow`), grammar checking only where it needs no dialog.

**Moving a tab** (`Workspace.moveTabs`; from the tab menu and the command with `newOffset`, from a drag through
`dropTab` with what `drop_target` says is under the pointer: another window of Kladde, or a point). Source S, target
T:

1. S shows another tab (an empty one if it has no other), marks the tab as moving (dimmed, no edits, no save, no
   close) and waits for a large tab's journal that is still being restored.
2. S writes its session, so the tab's text is in `backup/<id>.txt` or its journal, named by S's session file.
3. S packs the tab: the `Tab`, the CodeMirror state as JSON with its undo history (`serializeEditorState`), scroll
   position, the per-tab bookkeeping, and for a large tab its `largeId` and view. `tab_move` keeps the package in
   Rust and tells T (`tab-incoming`); a new window is created first and asks for what is waiting for it when its page
   is up (`tabs_offered`).
4. T takes the package (`tab_take`), adds the tab at the end and **writes its own session**: the session first, then
   the backup under the same tab id (the usual order). Only then it answers `tab_done(true)`. If its session cannot
   be written it drops the tab again and answers `false`.
5. S removes the tab **without closing its large file** (the `largeId` is T's now) and writes its session. A window
   other than the main one that is left with nothing closes. On `false`, or when T never took the package (10 s, 30 s
   for a new window, which is then destroyed), S shows the tab again as it was, with a notice.

A large tab's document lives in Rust under its `largeId`, so its unsaved edits, undo history and journal simply
change owners; the "unsaved changes from the last session" path is not involved.

**Why no text is lost, whenever the process dies.** The tab's backup or journal is one file, keyed by the tab id,
and it is on disk before step 3. At every later moment at least one session file on disk names the tab: S's until
step 5, T's from step 4. A kill before step 4 leaves it in S; a kill between 4 and 5 leaves it in **both** sessions,
with the same id and the same backup. `plan_startup` therefore keeps a tab id once: the main window first, then the
window with the lower number. The same holds when a closing window gives its tabs to the main window. A *path* that
two writing tabs with different ids name is kept once too (a hand-edited or older file), unless the second tab has a
backup or is a large tab: its unsaved text is never dropped unseen. Restoring the pair the other way round, or twice,
would be two windows writing one file.

**Pruning.** Every session save of a window ends with `backup_prune`, and all windows share the backup folder. A
window therefore never decides alone: it reports the tab ids it needs (`backup_keep` before the save writes
anything, `backup_prune` at its end), and Rust deletes only what **no** window needs, and nothing at all while a
window that exists has not reported yet (one that is still starting, or being made for a moved tab). Reporting
before writing closes the race in which window A prunes between B's backup and B's report. T reports the moved tab
before S stops reporting it. `tests/e2e/windows.test.mjs` and the unit tests in `windows.rs` pin this.

**Closing.** The main window's `onCloseRequested` makes every other window write its session (`windows_flush(true)`,
`flush-session`, at most 5 s) while it writes its own, and is then destroyed; `windows::destroyed` saves the places
and exits the process. From the first moment of that (`quitting`) no tab changes windows and no window gives its tabs
away. Another window's `onCloseRequested` prevents the close and asks `window_close_kind`, which waits 150 ms for a
close request of the main window ("Close all windows" of the taskbar asks every window): `quit` means write the
session and stay; `window` means `closeToMain`, which moves all tabs to the main window by the protocol above and then
calls `window_close` (session file removed, window destroyed). If the main window does not take them, the window
stays. Before an update is installed every window writes its session the same way (`windows_flush(false)`).

**Not covered by tests**, because a test window is never on screen: where a new window really appears, that the
target window comes to the front, and the drop target from the real pointer (`WindowFromPoint`).

### Commands and keys

- Every command is an action `{ id, label, keys, run, enabled }`; ids are public (keybindings.json, presets).
- A window-level capture handler (`handleKeydown`) runs before CodeMirror. Editor commands (`editor.*`, plus
  `edit.deleteLine`) are actions too, and `editor.ts` removes their stock CodeMirror bindings, so every key has
  exactly one owner and unbinding frees it. Typing keys stay in CodeMirror.
- Resolution order: action default keys → preset (`keymaps.ts`, only differences, `[]` unbinds) → keybindings.json;
  a higher layer takes a key away from a lower one. Chords (`Ctrl+K Ctrl+C`) wait ~2 s with a status-bar hint.
- The large file view handles its own caret keys, `Ctrl+Z`/`Ctrl+Y`/`Ctrl+Shift+Z`, `Ctrl+A`/`C`/`X`/`V` and typing
  in a textarea (those are CodeMirror's stock bindings in text tabs, not actions, so there is still one owner per
  key). The editor commands listed in `LARGE_COMMANDS` (`large-edit.ts`: delete/cut/duplicate/move/blank line,
  select line, upper/lower case, find) keep their ids and keys: `App.svelte` wraps the actions so that they run
  in the large view (`workspace.largeApi.run`) when a large tab is active. Other editor commands are disabled there.
- Browser accelerators of WebView2 (F5 reload, Ctrl+P print, Ctrl+J, Ctrl+U, F7 caret browsing, find bar) are
  swallowed in `onKeydown`; the WebView's own zoom is replaced by Kladde's font-size zoom (Ctrl+wheel/Plus/Minus).

### Recycle Bin

`Move to Recycle Bin` (tab context menu after "Reveal in Explorer", command `file.recycle`, `Ctrl+Shift+Delete`)
deletes the file of a text, large, image or document tab. `workspace.canRecycle` is false for untitled and compare
tabs, the settings tab and a tab whose file is gone (`external === "deleted"`, `rt.gone`): the item is disabled and
the command is neither in the palette nor bound.

- **Page (`Workspace.recycleTab`):** a tab with unsaved changes (`dirty` or a large journal) asks first
  ("<name> has unsaved changes. Move the file to the Recycle Bin anyway?", detail "The unsaved changes are lost.",
  Cancel is the default). Then `api.recycleFile(path)`; on an error the tab stays, nothing was deleted, and an error
  notice gives Rust's reason. On success every tab of that path is removed (`removeTab`, not `close`: the path does not
  go to "Reopen closed tab"), and `saveSession()` runs at once instead of waiting for the throttle, so a crash right
  after cannot restore a tab (or a backup of its unsaved text) of a file that is gone. (A text tab whose file
  is missing is skipped by the restore anyway, except one with a backup, which comes back as "deleted"; a large tab
  with a journal comes back without its file.) The
  notice "Moved <name> to the Recycle Bin." offers **Restore** for 10 s (`showNotice`'s `ms`). Restore calls
  `recycle_restore`, reopens the path with `openPath` and moves the new tab to the old index (clamped), activating it.
  The external-change watcher cannot show "deleted or moved" for the tab: it is removed in the same turn in which the
  move returns.
- **Names the shell would misread are refused:** a trailing dot or space or a device name (`files::win32_renames`)
  would make the shell, which parses the path the Win32 way, recycle another file (`notes.` is `notes`).
- **Rust (`recycle.rs`), never permanent.** The shell has no "recycle or fail": with `FOF_NOCONFIRMATION` (needed, or
  Windows asks) a file that cannot go to the bin (a network share, a drive without one, too big for it) is deleted for
  good. Three layers keep that from happening, each enough on its own for what it knows:
  1. `classify_location`: only `X:\` paths on a fixed or removable drive (`GetDriveTypeW`) go on; UNC, `\\?\UNC`,
     network, optical and unknown drives are refused before the shell is asked.
  2. `IFileOperation` with `FOFX_RECYCLEONDELETE | FOF_NOCONFIRMATION | FOF_SILENT | FOF_NOERRORUI` and a progress sink
     (`Advise`). `PreDeleteItem` gets the transfer flags the shell has decided on: without
     `TSF_DELETE_RECYCLE_IF_POSSIBLE` (0x80) the delete would be permanent, and the sink returns `E_ABORT`, which
     cancels it before anything happens. This is the layer that knows what the shell will really do.
  3. `PostDeleteItem` delivers `psiNewlyCreated`, the item now in the bin. A delete that succeeded without one is an
     error ("left its folder, but Windows did not say where it went"), never a success.

  Proven by experiment (`cargo test sink_alone -- --ignored --nocapture`): a temp file reached through the admin
  share (`\\localhost\C$\...`, a network path) with layer 1 skipped is cancelled by the sink (the shell's flags are
  `0x202`, without the recycle flag) and still exists afterwards. As a control (done once by hand, not kept) the sink's
  check was switched off: the same file was deleted for good and the shell delivered no bin item. A file larger than the
  bin's capacity is the other case the shell decides on; it is covered by the same flag in `PreDeleteItem` but was not
  tried (it would need a bin of a few kB on a test volume).
- **Threads and COM:** the shell work runs on a thread of its own with an apartment-threaded `CoInitializeEx`, so
  Tauri's threads and the blocking pool never carry a COM apartment. `recycle_file` and `recycle_restore` are async
  commands that wait for it on the blocking pool.
- **Restore:** the recycled item is remembered in `Recycler` (managed state, the last 32) under an id that the page
  keeps: its path inside the bin, `C:\$Recycle.Bin\<sid>\$R…`. `psiNewlyCreated` is a plain file there: its context
  menu has no "undelete" verb (tried: "no application is associated"), and moving that file would not be a restore.
  Restore therefore enumerates the Recycle Bin folder (`FOLDERID_RecycleBinFolder`, `BHID_EnumItems`), finds the item by
  that path and moves it into its original folder with `IFileOperation::MoveItem` and a sink, with
  `FOF_RENAMEONCOLLISION`. Before that Rust refuses a path where anything exists (file, folder, link) and a folder that
  is gone; those refusals keep the id (retry after clearing the way), an attempt spends it. A race after the check
  cannot overwrite either: the shell then gives the file another name, `PostMoveItem` says which, and Restore reports it
  as an error that names the other file. Checked by hand: the shell's own "undelete" verb (`Shell.Application`'s
  `InvokeVerb`) and `MoveItem` both leave the `$I<id>` metadata file behind (about 200 bytes, with no `$R` any more).
  An orphan is harmless to the bin, but Kladde removes exactly that file after a successful move
  (`remove_orphan_metadata`: same directory, the `$R` name with the letter changed, a small regular file, `$R` gone), so
  a restore leaves nothing in the bin. "The bin was emptied meanwhile" shows as the item not being found: "no longer in
  the Recycle Bin".
- **Test hook** (isolated profile only, `backend_for`, unit-tested): `KLADDE_RECYCLE_DIR=<folder>` moves the file into
  that folder (named `<nanos>-<name>`) and Restore moves it back; `KLADDE_RECYCLE_REFUSE=1` simulates a location
  without a bin. An isolated profile with neither refuses to recycle: it can never reach the real bin. A normal
  profile ignores both variables. The e2e harness sets `KLADDE_RECYCLE_DIR=<profile>/recycle` for every app.

### Renaming a file

`Rename…` (tab context menu above "Reveal in Explorer", command `file.rename` "Rename file", `F2`) renames the file of a
text, large, image or document tab inside its folder (`workspace.canRename`: the same tabs as the Recycle Bin).

- **Page (`Workspace.startRename`, `commitRename`, `TabBar.svelte`):** `renamingId` makes the tab's title a text field
  (the name before the last extension selected). Enter commits, Esc or blur cancels (`cancelRename`); both return the
  keyboard to the editor (`focusContent`). While it is open `App.svelte` skips `handleKeydown` (no command takes a key
  typed there), the field stops pointer events from reaching the tab (no drag, no middle-click close) and every
  deferred `view.focus()` of the workspace checks `renamingId`, so none takes the focus from the field. The same name is
  a no-op. On a refusal or an error nothing was changed: an error notice gives Rust's reason ("Could not rename x: …
  Nothing was changed.") and the tab stays as it was. On success the tab keeps its object, editor state, undo history,
  cursor, scroll, place and dirty state; `path`, `title` and (text tabs) the language change (`followPath`, shared with
  Save as, so the extension rule is the same), and so does every other tab of the same path (a document and its text).
  The mtime and size are not touched (a rename changes neither), so the change check finds nothing; it also skips a tab
  while its rename runs (`renameBusy`) and a stat whose path was the old one. Entries of "Reopen closed tab" with the
  old path follow.
- **Saves and renames exclude each other** (`savingTabs`, `renameBusy`): a rename is refused with a notice while the tab
  is being saved, and a save that starts during a rename waits for it, so a save never writes the old name again.
- **Session:** the session names tabs by id and stores their path; backups and large journals are keyed by tab id only.
  `commitRename` therefore awaits `saveSession()` right after the path changed (not the throttle), so a restart finds the
  unsaved text under the new path. A kill in the few milliseconds between the rename on disk and that write restores
  the old path: a tab with unsaved text comes back as a dirty "deleted" tab with its text (nothing is lost, "Save as"
  puts it where it belongs), a clean one is not restored (the file is there under its new name). `finish_interrupted_save`
  and the `.kladde-old` / `.kladde-save` names derive from the file name and are only there while a save runs, which a
  rename excludes, so it cannot confuse them.
- **Rust (`files::rename_in_folder`, command `rename_file`):** the name is checked first (`check_file_name`: empty, the
  characters `\ / : * ? " < >` and `|`, control characters, a trailing dot or space, device names through
  `win32_renames`, more than 255 UTF-16 units). The source goes through `fs_path` (a file that already has an odd name
  can be renamed to a normal one). The rename is `MoveFileExW` **without** `MOVEFILE_REPLACE_EXISTING` (std `fs::rename`
  replaces on Windows), with `MOVEFILE_WRITE_THROUGH`: the file system refuses a taken name (a file, folder or link, in
  any letter case) in the same step, so there is no check-then-rename race. A change of letter case only is not
  "taken" (same file) and works. Errors read like saving ones (`describe_rename_error`: taken, gone, no permission,
  another program holds the file, write-protected, network).
- **Large tabs:** Kladde's handle on a large file (and the write guard of a dirty one) is opened with sharing that
  includes delete, so it does not block the rename and follows the file. Unsaved edits are offsets into the file's bytes
  with its size, mtime and fingerprint in the journal, none of which a rename changes, so edits and journal stay valid.
  Only `LargeFile::path` (used by the guard of the next edit and the target of the next save) is updated
  (`LargeFiles::renamed`, the ids are passed with the command). A dirty large tab can therefore be renamed. A program that
  holds the file without sharing delete makes the rename fail with the "another program" notice and changes nothing.

### Settings page

- Kind `settings`: one tab (`workspace.showSettings()`, command `settings.show`, `Ctrl+Alt+S`) shown by `SettingsPage.svelte`. A
  tab fits better than a panel: Kladde has no side areas, a tab is reachable with the existing tab keys and mouse
  gestures, it can sit next to `settings.json` or `theme.css` while one edits them, and it needs no new layout
  state. Like a compare tab it is kept alive while hidden (search text and scroll position stay), is not saved in
  the session (nothing to restore) and is never dirty. The component is a dynamic import in `App.svelte` (about
  6 kB), so nothing is loaded until the first `Ctrl+Alt+S`. `Escape` clears the search, then returns to the previous tab
  (`leaveSettings`); the search box gets the focus whenever the tab is shown.
- `SETTING_META` in `settings-schema.ts` is a `Record<keyof Settings, …>`: group, label, description and control
  (`boolean`, `number` with min/max, `choice`, `text`) of every setting, next to `defaultSettings`. A setting without an
  entry does not compile, and `tests/unit/settings.test.mjs` checks that controls fit the defaults. Choices come from
  the same lists the app validates with (`theme.ts`, `keymaps.ts`, `grammar-text.ts`). The page, the search
  (`settingMatches`) and the value check (`coerceSetting`) are all driven by it.
- Writing: `updateSettingsFile` reads settings.json as an object (a file that is not valid JSON is never overwritten),
  changes the entries, writes it with `write_safely` like the shortcut editor does and calls `loadSettings`, so the page
  and the whole UI update at once. A value equal to the default **removes** the entry (same rule as `setEntry` in the
  shortcut editor), which is also what "Reset to default" does; unknown entries and the user's other values stay.
  Writes are serialized. A value of the wrong type or an unknown flavor in the file is replaced by the default when
  loading, so the page always shows a valid state (and says why under the search box). `wordWrap`, `spellCheck` and
  `grammarCheck` are start-up values while the session keeps the current ones, so the page also applies them to the
  current session (`workspace.followSetting`).
- Edits of settings.json in a tab take the old path (`reloadConfig` → `loadSettings`) and the page, which only reads
  the reactive `settings`, follows.

### Preview

- markdown-it (`html: true`, linkify) with own rules: `data-line` on blocks (scroll sync from the editor), heading
  ids, task-list checkboxes, highlighted fences using the editor grammars (`highlightCode` + `classHighlighter`).
- Output is sanitized with DOMPurify (`FORBID_TAGS` in `markdown.ts`: no `form`, `input`, `button`, `select`, `textarea`,
  `style`, `iframe`, `meta`, … and no `formaction`); local image `src` are rewritten to the asset protocol
  (`convertFileSrc`). Task list checkboxes are therefore not `<input>`s but `<span class="task-box" role="checkbox"
  aria-checked>` drawn by the preview's CSS.
  Links go through `workspace.openHref` like those of the editor (see "Links").
- Mermaid: fences become placeholders; `renderDiagrams` draws them after insertion (`securityLevel: "strict"`),
  caches SVGs by source and theme, keeps the stale SVG while re-rendering, shows errors inline.
- Math: own markdown-it rules (`$…$`, `$$…$$`, ```` ```math ````) rendered by KaTeX once its chunk is loaded;
  `$5 and $10` stays text. A re-render is triggered when a lazy dependency finishes loading.
- SVG files get an image preview; pasting an image into a saved Markdown file writes it to `pasteImageFolder`, into an
  MDZip archive to `images/` in it.

### Live Preview

A hybrid mode for Markdown tabs, like Obsidian's Live Preview (issue #30, step 1): the document is the raw Markdown
that is saved, but it is shown formatted while it is edited. It is a **view**: rendering and switching never change
the text, never make the tab dirty and never add an undo step; saving writes the same bytes; copy, undo, search,
spell check and the grammar marks work on the raw text.

- **On by default** in every Markdown text tab (opened `.md` files, untitled tabs that become Markdown through the
  language picker, the paste detection or `Ctrl+E`/`Ctrl+Shift+V` in Plain Text), off for other languages, and not in compare tabs, the large file view or the
  document viewer. `Ctrl+E` (`view.toggleLivePreview`, "Toggle Live Preview (Markdown)") and the status bar item
  ("Live Preview" / "Source") switch the shown tab. The side-by-side preview (`Ctrl+Shift+V`) and its scroll sync are
  independent and work alongside.
- **Where the state lives.** The extension sits in the `liveView` compartment of `editor.ts`, so switching is a
  reconfiguration. `workspace.loadLanguage` fills it together with the language (`liveViewExtension`: Markdown and not
  `tab.markdownSource`), `toggleLivePreview` and Save As (the folder for images changed) refill it. `Tab.markdownSource`
  is the exception to the default: it is saved in the session as the optional field `markdownSource: true` (absent
  otherwise, so old sessions keep working and a new session says nothing about tabs in the default mode) and is reset
  when the language is not Markdown any more. There is no setting.
- **Two files.** `live-preview-core.ts` is a pure function `buildLivePreview({ doc, tree, selection, visible,
  editable })` that returns sorted specs (`mark`: a class on text; `line`: a line class; `hide`: text that is not shown;
  `widget`: a replacement or an inserted widget); it runs in Node, `tests/unit/live-preview.test.mjs` tests it. It walks
  the Lezer Markdown tree (`@codemirror/lang-markdown` with `base: markdownLanguage`) only inside the visible ranges.
  `live-preview.ts` is the extension: a `ViewPlugin` that turns the specs into decorations (rebuilt on a document
  change, viewport change, selection change, an advanced syntax tree, a read-only change and a new folder), the widgets
  (`eq()` keeps their DOM across updates), the theme (em units, so the editor zoom scales headings; colors only from
  theme variables) and the class `cm-live-preview` on the editor. Hidden text is a replace decoration inside one line
  (a stretch that would contain a line break is left visible), so the plugin needs no state field.
- **The reveal rule.** Inline elements (emphasis, strikethrough, inline code, links, images, backslash escapes) show
  their marks while any selection range touches the element (`from <= element.to && to >= element.from`); every
  cursor of a multi-cursor selection reveals its own elements, nested emphasis reveals the element the cursor is in.
  Block markers go per line: heading `#` and `##`, quote `>`, a rule, a setext underline show while a selection touches
  that line; fence lines are muted until a selection is anywhere in the code block; a list bullet and a task box turn
  back into text while the selection touches the marker or the space after it. While a mouse button is held the plugin
  keeps the decorations of the selection at the button press (`frozen`) and refreshes on release (a `setTimeout(0)`
  after the window's `mouseup`, so CodeMirror's own last selection change comes first), because text that shifts under
  the pointer breaks drag selection.
- **Elements.** Headings (ATX and setext) sized `1.8/1.5/1.25/1.1/1/0.9em` in Catppuccin's heading colors (its
  style guide: `--ctp-red`, `-peach`, `-yellow`, `-green`, `-sapphire`, `-lavender`; list bullets and numbers take
  the accent, `--accent`); bold, italic, strikethrough (`~one~` or `~~two~~`, see below), inline code;
  links `[text](url "title")` and `<url>` show the text in the link color (reference links `[a][b]` and links with an
  empty label stay raw); images are a widget (the address by the rules of the preview, `localImagePath` in `links.ts`:
  relative to the file through the asset protocol, https as it is, `data:` images; nothing for other schemes or in an
  untitled tab, where the alt text is shown) and, while the markup is touched, the markup plus a small picture behind
  it; bullets `-`, `*`, `+` as dots by nesting depth, numbers styled; task items as boxes; quotes with a bar per level
  (a line decoration); rules; fenced and indented code as one shaded block with the nested highlighting of the editor;
  escapes without the backslash. Tables (their cells included, so the pipes stay in line), HTML blocks are untouched (math and Mermaid: see "Formulas and diagrams" below). A YAML front matter at the
  top (`---` … `---`) is skipped, because Lezer reads it as a rule and a heading.
- **Task boxes.** A click on a box (its own `mousedown`/`click` handlers; the widget tells CodeMirror to ignore the
  event) changes the one character in the brackets as its own history event (`isolateHistory`) without a selection, so
  the cursor does not move into the line; in a read-only tab (`state.readOnly`) the box is drawn without hover and does
  nothing.
- **Links.** `editor-links.ts` is unchanged: it searches the raw line, so Ctrl+click and the Ctrl-hover underline work
  on the rendered text (the hover mark is a decoration over the hidden ranges too). A plain click only places the cursor,
  which reveals the markup.
- **Formulas and diagrams** (step 2). `$x$` and `$$x$$` inside a paragraph, display math (a line that starts with `$$`
  up to the next line that ends in `$$`, or one line `$$ x $$`), ```` ```math ```` fences and ```` ```mermaid ````
  fences are drawn while no selection touches them. Touched, the source shows and the drawing stays below it (display
  source shaded like code); a click on a drawn formula or diagram puts the cursor into the source, because
  the widgets let CodeMirror handle mouse events. Nothing else is decorated inside a drawn formula or block.
  - *Why a scan and not a Lezer extension:* an extra parser would change the syntax tree that highlighting,
    `grammar-text.ts`'s masking, `editor-links.ts` and Live Preview itself read. The rules are the preview's:
    `math-scan.ts` (pure, no imports) holds the dollar rules, `math.ts` calls it too, and
    `tests/unit/live-math.test.mjs` checks that the editor and markdown-it find the same inline formulas (`$5 and $6`,
    `\$`, code spans, `$$x$$` stay as they are in the preview). Inline formulas are found per line, left to right
    (escapes and code spans skipped) and only where the tree says the text is not code, HTML, a URL or a table.
  - *Blocks* replace whole lines, which a view plugin may not do, so they live in a state field
    (`live-preview-blocks.ts`: `blocksField` holds the ranges, a second field the decorations for the current
    selection). `findMathBlocks` (`live-preview-math.ts`, pure) decides what a block is: display math only where the
    parser has got to and the line is not in a code fence or block, HTML, a table or a quotation (the opening line of
    a display block is the only one checked; an unclosed one is searched for at most 2000 lines); fences from the
    tree's `FencedCode` nodes, closed ones only (an unclosed fence would turn the rest of the document into a
    diagram while its first line is typed), at the start of a line (so not in a quotation). Both fields are
    rebuilt on a change of the text or tree; `holdSelection` (an effect the plugin sends on mouse down and up) keeps
    the field's selection frozen too while a button is held.
  - *Rendering:* `texToHtml` (`math.ts`: lazy KaTeX and its CSS, the preview's options, cached by formula, errors as
    the preview shows them: the source, class `math-error`, the message as title; until KaTeX is loaded the source in
    `math-pending`) and `renderDiagram`/`drawDiagram` (`mermaid.ts`: lazy Mermaid, one render queue, cache by source
    and theme, `stripActive`, the same configuration and `securityLevel: "strict"`, the preview's error box). Widgets
    have `eq()`, so typing elsewhere does not redraw them; a diagram widget reused for edited source keeps showing the
    old drawing until the new one arrives (`updateDOM`); heights of drawn formulas and diagrams are remembered by
    source so a widget made again reserves its space (`estimatedHeight`, `min-height` while a diagram is drawn).
    Diagrams redraw on the `kladde-theme` event, like the preview.
  - *Limits:* inline formulas are found on one line (the preview also finds `$$…$$` across the lines of a paragraph);
    a multi-line `$$` block inside a quotation or after a list marker is not drawn; Mermaid's drawing below a touched
    diagram follows each pause in typing (the old drawing stays meanwhile).
- **Known limits.** Per-element revealing is complete for the inline elements above; the setext underline is an
  empty line while not under the cursor; an image whose markup is touched shows a thumbnail behind the markup (an
  inline widget: a block widget would need a state field); a syntax tree that is not parsed yet (a big file just
  opened) shows the raw text until it is; the text keeps the editor's monospace font.
- **Strikethrough with one tilde.** GFM strikes through `~one~` as well as `~~two~~` (an opener closes only with a
  closer of the same length; three or more tildes are none). Both parsers only know `~~` out of the box, so
  `strikethrough.ts` adds the single tilde to both: `tildeStrikethrough` replaces the GFM `Strikethrough` inline parser
  of @lezer/markdown (two delimiter types, one per length, so they never pair with each other; the node names stay
  `Strikethrough`/`StrikethroughMark`, so highlighting and Live Preview need nothing else), and `singleTildePlugin`
  adds a rule after markdown-it's own `~~` rule with a delimiter marker of its own for the single tilde.

### Links

- One function decides what a link does: `workspace.openHref(href, { baseDir, anchor })`, used by the preview (a click
  on an `<a>`) and by the editor. `classifyHref` (`links.ts`) maps the href to a browser URL (http, https, mailto;
  opened with the opener plugin's `openUrl`), a heading of the same document (`#id`; the preview scrolls, the editor
  moves the cursor), a file (relative to the folder of the file, `?query`/`#fragment` dropped, `%XX` decoded, opened in
  Kladde as text; nothing for an untitled file) or nothing. Everything else is rejected: other schemes (`file:`,
  `javascript:`, custom ones), network (UNC) paths, paths with a colon. Nothing is ever executed.
- Heading ids come from one slug rule (`createSlugger` in `links.ts`, used by `markdown.ts` for the preview's ids and
  by `headingAnchors` for the editor, which numbers repeated titles the same way). `headingAnchors` scans the lines
  of the document, only on a click on an `#anchor`.
- Finding links (`linkAt`): bare `http(s)://` and `mailto:` URLs in every file type, with trailing punctuation and
  unbalanced `)`, `]`, `}` cut off; in Markdown also `[text](target)` and `![alt](target)` (balanced parentheses,
  `<…>` targets with spaces, titles, nesting such as badges: the text opens the outer link, an inner target its own).
  Only the line under the pointer or cursor is searched, and only around it (±10 000 characters) on very long lines.
  `[a](b)` inside Markdown code (span, fence, indented block) is not a link; a URL there still is.
- `editor-links.ts` is a `ViewPlugin` in `editorExtras`. Its `mousedown` handler runs before CodeMirror's own (plugin
  handlers come first), so a Ctrl+click on a link opens it and returns `true`: CodeMirror then neither adds a cursor
  (`clickAddsSelectionRange`, Ctrl on Windows) nor moves the selection. Anywhere else the event falls through and
  multi-cursor works as before; plain clicks and double-clicks are never touched. Hover: `mousemove` with Ctrl held (and
  a Ctrl key press over a still mouse) finds the link at the position and shows it as one mark decoration
  (`cm-link-hover`: underline, pointer), held by the plugin so it never outlives a tab switch. Releasing Ctrl, leaving
  the editor, the window losing focus and edits remove it. Without Ctrl the handlers only remember the mouse
  position; there is no per-keystroke work and no document-wide decoration pass. The pointer must really be over
  the link's characters (checked with `coordsAtPos`), not just at the nearest position.
- "Open link at cursor" (`edit.openLink`, no default key) does the same for the main cursor; it says so when there
  is no link. The large file view and compare tabs have no link handling.
- Test hook: with an isolated profile, `KLADDE_OPEN_URL_LOG=<file>` makes the `open_url_hook` command append every
  external URL to the file and report it handled, so the browser is not started ([testing.md](testing.md)).

### Compare tabs

- Kind `compare`: two text snapshots in `workspace.compareData`, shown by `Compare.svelte` (kept alive while hidden,
  so it keeps its scroll position) through `compare.ts`. Ignore whitespace/case use a custom diff function passed to
  `@codemirror/merge`. Not part of the session.

### Document tabs

Kind `document` is a generic read-only view of a file by path (like `image`, but with a viewer of its own): Word
documents (`.docx`) now, and a later PDF viewer would add its extension to `lib/documents.ts` and its engine to
`DocumentView.svelte`. The tab holds only metadata (path, size, mtime); the session stores it by path like an image
tab, plus the scroll position, and restores it without rendering: a restored tab renders on its first visit, so
nothing is read or loaded at startup.

- **Routing:** `openPath` sends `.docx` to a document tab before the large file check (the viewer has its own limit).
  The file is read by `read_document` (`files::read_limited`): the raw bytes as a binary IPC response (an
  `ArrayBuffer`, no JSON number array), refused above 50 MB. Above the limit, or when the file is encrypted (the OLE
  compound signature `D0 CF 11 E0`: Word's rights-managed and password-protected files, also old `.doc`), not a ZIP,
  or damaged, the tab shows a message with **Open in default app** and **Open as text** (also the command
  `document.openAsText`, "Open as text"). Opening in the default app is a Rust command (`open_in_default_app`, the
  opener plugin) that only starts files of the types the viewer shows, so the page needs no opener scope for paths.
- **Engine:** docx-preview 0.4.1 (exact version) on JSZip, both loaded with the viewer on first use (a ~170 kB chunk,
  ~49 kB gzip, next to the viewer's own ~10 kB). It was chosen over mammoth in the spike (decisions.md). The viewer calls
  `parseAsync` and `renderDocument`, which return **detached nodes made by the frame's document** (the option `h`, see
  "Untrusted documents"), built element by element (no HTML parsing),
  `renderAltChunks: false` (raw HTML inside a file is never shown), `useBase64URL: true` (images and fonts become `data:`
  URLs, which the CSP allows; `blob:` is not needed and not in the CSP).
- **Tracked changes and comments are shown, not hidden** (`renderChanges: true`, `renderComments: true`): the engine's
  default would show insertions as plain text and drop deletions and comments, a text that is not what the file says.
  Insertions are underlined and deletions struck through, both in marker colors (`--paper-insert`, `--paper-delete`),
  and a comment is a marker with its text on hover. Nothing is accepted or rejected; the view is "all markup".
- **Untrusted documents: the frame is the barrier.** A document is rendered into a `srcdoc` iframe whose own document
  carries `<meta http-equiv="Content-Security-Policy">` as the first thing in it (`FRAME_CSP` in `documents.ts`:
  `default-src 'none'; img-src data:; font-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'`).
  Scripts, frames, objects, media, `<link>`, `fetch`, the ping of a link, `@import` and `@font-face` fall under
  `default-src 'none'`; images and fonts may only be `data:` (the engine inlines both); inline styles are what the
  engine writes. A `srcdoc` frame also inherits the page's policy, so both apply and the stricter one wins for every
  request. "A document cannot make a network request" therefore holds by construction, whatever CSS, SVG or HTML a
  future engine version or a crafted file produces: it no longer depends on knowing every way to name an address. The
  page's own CSP still allows https images (the Markdown preview shows remote ones), which is why the document is not
  attached to the page: a shadow root cannot have a policy of its own.
  - **Sandbox:** `sandbox="allow-same-origin"` (`FRAME_SANDBOX`, set before `srcdoc`, which a test pins). The frame keeps
    the page's origin, which the page needs to drive it (listeners on its window and document, its selection and scroll
    position, all through plain JavaScript on `contentWindow`). Nothing else is granted: no scripts (the policy says so
    too), no top navigation, no forms, no popups, no downloads, no modals, no pointer lock. `allow-same-origin` without
    `allow-scripts` is safe here because nothing in the frame can run: the combination is only dangerous when the framed
    document can remove its own sandbox. The listeners the page registers on the frame's window and document fire as
    on any page (click, keydown, wheel, contextmenu, scroll, selection).
  - **The frame never navigates.** The page cancels every link click itself (see "Focus and keys"). Behind that,
    Chromium refuses a `<meta http-equiv=refresh>` in a frame sandboxed without `allow-scripts`, and the policies cover
    other origins, but neither refuses a navigation to the app's own origin or to `about:` (from the page itself, or
    from a link's default action that the click handler misses: an event it does not see, an SVG `<a>`), and
    `on_navigation` only sees the top-level frame. `create_window` registers a `FrameNavigationStarting` handler
    (WebView2 COM, the same style as the unparseable-URL guard) that cancels every frame navigation except
    `about:srcdoc` (`navigation::cancels_frame_navigation`, unit-tested) and logs each cancellation. Kladde has no other
    frames (the Markdown sanitizer drops `iframe`, Mermaid draws inline SVG), so nothing else needs to pass. The test
    points the frame at `about:blank` and two pages of the app's own origin with `location.assign` and expects the same
    document object afterwards and the guard's log line for each of them; it also adds a `<meta>` refresh and expects
    the document to stay (the guard is not what is asserted there).
  - **The nodes are born in the frame.** The engine's default `h` creates every element with the page's global `document`,
    and an element can start loading the moment an attribute is set (`<img src>`, SVG `<image href>`, media), even
    detached, under the *page's* policy, which allows https images. The engine reads `options.h`, so the viewer passes
    `makeH(frameDocument)` (`documents.ts`, a mirror of the default: text, `#fragment`, `#comment`, `ns`, `className`,
    `style` as text or object, other keys as properties, children through the same function; already made nodes pass
    through, recognized by `nodeType` because a frame's nodes are not instances of the page's `Node`). The frame has to
    be loaded before a render. Nothing else in the engine's render path makes nodes with the page's document: its other
    `document.` uses are tab stops (`experimental`, off), a text node in `renderElements` (text cannot load anything),
    and the XML parsing of the file's parts (`DOMParser`, `application/xml`, which loads nothing). The e2e test counts
    the nodes the page's and the frame's `Document` make during a render: none by the page's. The cleaner (below) works
    on frame nodes, so it tests `nodeType` and not `instanceof Element`.
  - **The cleaner stays as the second layer** (`cleanDocumentNodes`, `css-scan.ts`; it also keeps the DOM small): before
    the nodes are attached to the frame's tree every `<style>` is parsed into a constructable `CSSStyleSheet` (`@import` ignored), its rules are walked
    (CSSOM), `@import` and `@property` rules are dropped and every declaration whose value refers to something other
    than a `data:` address is removed (a tokenizer, not a regular expression, so CSS escapes such as `u\72l(` and
    comments cannot hide an address); the same for `style` attributes and every attribute of every element (the engine
    copies VML colors unchanged into SVG `fill` and `stroke`). Scripts, frames, objects, links, forms and media
    elements, event handler attributes and every address attribute that is not a link's `href` go too. `:host` rules are
    dropped as before, although the frame has no host. The guarantee does not rest on the cleaner any more.
  - **Test hook:** with an isolated profile and `KLADDE_DOCUMENT_NO_CLEAN=1`, the viewer skips the cleaner
    (`document_no_clean` in `lib.rs`, asked once per viewer; `no_clean_for` is unit-tested to need the isolated
    profile, so a stray variable can never switch the cleaner off in a normal installation). The e2e test renders a
    document that tries every known way out (testing.md) that way and listens for any connection.
  - What the checks cover (`document.test.mjs`): with the cleaner on, the per-way listeners (font-name injection,
    `image-set(var())` through a font name and a VML style, VML fill and stroke, a linked picture) and the computed
    styles; with it off, twelve CSS ways (`url()`, `image-set()` also through `var()`, `border-image`,
    `list-style-image`, `cursor`, `mask`, `filter`, `clip-path`, `shape-outside`, `content`, `@font-face`), SVG paint
    attributes and a linked SVG `<image>`, a linked `<img>`, and 25 kinds of element put into the live frame (`img`,
    `srcset`, `picture`, `link`s for styles, preload, icon, preconnect and dns-prefetch, nested frames, `object`,
    `embed`, `video`/`audio` with a poster, SVG `image`/`use`/`fill`, `input type=image`, `table background`, a `style`
    attribute, `@import` as the first rule of a style of its own (as a URL and as a string), `a ping` (really clicked), a
    form submission and a `<meta>` refresh; the icon and the refresh cannot fetch in any frame and are kept as
    tripwires). A control frame without a policy of its own gets the same material and must fetch every item of
    `LIVE_WITHOUT_POLICY` (24 ways: everything that is live under the page's policy alone), so the listeners can see a
    leak. The rest of the material (`image-set()` with a string, `filter`, `@font-face`, the linked `img` and `svgImage`,
    media, `use`, `object`, `embed`) is not fetched even then, and is only attempted. The test was also run once with `img-src https: http:` added to the
    frame's policy, and fails with the listeners it names (checked by hand, not kept).
  - **Gaps that only the cleaner holds: connections and lookups, not requests.** The policy stops every *request* of
    the kinds above. Two things it cannot stop, found by the cleaner-off test:
    - *A nested frame opens a connection.* WebView2 opens a TCP connection when a frame starts to navigate, before any
      policy check (the frame's and the page's own were both tried, also `frame-src 'none'`) and before the frame guard
      cancels the navigation. No HTTP request is sent (a plain HTTP listener saw only the connection), but for `https:`
      the connection starts a TLS handshake that names the host. The test lists it as tolerated and asserts that the
      guard cancelled the navigation.
    - *Resource hints.* No CSP governs `rel=preconnect` and `rel=dns-prefetch` (`elPreconnect` is tolerated by the test if
      it connects; a lookup of an IP address cannot be observed, so the `x-dns-prefetch-control: off` meta that the frame
      and `index.html` carry is asserted instead). Chromium also preconnects when the user presses a link, which is the
      user's own act (the click opens that address anyway).

    Nothing a document can do makes the engine emit a frame or a `<link>` (`renderAltChunks: false`, no such
    elements in the engine's output), and the cleaner removes every `iframe`, `frame`, `object`, `embed` and `link`, so
    these are held by the cleaner and the engine, not by construction: "a document cannot make a network *request*" is
    what the frame guarantees.
- **Layout and zoom:** pages have the document's own size (A4 is 794 px). They are shown at their size, or shrunk to the
  width of the window (fit to width, never enlarged); Kladde's zoom (keys, `Ctrl`+wheel, the same `ui.zoom` as the font
  size) scales them on top, by the same proportion as the font size. Done with the CSS `zoom` of the host element inside
  the frame; the scroll position scales with it (`overflow-anchor: none`, set by hand). The pages' width is measured
  when the frame has a layout: a render that finishes while another tab is shown (a reload, or the first render of a
  background tab) has none, every width reads 0, so scale, zoom and place stay as they were and the measurement waits
  for the tab to be shown again (the frame window's `resize` and a `ResizeObserver` on the frame element say so). The
  place is kept in px at scale 1 across a measurement, so it is not scaled twice, and the scroll events of a frame
  that comes back from `display: none` do not overwrite it while it is put back (`settling`).
- **The frame scrolls itself.** The iframe fills the pane and its own document is the scroller (desk background
  `--bg-alt`, the app's scrollbar style, pages centered, horizontal scroll when wider), instead of a frame as tall as its
  content inside a scroll pane of the page. Why: keyboard scrolling (arrows, PageUp/PageDown, Home/End, Space) is the
  browser's own and works with the focus in the document without any forwarding, nothing has to measure the
  document's height across the boundary (a reload would have to resize the frame), and the frame clips whatever the
  document positions (`position: fixed` or absolute shapes, which used to need `contain: paint` on the stage) to its box.
  `data-removed` and `data-scale`, the hooks the tests read, are on the iframe element.
- **Theme:** the overrides use the app's variables (`--paper`, `--paper-text`, `--paper-insert`, `--paper-delete`, and
  `--bg-alt`, `--fg-dim` for the desk and scrollbars). Custom properties do not inherit into an iframe, so the viewer
  copies their computed values onto the frame's root element (`FRAME_VARIABLES`, `syncTheme`) when the frame loads and on
  every `kladde-theme` event, which `applyTheme` (flavor, accent, system mode) and `setUserTheme` (a live-edited
  `theme.css`) dispatch. The host's font defaults (Calibri, Carlito, Segoe UI, 11 pt) are the frame's own CSS.
- **Focus and keys:** the viewer takes the focus (the iframe element and its window) when its tab becomes active, after a
  palette or dialog closed (`workspace.registerDocument`, `refocusDocument`, called by the palette, the dialogs, the
  Windows registration dialog and the key capture dialog) and after an error is shown, never while one of them or a
  context menu is open (the focus moving into the frame blurs the page's window, which closes a menu: `menuOpen()` of
  `ContextMenu.svelte`), so PageDown and the arrows scroll without a click. Events do not leave a frame, so the page's window listeners
  (`App.svelte`: shortcuts, zoom, mouse buttons) never see what happens inside it. The viewer bridges them from the
  frame's window by dispatching a **copy of the event on the iframe element** in the page (`forward`, with
  `keyboardInit`/`wheelInit`/`mouseInit` carrying the fields over and moving pointer coordinates by the frame's box):
  the same capture handlers run as for any other target, including their "not while a dialog is open" rule, and when one
  of them cancels the copy the original is cancelled too. Forwarded: every `keydown` (shortcuts such as Ctrl+W,
  Ctrl+Tab, Ctrl+Shift+P, Ctrl+S, F5, the zoom keys), `Ctrl`+wheel (zoom; the pointer may be over the document) and the
  mouse's back and forward buttons. Plain wheel and keys the page does not handle are the frame's own (scrolling).
  `Ctrl+A` selects the document only (the pages, not the desk; handled in the frame after the page declined the key);
  `Ctrl+C` is the native copy of the frame's selection. Links are found from the click's target with `closest("a")`
  (the frame's elements belong to another realm, so no `instanceof`), the click is always cancelled, and it goes
  through `workspace.openHref` with the file's folder as `baseDir` (http, https, mailto; `#bookmarks` scroll the
  frame). The page's context menu handler never sees an event of the frame, which has its own: the native menu is
  always cancelled, an own menu with *Copy* shows only while text is selected, at the pointer's place in the window (the
  frame's coordinates plus the frame's box); a pointer press inside the frame closes it (the menu's own close on
  `pointerdown` does not see it).
- **Comments:** the engine registers the ranges of comments in `CSS.highlights` under `docx-comments`, on the page's
  global. They belong in the frame, where their nodes are: the viewer takes the highlight out of the page's registry right
  after rendering (in a queue, so two document tabs rendering at once cannot take each other's) and registers it in the
  frame window's registry; the registries are cleared on destroy and the frame goes with the tab. (The engine ships no
  `::highlight()` style, so nothing is painted today; the registry entry is what is kept equal to before.)
- **Scroll position** is kept in the tab's runtime entry (`setDocumentScroll`), so it survives tab switches (the viewer is
  kept alive while hidden, so a document is not rendered again on every visit; a hidden tab has no layout, hence the
  explicit save and restore), reloads and the session.
- **Reloading:** `checkExternalChanges` notices a new mtime (the active tab every two seconds while the window has
  the focus, every tab when it gets the focus) and bumps `tab.revision`; F5 does too. The viewer waits 300 ms, reads again and
  swaps the new nodes in at once, so the old rendering stays until the new one is complete. A frame whose document the
  browser threw away (an iframe moved in the page's DOM loads its `srcdoc` again, empty) is rendered again the same way,
  keeping place and zoom; `App.svelte` lists the shown document views in the order they were first shown, not the tab
  order, so dragging tabs does not move frames. A tab closed before its frame loaded releases whatever waits for it
  (`frameReady` resolves false), and a frame that has not loaded after 10 s shows "The viewer could not start." instead of
  "Loading…". Coming back to a hidden tab restores the place in a loop that belongs to that activation (an earlier
  one stops, only the latest ends the suppression of the scroll events) and ends as soon as the user's wheel, key or
  pointer input arrives in the frame. A file that is being saved
  (Word writes in steps or replaces the file: a sharing violation, a missing file, a truncated ZIP) is read again after
  0.3, 0.6, 1.2 and 2.4 s with the old rendering still shown; only then an error appears. On the first read only a
  sharing violation is retried.
- **Status bar:** "Word document (read-only)", the page count and the size. The page count is the file's own
  (`docProps/app.xml`, `Pages`, which Word writes on save; `pageCountOf` accepts a whole number from 1 to 100000);
  without one, none is shown. The number of rendered `section.docx` boxes is not a page count: the viewer breaks pages only
  at explicit page breaks and sections (`ignoreLastRenderedPageBreak`), so a long text without them is one tall box.
- Not part of it: finding text in a document, printing, `.doc`, `.docm`, `.dotx`, `.odt`, registering Kladde as a `.docx`
  handler.

### Theming

- `src/themes.css` holds the four Catppuccin flavors (official palette), the 14 accents and the role variables built
  from them (`--bg`, `--fg`, `--accent`, `--tok-*`, `--diff-*`, `--lt-*`, …). `theme.ts` resolves the flavor
  (`theme`, `themeLight`/`themeDark` for `system`, `accent`), sets `data-theme`/`data-accent` on the root, sets the
  native title bar light/dark and loads the user's `theme.css` last (before the window is shown, so there is no
  flash).
- Flavor and accent selectors use `:where()`, so a plain `:root { … }` in `theme.css` overrides them. Keep it.
- Latte is the only light flavor (`isLight`). `--accent-fg` must stay readable (4.5:1) on every flavor/accent
  combination — `tests/e2e/theme.test.mjs` checks all 56.
- New colored UI needs a role variable in `themes.css`, an entry in `THEME_VARIABLES` (it generates the `theme.css`
  template) and a row in the theming table of [settings.md](settings.md#themes). Mermaid reads the variables and redraws on the `kladde-theme`
  event.

### Windows integration and updates

- `integration.rs` writes, per user and under a registry root passed in: ProgID `Kladde.Document`,
  `Software\Kladde\Capabilities` (file associations per group), `RegisteredApplications`, `OpenWithProgids` per
  extension and for `*`, and optionally the "Edit with Kladde" context menu. Then it notifies the shell and opens
  `ms-settings:defaultapps?registeredAppUser=Kladde`. A registration with another exe path is refreshed silently at
  start. `--unregister-integration` (run by the NSIS uninstaller, not during updates) removes everything; the
  dismissal of the start-up offer is a marker file, not a setting.
- `update.rs` wraps tauri-plugin-updater (`update_check`, `update_install`); the page never calls the plugin. The
  automatic check runs 5 s after start and then every 6 h while the app is open (timer in `updates.svelte.ts`,
  period from `update_status`), skipped when a check completed less than an hour ago (marker file
  `last-update-check`, also written by manual checks; a timestamp in the future counts as due). A version
  dismissed with **Later** is not announced again by the automatic checks until the next start, a newer one is.
  The settings page header shows the version, **Check now** and the time of the marker (`update_status`). Checks go
  against `releases/latest/download/latest.json` (pre-releases are never offered). An exe with `uninstall.exe` next to it is
  the installed version (that is how the NSIS installer lays it out) and can update in place (passive mode, the
  installer relaunches Kladde); otherwise it is portable and gets a "Download" button. The session is saved before
  installing.
- **Without WebView2** (`webview2_available` in `lib.rs`): the window cannot be created, and Tauri's error ended the
  process without a word (a release build has no console), so the portable exe seemed to do nothing. Kladde checks
  `tauri::webview_version()` before anything starts and shows a message box that names the WebView2 Runtime and
  offers to open Microsoft's download page; an isolated profile writes the message to stderr instead and exits with
  code 1 (`robustness.test.mjs` points `WEBVIEW2_BROWSER_EXECUTABLE_FOLDER` at an empty folder). The installer
  installs WebView2 itself (Tauri's default bootstrapper); Windows 11 ships it.

### MDZip archives (`.mdz`)

An archive is a **text tab** whose `path` is the ZIP file and whose `archiveEntry` names the document in it (issue #46).
That one field decides everything: such a tab never goes through `readFile` and `writeFile`, whatever its file is
called (a renamed archive keeps the field), and a tab without it is an ordinary file, also when its name ends in
`.mdz` ("Open as text"). It is saved with the session and travels in `MovedTab.tab`. As a last line, `write_file` in
Rust refuses to write text over an existing `.mdz` that is a ZIP.

**Reading.** `openPath` sends `.mdz` to `openArchive` before the large file check. `mdz::open` checks the size of the
file, reads it once and parses it from the bytes, never from the path: a link that leaves the archive then has nothing to
resolve to. The rules of the format (names from the central directory as UTF-8, no invalid or double names, no
encryption, methods 0 and 8, the entry point) are the crate's; `mdz.rs` adds Kladde's limits, which hold against the
bytes really inflated, and what the crate lets pass. What is refused becomes a notice with "Open as text".

**Images** reach the page as one binary answer per rendering (`mdz_assets`), resolved in Rust, and become `blob:` URLs in
`ArchiveImages`, one object per tab. The URLs are released when the archive changes and when the tab closes. Drawing is
synchronous, so an unknown image is drawn empty and `changed` draws again. For a note in an archive the sanitizer hook
in `markdown.ts` (`confineToArchive`) removes every other attribute that loads something: the page's asset protocol
can show files of the disk, and the note may come from anywhere. Web images (https) load as in every Markdown file.
SVG is only shown through `<img>`, where it runs no scripts.

**Writing.** Every write (save, paste, remove unused) goes through `modify` in `mdz.rs`: under a lock per archive it
reads the archive that is on the disk now, replaces only its own entries (the others are copied as stored, without
packing them again), reads the result back and compares it with the original (`verify`), looks once more whether the file
is still the one it read, and swaps it in with `write_safely`. So a kill leaves the old or the new archive, and
`finish_interrupted_save` finishes the swap at the next start; an error leaves the original.

- **What the tab knows** (`mtime`, `size`) and what another program did: a save passes the states it accepts
  (`expected`: the known one and one the user chose to replace), and any other makes it fail with `changed`, which asks. A
  paste does not ask, since it takes nothing away. Each write answers with the state it started from and the one it left
  (`before`, `after`); the tab follows to `after` only when `before` was the state it knew (`followWrite`), so a change
  from before the paste is still found by the next check. The page sends the writes of a tab one after the other
  (`archiveWrite`) so that these answers arrive in order.
- **Paste:** the image is in the archive on the disk before its link is in the text. A kill in between leaves an unused
  image, never a link to nothing.
- **Save As** writes the new file first and changes `path` and `archiveEntry` only when that worked.
- **An archive that is gone** is not simply written again like a text file: its images are gone with it, so a save asks.
- **Restore:** unsaved text comes back even if the archive is missing or cannot be read. When the archive no longer has
  the document, the tab keeps the old name, and a save puts the text beside what is there.

Older versions of Kladde do not know `archiveEntry` and would take the tab for a binary text file.

## Bundle and size policy

- The main bundle (~845 kB, ~280 kB gzip) contains CodeMirror, markdown-it, DOMPurify and the UI. Everything big
  is a **dynamic import** that loads on first use: the settings page, language grammars, `@codemirror/merge`, `@codemirror/lint` and
  grammar checking, Prettier and its plugins, sql-formatter, Mermaid (many chunks, up to ~1.5 MB for elk), KaTeX, the
  document viewer with docx-preview and JSZip (~180 kB, ~54 kB gzip together). Never import these statically.
- Measured with the document viewer added (`npm run build`): the JavaScript loaded at startup (the entry chunk and the
  chunks it imports) went from 736.96 kB to 741.09 kB (+4.1 kB, +0.6 %: the tab kind, routing and status bar code; Rollup
  also moved shared modules into a chunk named `dist-*`, which the entry imports), its gzip size stays at ~250 kB, the CSS
  grew by 0.08 kB. `docx-preview-*.js` (171 kB) and `DocumentView-*.js` (9.5 kB) are only fetched when a document tab is
  first shown.
- Fonts (JetBrains Mono, Inter) are bundled via Fontsource; an installed copy is preferred. KaTeX ships woff2 only
  (a Vite plugin strips woff/ttf).
- Release artifacts (v0.1.0): installer ~5 MB, portable exe ~8 MB (assets are embedded and compressed).

## Security and Tauri configuration

- A Markdown file is untrusted input: with `html: true` it can contain a `<form action="https://…">`, and clicking its
  button would replace the whole window with that page (unsaved edits are only as safe as the last backup). Three
  layers keep that from happening, each sufficient for the form case: the sanitizer drops the elements (forms and
  their controls, and `map`/`area`: an image map's `<area href>` navigates past the click handler, which only knows
  `<a>`; with `href=""` or `/` it even reloaded Kladde), the CSP's `form-action 'none'` (a directive that does not
  fall back to `default-src`) refuses the submission, and the navigation guard cancels any navigation but the
  first load of Kladde's own page. Mermaid's SVG does not pass our sanitizer (Mermaid runs DOMPurify with its own
  defaults, which keep a form in a label, and a diagram's init directive may change them), so `stripActive`
  (`markdown.ts`) removes the same elements from it before it is inserted; `<style>` has to stay there.
- CSP in `tauri.conf.json`: scripts `'self'`, styles `'self' 'unsafe-inline'` (CodeMirror injects styles;
  `dangerousDisableAssetCspModification: ["style-src"]` keeps Tauri from adding hashes that would disable
  `unsafe-inline`), images from `asset:`/https/data. HTTP requests to arbitrary servers are therefore done in Rust
  (LanguageTool), not in the page.
- `form-action 'none'` and `base-uri 'none'` are set explicitly: neither falls back to `default-src`.
- The asset protocol scope is one glob per image extension (`**/*.png`, …: the image tab's types from
  `IMAGE_EXTENSIONS` plus `svg`; `tests/unit/security-config.test.mjs` keeps the two lists equal), so images load from
  anywhere but nothing else does. Tauri matches scope globs case-insensitively (the `glob` crate's default options), so
  `PHOTO.PNG` loads too; `tests/e2e/navigation.test.mjs` pins that. Why it matters: the protocol takes the content type
  from the file's content first and falls back to *HTML* for an unknown extension, so with the old `**` scope an HTML
  file named `x.pdf` was served as a live page without a CSP. What the scope cannot do: a file named `x.png` whose
  content is HTML is still sniffed as `text/html`, and an uppercase `.SVG` is answered as `text/html` too (so it does
  not render in the preview either). Such a response is harmless as an `<img>`; the navigation guard below is what
  keeps it from ever being a page.
- **Navigation guard** (`navigation.rs`, wired in `create_window` for every window, each with a `Guard` of its own): a webview may only be at Kladde's own
  origin: `http://tauri.localhost` (what Tauri serves on Windows), `tauri://localhost` on other platforms, and the Vite
  dev server (`devUrl`) only in a `tauri dev` build (`cfg!(dev)`; a `--debug` build is not one). `on_navigation` cancels
  everything else, and the own origin is allowed **once** (`navigation::Guard`): Kladde never navigates itself, and
  Tauri answers every unknown path of its origin with `index.html`, so `href=""`, `/` or `other.md` would start the
  app again and lose the edits since the last backup. Only a dev build may reload (Vite does). Tauri also *allows* every
  URI the `url` crate cannot parse, without asking the callback, and WebView2 still navigates to some of them
  (`http://xn--a.invalid/`, an invalid IDNA label: error page, or the attacker's page when the name resolves). So
  `create_window` registers a second raw `NavigationStarting` handler (WebView2 COM, `webview2-com`, registered
  after Tauri's so it runs after it) that cancels whatever `Url::parse` rejects (`cancels_unparseable`); it only ever
  cancels, the decision for everything else stays in `navigation.rs`. `http`, `https` and `mailto` targets are handed to the system with the opener crate's `open_url`
  (the same rules as `workspace.openHref`: nothing else is ever opened; the hosts of Tauri's own protocols,
  `tauri.localhost`, `asset.localhost` and `ipc.localhost`, never); `file:`, `javascript:`, `data:`, `blob:`, `asset:`,
  `about:` and unknown schemes are dropped. `on_new_window` (`target=_blank`, `window.open`, a middle click) always
  answers *Deny*, with the same hand-over for web links. It is done in Rust and not by an event to the page: it needs no
  frontend that may itself be the confused party, works before the page has loaded, and the rules are plain unit
  tests (`classify_navigation`, `classify_new_window`). An isolated profile does not register the opener plugin: the
  URL goes into `KLADDE_OPEN_URL_LOG` instead, like for links the page opens, and is dropped (stderr only) when the
  variable is not set, so a test can never open the real browser or mail program. A reload is a navigation to the
  own origin and is cancelled like any other later one (F5 is swallowed and the native menu is gone, see below).
  A third handler, `FrameNavigationStarting` (`cancel_frame_navigations`), covers the frames inside the page: `on_navigation`
  only sees the top-level frame. It cancels everything but `about:srcdoc`, the document viewer's frame
  (`cancels_frame_navigation`), and logs `[navigation] cancelled frame navigation to <uri>`.
- A cancelled navigation's request may still reach the server (WebView2 reports `NavigationStarting` after the request
  was prepared; a form post is already on its way), so the guard is the last line, the sanitizer and the CSP the first.
- **Context menu**: WebView2's native menu depends on the target. On text you can type into it is Cut/Copy/Paste and
  spelling; anywhere else it is the page menu with Back, Forward, Refresh, Save as, Print and "Open link in new window",
  which would reload Kladde or navigate it. `App.svelte` therefore prevents `contextmenu` everywhere except on editable
  text (`keepsNativeMenu` in `native-menu.ts`: contenteditable such as CodeMirror, and enabled, writable text inputs and
  textareas). Selected text elsewhere (preview, read-only parts of the compare view) gets a small menu of our own with
  Copy (the existing `ContextMenu`); Ctrl+C works as before. In CodeMirror (the gutter, a read-only editor) the text
  comes from the editor's selection (`selectedText` in `native-menu.ts`), not from the page's, which only covers the
  rendered lines: "select all" in a long file would otherwise copy a screenful. The Copy puts plain text on the
  clipboard (the native one also had HTML). The large file view draws its own selection and has `user-select: none`,
  so it gets no menu (Ctrl+C works; it never had Copy in the native menu either). The tab bar keeps its own menu. Not verified, because tests
  cannot open native menus: that the native menu of an editable field has no navigation entries (it has none in the
  WebView2 versions we know).
- Documents are untrusted content under a CSP that allows https images: see "Document tabs" for how the viewer keeps
  them from fetching anything (a frame with a policy of its own, sandboxed, whose navigations the **frame guard**
  cancels). The page's CSP needed no change (`img-src` and `font-src` already allow `data:`; no `blob:`).
- Capabilities (`capabilities/default.json`) grant window show/focus/title/destroy/theme, dialogs, opener, to the
  main window and the windows a moved tab opens (`main`, `w-*`): the same permissions for all, nothing new.
- Tauri's `dragDropEnabled: true` delivers file drops but disables HTML5 drag and drop in the page: tab reordering
  uses pointer events instead.
- A window starts hidden (`visible: false`) and is shown after the first render; the window-state plugin restores
  size/position of the main window but not visibility (the other windows: `windows.json`). At a start with several
  windows the main one gets the focus, after the last of them has shown itself.
