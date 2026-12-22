# Product decisions

What Kladde should be, and choices the owner made on purpose. Keep them unless the owner says otherwise.

## What Kladde is

- "A text editor, simple yet powerful like Notepad++, without becoming an IDE."
- Single files in tabs. No project tree, no Git integration, no language servers, no autocompletion, no
  auto-closing brackets. Editors such as Zed or Kate were rejected as too IDE-like, Notepads as too minimal.
- Priorities, in this order: **zero data loss**, then **lightweight and fast**, then features.
- Opens anything: ~145 languages with highlighting, any encoding, binary-ish files, images, huge logs.
- Markdown with a live preview (images, diagrams, math) is a core feature, not an add-on.
- Windows only for now.

## Data safety

- Hot exit like Notepad++: closing the window never asks; everything, including unsaved text, comes back. Closing a
  single tab with unsaved changes does ask (Save / Don't save / Cancel).
- Unsaved text is backed up while typing (throttled), files are saved crash-safely, older backups are kept and can
  be restored into a new tab (never overwriting the current one).
- Files on disk are only written when the user saves, and saving a tab without changes writes nothing (like
  Notepad++): re-encoding unchanged text is not the identity (line breaks are normalized), so it would damage
  files that are not really text. A deleted file is the exception: saving recreates it.
- Binary and lossily decoded files (NUL byte, or invalid sequences in the encoding) open read-only with a banner
  and "Edit anyway"; the first save after that asks once. Protecting the bytes beats convenience: a .docx opened
  by mistake must survive `Ctrl+S`.
- **Deleting a file from a tab only ever recycles** (issue #29, "Move to Recycle Bin"). Never a permanent delete, and
  never Windows' own "delete permanently?" prompt: when the bin cannot take the file Kladde refuses and says why. The
  shell has no "recycle or fail" mode (it silently deletes for good once confirmations are off), so the code
  cancels such a delete itself (architecture.md, "Recycle Bin"). A tab with unsaved changes asks first, Cancel is the
  default; a clean one moves at once, because Restore (a notice for ten seconds) covers a misclick. The `trash` crate
  was rejected for exactly that fallback.

- **Renaming never replaces** (issue #43). The rename is one `MoveFileExW` without `MOVEFILE_REPLACE_EXISTING` (std's
  `fs::rename` replaces on Windows), so the file system, not a look at the folder, refuses a taken name. Names are
  checked in Rust (`files::check_file_name`), also those the page would let through. Only inside the file's own folder:
  a name with a path separator is refused, so a rename is never a move.

## Look and feel

- Theme: Catppuccin Mocha with Rosewater as accent is the default. All four Catppuccin flavors and 14 accents are
  available; the old hand-made light theme was replaced by Latte (`"light"` is an alias for Latte, `"dark"` for
  Mocha). Users can override any color in `theme.css`.
- Fonts: JetBrains Mono (with ligatures) in the editor, Inter for the UI, both bundled.
- Icon: a rosewater → maroon gradient tile with a dark notepad and rosewater lines (binding rings, three text
  lines; `assets/icon.svg`), because "Kladde" means scratch pad. It replaced a "K" with a cursor bar after v0.2.0,
  and pink and mauve gave way to rosewater after v0.6.0, both at the owner's request; at 16 px only the pad's
  outline and lines remain, which is enough. Regenerate the icon files with
  `npx tauri icon assets/icon.svg -o <temp dir>` and copy only the files already in `src-tauri/icons`.
- The search panel and every other piece of UI must follow the theme variables (no default browser controls).
- Pasting Markdown into an empty new tab switches it to Markdown (with a notice and Keep Plain Text), because the usual
  flow is paste, read. The detector is deliberately conservative: a wrong guess is rare and costs a click, a missed one
  costs a click too. A plain bulleted or numbered list on its own stays Plain Text, and so do code, data and logs. Only
  Markdown is detected, only on the first paste into an empty untitled tab, and never over a choice the user made.

## Several windows

Issue #45: a tab can move into a window of its own. One process, any number of windows.

- **The first window is the main one, and closing it quits Kladde**; every window comes back at the next start.
  Closing another window is not a quit: its tabs go back to the main window, appended, with their unsaved text,
  nothing asked and nothing closed (the settings page, compare tabs and an untouched empty tab are not kept). The main
  window goes on showing the tab it showed. Rejected: "the last window quits", because then which window holds the
  once-only things, and where the tabs of a closed window go, would change while Kladde runs.
- Closing the last tab of another window closes that window; the main window gets an empty tab as before. Moving the
  last tab's file to the Recycle Bin leaves an empty tab instead, because its Restore notice needs a window.
- **A file is open in one window only.** Opening it again shows it where it is; Save as and Rename onto a file that
  another window has open are refused. Two windows on one file would each overwrite what the other wrote.
- A tab moves with everything it has, undo history included. Not movable: the settings page (every window has its
  own, there is nothing to carry) and compare tabs (a snapshot of two texts of this window).
- **The only tab of a window gets no new window** (menu entry disabled, command not offered, a drop outside does
  nothing): it would trade the window for the same one elsewhere. Dropped on another window it moves, and its window
  closes unless it is the main one. "Only tab" counts every tab, the settings page too.
- Dragging: a tab is taken out when the pointer is clearly above or below the tab bar (28 px) or outside the window;
  back over the bar it is the reordering it was, and `Esc` ends the drag. A moved tab is appended in its new window and
  shown, and that window comes to the front.
- **What happens once per start is the main window's**: the update check and its banner (the command works in every
  window and runs there), the default editor offer, finishing interrupted saves, and the decision which backups are
  deleted (made for all windows together). No window opens a LanguageTool dialog on its own: they belong to the window
  in which checking is turned on, and the other windows only follow that switch when it needs no dialog there.
- Files from Explorer or a second start go to the window that had the focus last.

## Keyboard

The default preset contains deliberate choices; presets (Notepad++, VS Code) and keybindings.json can change them.

- `Ctrl+D` = delete line (owner's choice; "select next occurrence" moved to `Ctrl+Shift+D`).
- `F2` = rename the current file from its tab (issue #43), as in Explorer. Nothing else used it (Notepad++'s `F2` is
  "next bookmark", which Kladde does not have); rebindable (`file.rename`).
- `Alt+Shift+W` = reveal the current file in Explorer.
- `Ctrl+Shift+Delete` = move the current file to the Recycle Bin (issue #29). Free in CodeMirror's keymaps (`Delete` and
  `Ctrl+Delete` are its delete commands) and rebindable like every command (`file.recycle`).
- Keys sent by the owner's mouse-gesture tool must work: `Ctrl+T` (new tab, besides `Ctrl+N`), `Ctrl+W` (close),
  `F5` (reload from disk), `Alt+Left` / `Alt+Right` (back/forward through recently used tabs, also on the mouse's
  back/forward buttons), `Ctrl+PageDown` / `Ctrl+PageUp` (next/previous tab, sent for right button + wheel), and
  `Alt+F4` closes the window via hot exit.
- `Ctrl+Alt+S` opens the settings page, because the owner is used to IntelliJ's key; "Save all" moved to `Ctrl+Alt+Shift+S`.
  The Notepad++ preset keeps `Ctrl+Alt+S` for "Save as" (as in Notepad++), so the settings page has no key there; the
  VS Code preset adds `Ctrl+,`. The command id `settings.open` (the JSON file) is unchanged.
- `Shift+Alt+F` formats by language; `Ctrl+Shift+V` cycles the Markdown preview; `F7`/`Shift+F7` move between
  changes in compare tabs; `Ctrl+Shift+P`/`F1` open the command palette, which lists every command with its keys;
  the owner also wants `Ctrl+Shift+A` (IntelliJ's "Find Action") and `Ctrl+3` (Eclipse's "Quick Access") for it.
- `Ctrl+E` switches a Markdown tab between Live Preview and Source (issue #30). It was free in every preset and in
  CodeMirror's Windows keymaps (CodeMirror binds it only on macOS, as "line end"); VS Code's `Ctrl+E` is Quick Open,
  which Kladde does not have. Live Preview is on by default for Markdown and has no setting: the per-tab switch and the
  session field `markdownSource` (stored only for the exception) are all the configuration.

## Documents

- **Word documents (`.docx`) open in a read-only viewer** (issue #22), as white pages on the themed background; editing,
  printing and searching inside are out of scope, as are `.doc`, `.docm`, `.dotx` and `.odt`. The tab kind is generic
  (`document`), so a PDF viewer can reuse it.
- **docx-preview over mammoth.** The spike compared both: mammoth turns a document into semantic HTML (fine for text,
  but headers, footers, page breaks, colors, shading and layout are gone), docx-preview keeps them and renders in
  ~0.1 s for a 50-page, 4.6 MB file. It costs ~180 kB (~54 kB gzip) loaded on first use, no startup cost and no CSP
  change. Its output is not re-colored with the theme (forcing Catppuccin colors onto it breaks documents): the pages
  are white (`--paper`), only the surroundings follow the theme.
- **No remote content, ever.** A document cannot load anything from the network (linked images, styles, fonts, VML
  backgrounds, SVG paint attributes, addresses smuggled through custom properties and `image-set(var())`). This holds
  by construction: the document is shown in a sandboxed `srcdoc` frame whose own CSP allows nothing but `data:` images
  and fonts, and the viewer's cleaner (every address that is not `data:` removed before anything is attached) is the
  second layer. This follows the privacy rule (nothing leaves the machine unless the user turns it on) and a document
  is a file from someone else.
- **A frame with a policy of its own, not a cleaner alone (issue #24).** The first version (#22) kept a document from
  the network with a deny-list cleaner over the rendered DOM and CSS, attached into a shadow root of Kladde's own
  page, whose CSP allows https images for the Markdown preview. A review found four ways past the first version, all
  fixed, and a deny-list has no end. So the document is now rendered into a same-origin `srcdoc` iframe with its own
  `<meta>` CSP (`default-src 'none'; img-src data:; font-src data:; style-src 'unsafe-inline'`, plus `base-uri` and
  `form-action`), which a shadow root cannot have, sandboxed with `allow-same-origin` only, and a navigation guard
  cancels every frame navigation but `about:srcdoc`. The cost was the plumbing the earlier decision had weighed
  (scroll, focus, keyboard, selection, zoom, link and context-menu handling across the frame boundary); it is a small
  bridge in the viewer (events copied from the frame to the page's own handlers, see architecture.md), and the
  frame scrolls itself so that keyboard scrolling needs none. The cleaner stays as a second layer. Dropping `https:`
  from the page's `img-src` is still not possible: the Markdown preview shows remote images. Two choices worth knowing:
  `allow-same-origin` is granted because the page drives the frame (without it the frame's document is unreachable
  from the page); that is safe because no script can run in the frame (no `allow-scripts`, and the policy forbids
  them). And the Rust guard exists because neither the sandbox nor the policies refuse a navigation of the frame to the
  app's own origin or to `about:` (Chromium does refuse a `<meta>` refresh in a frame sandboxed without
  `allow-scripts`), and `on_navigation` only sees the top-level frame. The guarantee is "no *request*": a nested
  frame or a resource hint can still open a connection, which only the cleaner (and the engine, which emits neither)
  prevents; see architecture.md.
- **Tracked changes and comments are shown**, as markup (insertions underlined, deletions struck through, comments as a
  marker with the text on hover), because the alternative (insertions as plain text, deletions and comments dropped) shows a
  text that is not what the file says.
- **Limits:** 50 MB; above it, encrypted or rights-managed files and damaged ones get a message with **Open in default
  app** and **Open as text** instead of a spinner or a crash.

- **MDZip (`.mdz`) for a note with its images in one file** (issue #46). The format is an ordinary ZIP with Markdown and a
  small manifest, with a written specification; whoever has no program for it can unzip it. The archive opens as a text
  tab, not as a tab kind of its own: everything a Markdown tab can do then works without a second implementation.
- **`mdzip-core` 0.1.0 reads and writes them**, by the authors of the format. It is very young (first version, hardly any
  downloads), so its source was read in full before it was taken: no unsafe code, no network, no C, checks of sizes and
  checksums against the real bytes, untouched entries copied as stored. It is pinned to the exact version, and only
  `mdz.rs` uses it, behind functions and error texts of Kladde's own. The tests there cover every refusal, the limits and
  what a save must keep, so an upgrade cannot weaken them unnoticed. The way out is to copy the source into the
  repository (Apache-2.0) or to write the same functions on the `zip` crate. An upgrade means reading the difference.
- It loses three things that Kladde accepts: comments and extra fields of ZIP entries, and the comment of the archive. It
  also reads names that are not valid UTF-8 as an old code page and writes them back as UTF-8.
- **A pasted image is written at once, the text is not.** The other order could leave a saved link to an image that never
  arrived. An image that is pasted and then undone stays in the archive until "Remove unused images".
- **Convert leaves the original alone** and does not offer to delete it: two files are a smaller problem than a lost one.
- **Limits:** 256 MB per archive, 10,000 entries, 1 GB unpacked, 64 MB per image; for a note, not for backups.

## Privacy and the outside world

- Nothing leaves the machine unless the user turns it on. Grammar checking is off until toggled. Turning it on
  without a configured server offers (dialog) to **download** a local LanguageTool, to use the **public API** (one-time
  confirmation, a third party receives the text) or to cancel. A `languageToolServer` that is set (own server or the
  public API) always wins over the local one.
- **The local LanguageTool (issue #12, #18):** Kladde downloads, starts and stops it itself, so the user only flips a
  switch and, after the download, nothing leaves the machine. It is **never bundled** (the installer stays ~5 MB) and
  never fetched without a click. The download is the only network access besides the update check (GitHub) and the
  servers the user configured: LanguageTool 6.8, the standalone zip from Maven Central (permanent URLs,
  `https://repo1.maven.org/maven2/org/languagetool/languagetool-standalone/6.8/languagetool-standalone-6.8.zip`;
  SHA-256 `f04aecf37e35ef17d44b336da9668a5a3a871edd14bd83a766a7e110b9ebcd21`, 259 MB) and Eclipse Temurin JRE
  21.0.13+9 for Windows x64 from the adoptium GitHub releases (SHA-256
  `2332c0b4cff6bed722da3567c91d5e47568bcba863fa4945d0a8d6fc76158628`, 49 MB). URLs and hashes are constants in
  `src-tauri/src/lt_install.rs`; a file is hashed while it downloads and checked before anything is unpacked, a
  mismatch deletes it. The server listens on the loopback interface only, on a port Kladde picks; its process is
  tied to Kladde (see architecture.md). Upgrading LanguageTool or Java is a deliberate code change (new constants).
- Why Java and the real LanguageTool rather than a lighter engine: it is the one that checks German properly.
  Harper (Rust, tiny, instant) is a candidate for a future engine once it supports German.
- The update check (at start and every six hours, never more than once an hour, GitHub only) is on by default (`checkForUpdates`), and documented.
- Remote images in Markdown previews are allowed (https), local images load through the asset protocol.

## Windows integration

- Windows does not let apps make themselves the default silently. Kladde registers per user as a capable app for
  its file types ("Open with", Default apps page) and offers this once at start, dismissible for good; it never
  changes an existing default. An optional "Edit with Kladde" context-menu entry exists. Everything is undone by
  a command and by the uninstaller. Tauri's install-time `fileAssociations` are deliberately not used.
- The portable exe and the installed app behave the same; the updater installs only for the installed version and
  offers a download for the portable one.

## Releases

- Semantic Versioning and Conventional Commits; releases are created on demand (never on every push).
- v0.1.0 (2026-10-27) was the first public release; it has no updater, so v0.1.0 users must install the next
  release by hand once.
