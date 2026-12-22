# Testing

## Overview

| Command | What it covers | Needs |
|---|---|---|
| `npm run check` | svelte-check (types of all `.ts`/`.svelte`) | — |
| `npm run test:unit` | Node's test runner on `tests/unit/*.test.mjs`: formatters, keys/presets, the Markdown detector for pasted text (corpus of positives and negatives) and the Save As file name, grammar text side, themes, settings metadata, update manifest, last-check time format, link finding and heading anchors, the pure part of Live Preview (hidden, styled and drawn ranges for a Markdown document, by cursor, selection and visible range; which text is a formula or a diagram block, checked against markdown-it), strikethrough with one or two tildes in both Markdown parsers, the images of MDZip archives (what is asked for, released blob URLs, addresses that may load) and the image addresses of a note, the CSP and the asset scope in `tauri.conf.json`, the document viewer's pure parts (container signatures, zoom and fit, the frame's policy, sandbox and starting document, the copies of keyboard, wheel and mouse events, the CSS scan for addresses in declarations, escapes included) | — |
| `cd src-tauri && cargo test` | several windows (session files and labels, a tab in two sessions restored once, one window per file, pruning only on what all windows hold, the hand-over of a tab, quitting, places on a monitor), the Recycle Bin module (the test hooks' gating, which locations can have a bin, the test folder's recycle and restore, nothing overwritten, the bin's metadata cleanup), MDZip archives (every refusal, the limits, what a save keeps byte for byte, links that leave the archive, unused images, extraction), file I/O and encodings (binary and lossy flags), safe saving (the leftovers of a killed save in each state, a failed swap, a symlink; a writer killed 60 times inside `write_safely` must leave a complete old or new file after `finish_interrupted_save`, with no `.kladde-old`), renaming a file (`rename_in_folder`: nothing replaced in any letter case, case-only, invalid names, a missing source, a held file, odd names), what a save refuses and how it says so (the read-only attribute, an ACL that denies writing, a file held like Word holds it, a full disk through `write_safely_with`: the original intact, no leftovers; a folder that only allows changing files is saved in place with hidden and system kept), paths that reach the file system as they read (`fs_path`: trailing dot and space, `nul`, `con.txt`; long paths with Unicode and emoji; `\\localhost\C$` when the admin share is there), BOM-less UTF-16, BOMs kept, mixed line endings, legacy encodings that do not round-trip (lossy) and random bytes that open editable saving unchanged, atomic writes of Kladde's own files (a writer killed 30 times must leave the old or the new file), large viewer (index, search, piece table, editing, streaming save, journal), LanguageTool client (local socket), local LanguageTool (hash check, download, atomic install, version cleanup, routing, idle stop, start/stop/crash of a stand-in process, job object), registry code (throwaway key), updater helpers, the URL classification of the navigation guard and the frame guard's decision (`about:srcdoc` only), the isolated-profile check of the document cleaner hook, the size limit of the document reader | Rust |
| `npm run test:e2e` | the real app through the DevTools protocol: `tests/e2e/*.test.mjs` | `npx tauri build --debug --no-bundle` first |

Run all four before merging anything. For e2e prefer `node --test --test-concurrency=1 "tests/e2e/*.test.mjs"`:
one app at a time is slower but much more stable.

Unit tests import TypeScript sources directly (`node --experimental-strip-types` semantics): modules they load must
import each other with the `.ts` extension, and must not use TypeScript-only runtime syntax (enums, parameter
properties). `tsconfig.json` has `allowImportingTsExtensions` for that.

## The e2e harness (`tests/e2e/kladde.mjs`)

`launch({ port, profile, files, env })` starts `src-tauri/target/debug/kladde.exe` with:

- `KLADDE_DATA_DIR=<profile>/data`: isolated settings, session, backups (and no single-instance hand-off);
- `KLADDE_DEVTOOLS_PORT=<port>`: Kladde itself passes `--remote-debugging-port` to WebView2 (and puts the WebView2
  profile into `<profile>/data/webview`). WebView2's own variables (`WEBVIEW2_USER_DATA_FOLDER`,
  `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS`) are not honored on the GitHub runner, so the harness drops inherited
  `WEBVIEW2_*` variables and does not use them.

A test instance never shows up on the desktop: every window, also one a moved tab opens, is created unfocused and
unfocusable, without taskbar button, and moved far off screen (`create_window` and `show_in_background` in
`lib.rs`, the one place that makes windows); the browser
arguments keep an off-screen page rendering (no occlusion detection, no background throttling). Nothing raises or
focuses a window of an isolated profile (`windows::raise`), and the place a new window would get is only kept as a
number (`window_list`). Never work around
this when running tests, and never start `kladde.exe` by hand without `KLADDE_DATA_DIR`.

`launch()` waits for a free DevTools port (a dying WebView2 keeps serving the old page for a moment), then for
`document.documentElement.dataset.ready`, which the app sets when startup is over (session restored, command-line
files opened); acting earlier races with the restore. A start that fails is cleaned up (process killed, socket
closed) and reports the app's stderr.

It connects over CDP and returns helpers: `key("Ctrl+Shift+P")`, `type(text)`, `eval(expr)`, `waitFor(expr)`,
`state()` (tabs, active, dirty, editor text, dialog, notice), `wheel`, `click` (DOM `click()`; real mouse input goes through `app.cdp.send("Input.dispatchMouseEvent", …)`, see `links.test.mjs`), `screenshot(path, {width,height})`,
`close()` (like closing the window → hot exit) and `kill()` (like a crash). A profile survives `kill`/`close`, so
relaunching with the same `profile` tests restore. `tempProfile()`, `writeFixture()`, `removeProfile()` help with
folders.

**Several windows** (`windows.test.mjs`). All windows of an instance are pages of the same DevTools port. `app` is
the main window; `app.window("w-1")` waits until that window exists and its startup is over and returns the same
helpers for it (`key`, `type`, `eval`, `waitFor`, `state`, `click`, `cdp`). `app.windows()` lists the windows that
exist, `app.labels()` asks Rust (`window_list`, so a closed window is gone at once), `app.waitForWindows([...])`
waits for exactly these, and `app.closeWindow(label)` asks a window to close like its title bar button does (command
`test_close_window`, refused outside an isolated profile). `close()` asks the main window that way when there are
several windows: `taskkill` asks only one window, the first it finds. Where a dragged tab is let go comes from the
page, not from the pointer: `window.__kladdeDropHint = { label: "w-1" }` (over that window) or `{ x, y }` (a point
outside every window), set before the mouse is released; an isolated profile never reads the real pointer
(`drop_target`). `profileState()` lists the `window-<n>.json` files too.

When `waitFor` times out, its message carries `app.diagnostics()`: what the profile held when the previous app of
that profile was killed or closed and what it holds now (`profileState()`: the tabs `session.json` lists, with
`hasBackup`, and the backup files, with a large journal's `addedLen`), errors the page logged to its console (the
harness enables `Runtime` for that) and the tail of the app's stderr. A restore that came back without the edits
thus shows whether they were on disk at the crash, and whether the session named them.

Rules:

- Never send input to the desktop (no SendKeys, no real mouse); the harness only talks to Kladde's page.
- Never touch the normal profile `%APPDATA%\io.github.lukasdoubleu.kladde`.
- Each test file uses its **own DevTools ports** (table below). Use a new port for every launch inside a file:
  reusing a port right after `kill()` can connect to the dying WebView and hang.

| File | Ports |
|---|---|
| smoke | 9340 |
| compare | 9371–9373 |
| format | 9343, 9363–9365 |
| empty-hint | 9492–9495 (9492 is reused once) |
| document | 9427–9440, 9445–9447, 9449–9451, 9472 |
| grammar | 9387–9389 |
| binary-save | 9413–9419 (one app at a time; every port is reused once or twice) |
| hot-exit | 9344, 9354–9358, 9380, 9390, 9400–9404, 9478–9479 |
| integration | 9347 |
| keys | 9350–9351, 9384–9386 |
| links | 9405–9412 |
| live-preview | 9468–9470 |
| live-math | 9471 |
| markdown-paste | 9452–9458, 9480–9481 |
| mdz | 9530–9544 (one app at a time; a port is reused for the restarts of its profile); 9545–9549 are kept for it |
| navigation | 9420–9426, 9441–9444 |
| languagetool-local | 9369–9370, 9374–9375, 9377–9379 |
| large | 9345, 9391–9393, 9397–9399, 9459–9460, 9473–9477 (the editing tests reuse earlier ports one app at a time) |
| preview | 9346, 9376, 9508 |
| recycle | 9461–9467 (one app at a time; 9461–9463 are reused) |
| rename | 9500–9507 (one app at a time; the ports are reused) |
| robustness | 9483–9489, 9550 (the WebView2 test starts no DevTools port) |
| settings | 9352–9353 |
| theme | 9348, 9381–9383 |
| update | 9349, 9359–9362, 9366–9368, 9394–9396 |
| windows | 9510–9521 (one app at a time; a port is reused for the restarts of its profile); 9522–9529 are kept for it |
| `scripts/screenshots.mjs` (not a test) | 9490–9491 |

Free for new files: 9551 and up (9448, 9482, 9496–9499 and 9509 are free) (9380 and 9390 are taken by hot-exit now).

## Environment variables

| Variable | Effect (only together with `KLADDE_DATA_DIR` where noted) |
|---|---|
| `KLADDE_DATA_DIR` | Isolated profile: data and config folder, no single instance, registry writes go to a test key, no automatic update check |
| `KLADDE_DEVTOOLS_PORT` | Passes `--remote-debugging-port=<port>` to WebView2 (isolated profile only; never in a normal run: an open debugging port would let any local program drive the editor) |
| `KLADDE_TEST_KEY` | Name of the registry test key `HKCU\Software\KladdeTest\<key>` used by an isolated profile |
| `KLADDE_TEST_OFFER=1` | Shows the default-editor offer in an isolated profile |
| `KLADDE_UPDATE_URL` | Update manifest URL (isolated profile only); tests serve a fake `latest.json` |
| `KLADDE_UPDATE_PERIOD_SECS` | Period of the automatic check of a running app in seconds, and no one-hour throttle (isolated profile only); the real period is 6 h |
| `KLADDE_LT_DOWNLOADS` | JSON `{"languagetool": {url, sha256, size}, "java": {…}}` replacing the pinned downloads of the local LanguageTool (isolated profile only); tests serve small zips |
| `KLADDE_LT_COMMAND` | JSON array `[program, args…]` started instead of Java for the local LanguageTool; Kladde appends `--port <n>` (isolated profile only) |
| `KLADDE_LT_IDLE_SECS` | Idle time in seconds after which the local LanguageTool stops, instead of 15 minutes (isolated profile only) |
| `KLADDE_SESSION_DELAY_MS` | Waits this many ms before every write of `session.json` (isolated profile only); with the old write order it holds the session back after the backups, so a test can kill Kladde inside that window |
| `KLADDE_BACKUP_DELAY_MS` | Waits this many ms before every write of a text backup (isolated profile only); the window between the session naming a tab and its backup being written |
| `KLADDE_OPEN_URL_LOG` | File that receives every external link (http, https, mailto) one URL per line, instead of the browser starting (isolated profile only); tests assert the URL that would have been opened. "Open in default app" of the document viewer logs the file's path here instead of starting Word |
| `KLADDE_DOCUMENT_NO_CLEAN` | `1` makes the document viewer skip its cleaning of the rendered document (isolated profile only; any other value or a normal profile is ignored), so a test can prove that the viewer's frame alone keeps a document from the network |
| `KLADDE_RECYCLE_DIR` | Folder that receives the files "Move to Recycle Bin" moves, instead of the real Recycle Bin (isolated profile only; an isolated profile without it refuses to recycle, so a test can never reach the real bin). The harness sets it to `<profile>/recycle` for every app. Restore moves the file back out of it |
| `KLADDE_RECYCLE_REFUSE` | `1` makes every recycle fail like a location without a Recycle Bin (isolated profile only) |
| `KLADDE_TEST_DISK_FREE` | Bytes of free space that saving a user's file sees (isolated profile only): the temporary file fails like on a full disk after that many bytes, writing in place cannot grow the file by more |
| `KLADDE_STAT_DELAY_MS` | Waits this many ms in every change check of the open tabs (`stat_files`, isolated profile only), like a network share whose server is gone |
| `KLADDE_E2E_START_TIMEOUT` | Harness: how long to wait for the app to come up (ms, default 20000; CI uses 90000) |

## Pitfalls we hit (and how the harness handles them)

- **Focus:** Kladde checks for external file changes only while its window has focus. The harness enables
  `Emulation.setFocusEmulationEnabled`, so tests do not depend on which window is in front.
- **Command palette:** it opens asynchronously; `key("Ctrl+Shift+P")`/`key("F1")` wait until the picker input has
  focus, otherwise typed text lands in the editor.
- **Text input:** `type()` uses `Input.insertText`, which fires `input` but no key events; CodeMirror's search panel
  only commits on key events, so search highlighting may not update from `type()` alone.
- **Clicks:** tabs react to pointer events; synthetic `PointerEvent`s have no active pointer, so
  `setPointerCapture` throws (guarded by `lib/pointer.ts`). Prefer CDP mouse events (`Input.dispatchMouseEvent`)
  for real clicks.
- **Pointer capture in a background window:** a tab holds the pointer while it is dragged, but a window that is not
  in front loses the capture with the first move (`lostpointercapture`, no `pointercancel`), and the moves then go
  to whatever is under the pointer. The tab bar therefore follows a drag with listeners on the window, and frames
  (the document viewer) ignore the pointer meanwhile (`html.tab-drag`), or a move over one would end in the frame.
  That also keeps a drag alive for a user whose capture is taken away; `windows.test.mjs` drags with CDP mouse events.
- **Events of another window:** a page's global `listen` also receives what Rust emits to one other window
  (`emit_to`). Listen with `thisWindow.listen` for anything addressed to a window, or a test with two windows sees
  every tab handed over twice.
- **CodeMirror renders only visible lines:** `state().text` is the rendered part; scroll (`Ctrl+End`) to read more.
- **Registry:** tests must never write real association keys (`HKCU\Software\Classes`, `RegisteredApplications`,
  `HKCU\Software\Kladde`). The isolated profile and `cargo test` use `HKCU\Software\KladdeTest\…` and delete it.
  An early bug built `HKCU\SoftwareKladdeTest…` (missing backslash); `target_for` now has a unit test.
- **Updates:** `update_install` refuses to run in an isolated profile; tests never download an installer.
- **LanguageTool:** e2e tests run a fake server in the test; never point tests at the public API. The local
  LanguageTool is tested with the overrides above, never with the real 300 MB downloads (CI must not fetch them):
  `languagetool-local.test.mjs` serves two small zips (`zip.mjs` writes them) and starts `fake-languagetool.mjs`
  (a Node script with the LanguageTool API, `fake-lt.mjs` is the matching logic it shares with `grammar.test.mjs`)
  in place of Java. It covers: the offer dialog, progress and cancel, install, findings through the managed server
  ("Starting LanguageTool…" in between, no error), the process ending when Kladde is killed, idle stop and restart,
  off, removal (also while running), a configured server winning, a checksum mismatch, a server that fails to start,
  a server that died while running, and declining the public API. The fake does not slow the check down, so the real startup is not exercised there:
  a manual run with the real downloads (isolated temp profile, English and German text, memory and timings) is the
  check before changing the pinned versions or the Java flags. Real extraction speed: `KLADDE_TEST_ZIP=<zip> cargo
  test real_extract -- --ignored --nocapture`.
  Kladde starts the server with the LanguageTool folder inside the profile as its working directory, which Windows
  does not let anyone delete: tests end the server (by killing Kladde, which closes the job object) before
  `removeProfile`, and the `after` hook kills stragglers.
- **Navigation and the asset protocol** (`navigation.test.mjs`): navigations are started from the page
  (`location.assign`, `window.open` with a user gesture through `Runtime.evaluate`) and through `Page.navigate`.
  `KLADDE_OPEN_URL_LOG` records the web and mail links the guard hands to the system; everything else must stay out
  of it. Clicks that must not navigate are real mouse events (`Input.dispatchMouseEvent`, also on an `<area>`
  injected into the page to get past the sanitizer); addresses `Url::parse` rejects (`http://xn--a.invalid/`) are
  tried too, because Tauri lets them through. A `window.__marker` set in the page proves it was not replaced; the tab state, with an unsaved edit, that
  nothing was lost. What the asset protocol answers is read from `Network.responseReceived` on a *second* DevTools
  connection (the page's CSP stops a `fetch` of the test, and an `<img>` only tells image from no image). The
  context menu is tested with synthetic `contextmenu` events: they never open WebView2's native menu, which must not
  appear on the desktop; a real right click through `Input.dispatchMouseEvent` might.
- **Documents (`document.test.mjs`):** the Word files are generated at test time with the `docx` package
  (devDependency; `docx-fixtures.mjs`: deflated zips with a fixed test author, never a file saved by Word, nothing
  committed as a binary) and post-edited with JSZip where a test needs hostile XML (a style injected through a font
  name, a VML shape that is `position: fixed`, an external image). The document is shown in an iframe
  (`.fill:not(.hidden) .document-view .frame`) whose own document scrolls: the tests reach into `contentDocument`
  (`ROOT`), read the scroll position from its `scrollingElement` (`PANE`), and the hooks `data-removed` and `data-scale`
  are on the iframe element. Coordinates inside the frame are the frame's: add the frame's box for CDP mouse events and
  for where the context menu should appear. Real keys and wheel events go through CDP and reach whichever frame has the
  focus or is under the pointer (the shortcut test asserts that the focus is in the frame; the zoom test that the
  pointer is over it). The no-network test (cleaner **on**) starts one TCP listener per way in (a plain `url()`, an
  address hidden in a custom property that `image-set(var())` pastes in, through a font name and through a VML style,
  VML fill and stroke colors that become SVG attributes, a linked VML picture) and puts its address into the document:
  any connection is a leak, and the failure names the listener; the page's own requests are logged through a second
  DevTools connection, and the computed styles are searched for addresses. It fails when the cleaning in
  `lib/document-clean.ts` and `lib/css-scan.ts` is removed *and* the frame's policy is too; the next test is the one
  that isolates the frame. **The cleaner-off test** starts the app with `KLADDE_DOCUMENT_NO_CLEAN=1`
  (`makeEscapeDocx`: twelve CSS ways through font names, SVG paint attributes, a linked picture and a linked
  drawing, one listener each), then puts 25 kinds of element into the live frame (`ELEMENT_WAYS`: images, `link`s
  including preconnect and dns-prefetch, `@import` as a first rule, frames, media, SVG, forms, `a ping` (clicked for
  real), a `<meta>` refresh) and waits: no listener may be contacted. It asserts that the
  cleaner really was off (`data-removed` is 0, the addresses are in the CSS and the attributes, the computed style
  holds one) and ends with a **control**: the same material in a frame *without* the meta policy (only the page's
  policy applies, which allows https images) must reach every listener of `LIVE_WITHOUT_POLICY`, so a passing run cannot be a test that is
  unable to see a leak. It also counts the nodes the page's and the frame's `Document` make during a second render (F5): none by the page's. A nested `<iframe>` and `rel=preconnect` are the elements it tolerates: WebView2 opens a connection before any policy or guard can act (architecture.md, "Gaps that only the cleaner holds"), so the test asserts the guard's cancellation instead of silence for the frame. The frame-navigation test points the frame at `about:blank` and at the app's own origin with
  `location.assign` (the policies do not refuse these; only the Rust guard stands in the way) and adds a `<meta>`
  refresh (which the sandbox refuses: the guard is not what is asserted there), then expects the same document object
  and the guard's stderr lines for the `location.assign` targets. The reorder test drags a tab over another (real mouse
  events) with two documents shown and expects the same frame documents and places, then moves a `.fill` in the DOM by
  hand, which makes the browser load the frame again, and expects the document to render again with its place. The
  history test presses the mouse's back and forward buttons over the document. The quick-switch test sends Ctrl+Tab
  four times without waiting and expects the place in the view and in the saved session. The theme test changes the flavor and a
  variable the way the app does (`kladde-theme`) and compares the frame's copies of the variables and what is painted.
  The hidden-render test narrows the window, scrolls, reloads the document while another tab is shown (F5, then
  Ctrl+Tab within the 300 ms debounce) and checks fit, zoom and place after returning, once fitted and once with
  Kladde's zoom. The page count in the status bar is the file's own (`appPages` of `makeDocx` writes
  `docProps/app.xml`; the `docx` package writes none). The half-written-file test writes the first half of a document
  over the file and fails when the viewer shows an error instead of reading again. Focus is never set by the tests: they
  click a tab and press PageDown. `Ctrl+O` is not pressed (it opens a native dialog); the other shortcuts go through the
  same window listener. A 51 MB file of zeros is written for the size limit.
- **Markdown paste (`markdown-paste.test.mjs`):** the paste is a synthetic `ClipboardEvent` with a `DataTransfer`
  dispatched into `.cm-content`; CodeMirror handles it as `input.paste` and the system clipboard (the user's) is never
  read or written. Save As cannot be driven through the native dialog, and `__TAURI_INTERNALS__` is frozen, but Tauri
  sends every command as a `fetch` to its IPC protocol: the test replaces the page's `fetch`, answers
  `plugin:dialog|save` with a path in the isolated profile (recording the proposed `defaultPath`) and lets everything
  else through. It first proves with a harmless command that the calls do pass through the wrapper, because a real dialog
  must never open. `waitFor` with an element as its result fails quietly (the element cannot be sent as a value): write
  `!!document.querySelector(…)`.
- **Live Preview (`live-preview.test.mjs`):** the editor's view is reached through `document.querySelector('.cm-content').cmTile.view`
  (CodeMirror 6.43 keeps its tile tree on the DOM node; older versions used `cmView`), which sets the selection without
  the mouse. Task boxes and links are clicked with real mouse events over CDP; the image is a 1x1 PNG next to the
  document; the read-only tab is a file with a NUL byte. Marks are asserted through `.cm-line` text content, because
  hidden ranges are not in the DOM.
- **Formulas and diagrams (`live-math.test.mjs`):** one app, a document with inline and display math, a good and a
  broken Mermaid fence. KaTeX and Mermaid load lazily, so the test waits for `.katex` and `svg` (up to 40 s); the
  source of drawn blocks is not in the DOM, so it asserts on `.cm-line` text, and the clicks are real mouse events. The
  theme part sets a variable the diagrams read and dispatches `kladde-theme` (`theme.test.mjs` covers the real
  switch of flavors).
- **Recycle Bin (`recycle.test.mjs`):** the move goes into `<profile>/recycle` (`KLADDE_RECYCLE_DIR`), never the real bin;
  the tests read that folder to see that the file left with the same bytes and came back with the same bytes. The context
  menu is opened with a synthetic `contextmenu` event on the tab (as in the navigation test). The restart test waits for
  `session.json` to stop naming the tab and then kills or closes the app, once for each, with an unsaved edit whose
  backup must be gone afterwards. The real bin is covered by two tests that only run on request, because they touch the
  bin of whoever runs them: `cargo test real_recycle_and_restore -- --ignored --nocapture` (recycles a temp file,
  checks that it is gone and that its `$R` and `$I` files are in the bin with the bytes, that a refused restore changes
  nothing, restores it, checks the bytes and that neither file is left, and a restore onto a path taken meanwhile, which
  must overwrite nothing; it cleans up after itself) and `cargo test sink_alone -- --ignored --nocapture` (the admin
  share experiment: the sink alone must cancel a delete that would be permanent).
- **Rename (`rename.test.mjs`, issue #43):** the menu is opened with a synthetic `contextmenu` event like in the recycle
  test; the field is `.tab input.rename` and a name is typed over its selection with `type()` (`Input.insertText`), then
  `Enter`. Refusals are asserted on the disk (`readdirSync`, the bytes of both files), the tab (title, tooltip = path,
  dirty, text) and the error notice (dismiss it between rounds: the next wait would match the old text). The window title
  is read with the window plugin's `title` command through `__TAURI_INTERNALS__`. The restart tests wait for `session.json`
  to name the new path before they kill or close the app, and a second rename waits for the session too (the first is
  still running until it has written it). A held file is a hidden PowerShell child that opens it without sharing delete.
  Rust: `cargo test rename` (taken names in any case, case-only, invalid names, a missing source, a held file, odd
  names through `fs_path`, an open handle with Kladde's sharing, time and size unchanged).
- **Large files:** lower `largeFileThresholdMB` in the isolated profile's `settings.json` instead of generating
  huge fixtures; delete generated files. Editing tests focus `.large .input` (the hidden textarea), type with
  `type()`/`key()` and check `.large .line .text`; a kill is only safe once the journal in `data/backup`
  (`*.large.json`, `addedLen`) has caught up with the edits. That is the moment the crash tests kill the app: a
  journal on disk must come back, so they assert that the session already names its tab instead of waiting for
  more. Real-size measurements: `cargo test --release
  perf_200mb -- --ignored --nocapture` (generates and deletes a ~190 MB file in the temp folder).
- **Files that are not text:** `binary-save.test.mjs` compares SHA-256 (and mtime, to prove nothing was written)
  of generated files before and after Ctrl+S: a binary blob with lone CR bytes, a .docx-like stored zip (`zip.mjs`),
  a text file with mixed line endings, the same in the large viewer (threshold lowered), the read-only banner, "Edit
  anyway", the confirmation dialog (Cancel, then Save anyway), and a crash with an edited and an unedited binary tab (also a restored text tab that later turns lossy, a discarded large
  journal, a file that vanishes and returns, and grammar checking, which skips read-only tabs; a fake LanguageTool
  records what it is sent).
  The zip is named `.zip`, not `.docx`, so the test does not depend on how Kladde routes Office files.
- **Data loss:** any change to saving, backups or the session must be verified by killing the app with unsaved
  changes and checking the restore (`hot-exit.test.mjs` does it; it also proves the typing throttle by failing
  with the old 1 s debounce). The write order of a session save (session, then backups, then pruning) is pinned with
  the two delay variables above: the tests kill Kladde while a write is held back (backups written, session slow;
  session written, backup slow) and check the restore. They fail with the old order (backup first): the first
  with the "fewer tabs after the restart" timeout that used to show up as a flaky CI failure. A session that names
  missing and older backups is also written by hand and restored. In the plain crash test, "the backups exist"
  now implies "the session lists them", which it asserts before the kill: that was the CI race. The same holds
  for a large tab's journal (issue #26): `large.test.mjs` opens a 900 KB text file first, which stretches the
  throttle to 2.1 s, edits the large file before the first session write and holds every session write back
  (`KLADDE_SESSION_DELAY_MS`). When the first journal of a tab that the session does not list yet is written
  before a session that names it, the kill leaves no session at all and the restart comes back without the edit.
- **A missing file at the restart (issue #28):** `large.test.mjs` kills a large tab with unsaved edits, renames its
  file away and restarts twice: the tab is there (dirty, the "file is missing" message in place of the view) and
  the journal survives the session writes of both restarts; "Try again" while the file is still missing only says
  so, after the file is renamed back it opens the file and the edits are there (a save writes them and removes the
  journal). A second test discards: the dialog asks (Cancel keeps the tab), "Discard" closes it and the journal and its
  add buffer are pruned. `hot-exit.test.mjs` writes a profile whose session names a text file that is missing, with
  `.<name>.kladde-old` and `.<name>.kladde-save` next to it, as a kill inside `ReplaceFileW` leaves them: the tab shows
  the new text and both leftovers are gone; a second one has only the `.kladde-old` (put back) and a lone
  `.kladde-save` of another missing file (left alone). The window focus check that retries a missing tab is not
  tested: test windows never take focus.

- **File handling (`robustness.test.mjs`, issue #35):** a read-only file (`chmodSync(…, 0o444)` sets the attribute),
  a full disk (`KLADDE_TEST_DISK_FREE`), a file held like Word holds it (a hidden PowerShell child opens it with
  reading shared and prints `held`) each fail the save with their notice, leave the file as it was and keep the tab
  unsaved; the full-disk one also kills and restores. A change on disk is made with `utimesSync` into the future, so
  the mtime surely differs. The slow-share test invokes `stat_files` 24 times through `__TAURI_INTERNALS__` with
  `KLADDE_STAT_DELAY_MS` and expects a backup of new text within seconds (it fails when `stat_files` runs on the async
  workers). Names with a trailing dot and `nul` are made and deleted through `\\?\` paths (Node's recursive delete
  cannot reach them). The WebView2 test starts `kladde.exe` itself with `WEBVIEW2_BROWSER_EXECUTABLE_FOLDER` set to an
  empty folder (the harness drops `WEBVIEW2_*` variables) and expects exit code 1 and the message on stderr.

## Known flakiness

Occasional timeouts used to show up in long sequential runs while the tests passed alone (theme, grammar,
integration, preview, compare). The causes were hidden timing assumptions, not slow machines:

- the editor takes the focus one frame after a tab switch (`activate`), which took it from a command palette
  opened in between: the first `Ctrl+Shift+P` after a slow start, also on a locked screen (compare, theme).
  It was an app bug, not a test problem: the frame callbacks now leave the focus alone while a picker or dialog
  is open (regression test in `keys.test.mjs`). `launch()` also waits for `data-ready`, so tests do not race the
  session restore either;
- the large file viewer lacked its last line when a partly written line was completed while the indexer ran
  (fixed in the view; reproduced by running the test under CPU load);
- connecting to the dying WebView2 of the previous launch on the same port: `launch()` waits until the port is free;
- a rejected Tauri command only read "Uncaught (in promise)": `eval()` now reports the rejection value.

When a test times out, find the UI state it should have waited for (`waitFor`) instead of raising the timeout or
sleeping. `key("Ctrl+Shift+P")` reports the focus state when the palette does not come up.

## CI

- `.github/workflows/ci.yml`: job `check` (commit messages, svelte-check, frontend build, `cargo test`) and job
  `e2e` are both required. `e2e` builds the debug app (`windows-latest`, WebView2 preinstalled), runs the smoke
  test, then all e2e tests one at a time (`--test-concurrency=1 --test-timeout=180000`, start timeout 90 s), and
  runs a diagnostics step when something failed (processes, WebView2 command line, DevTools endpoint, stderr).
  Steps have timeouts, so a hang fails the job instead of blocking it for hours.
- `.github/workflows/installer.yml` (not required): builds the debug NSIS installer and runs
  `scripts/check-installer.ps1` (silent install and uninstall, as winget does, and upgrades from the v0.13.0 release the way
  the app's updater (`/P /UPDATE`) and winget (`/S`) run them, once in a custom folder) when the installer's inputs changed
  (`tauri.conf.json`, `src-tauri/windows/`, the script) or on demand. The release workflow runs the same script on the
  release installer. The script only runs on GitHub Actions, never locally.
- The runner's interactive session has a desktop, so the windows are real, but off screen like locally.
  WebView2 there ignores `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS`; that is why Kladde passes the port itself.
- A full run takes about 5 minutes. CI only runs for pull requests and pushes to `main`; pushes to `main` cancel
  the running CI of the previous push (concurrency group), so check the latest run.
