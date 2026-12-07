<p align="center">
  <img src="assets/icon.svg" width="112" alt="Kladde icon">
</p>

<h1 align="center">Kladde</h1>

<p align="center">
  A lightweight text editor for Windows: a Notepad++ replacement with first-class Markdown.
</p>

<p align="center">
  <img src="docs/screenshot.png" alt="Kladde editing a Markdown file in Live Preview, with several other files open in tabs">
</p>

*Kladde* is German for a rough-draft notebook.

## What it is

Kladde is a text editor for Windows that opens quickly, opens anything, and never loses what you typed. It is for the
files you edit in a plain editor every day: notes, Markdown, logs, configuration, scripts, a bit of code. It
highlights about 145 languages, handles any encoding and multi-gigabyte logs, and edits Markdown formatted, like in
Obsidian, while the file stays plain Markdown. It is a single small program (the installer is about 5 MB); closing the
window never asks, and every tab, saved or not, is there at the next start.

**It is:** single files in tabs, a command palette for everything, keyboard-driven but fully usable with the mouse,
safe by default (crash-safe saving, backups of unsaved text, nothing leaves your machine unless you turn it on).

**It is not:** an IDE. There is no project tree, no Git integration, no language servers, no autocompletion and no
plugin system, on purpose. If you want those, you want a different editor.

### Compared with Notepad++

Kladde started as a replacement for the part of Notepad++ that its author uses.

- **The same:** tabs of single files, syntax highlighting by language, multiple cursors and column selection, find and
  replace with regular expressions, line commands, encodings and line endings, hot exit (unsaved tabs survive closing
  the window) and a keyboard preset with Notepad++'s keys (`keymap`: `notepad++`).
- **Different:** Markdown is a first-class citizen (Live Preview, a side-by-side preview with Mermaid diagrams and
  math); a built-in side-by-side compare; optional grammar and style checking with a LanguageTool that Kladde
  downloads and runs locally on request; files that are not text open read-only so that `Ctrl+S` cannot damage them; deleting a file only ever moves it to the
  Recycle Bin; a Word document viewer; multi-GB files open at once; Catppuccin themes with a shortcut editor and a
  command palette (`Ctrl+Shift+P`) instead of menus.
- **Missing:** plugins, macros, Find in Files, bookmarks, printing, FTP or other remote files, a second view of the same
  file, sessions per project, a document map and a function list. Some of these may never come.

![Kladde with a Markdown file and its preview side by side: Mermaid diagram, math and task list](docs/screenshot-preview.png)

### Opinionated by design

I build Kladde for my own use, so its features and defaults follow my preferences: Windows only, English only,
Catppuccin-themed (a pastel color palette), my own choice of keyboard shortcuts, and only the features I need. That
keeps it small and consistent, and most of it should work as sensible defaults for others too: the keyboard presets,
the themes and `settings.json` cover the common differences. You are welcome to use it, but I may decline requests that
do not fit how I work, and there is no promise of support. Bug reports are welcome, see
[Feedback](#feedback).

## Features

**Editing**
- Tabs of single files: open from Explorer, the command line, drag and drop or `Ctrl+O`. A second launch
  hands its files to the running window. The window title shows the active file's full path, as in Notepad++.
- Syntax highlighting for ~145 languages, detected by extension, file name and shebang line. Grammars load
  on demand; batch files and logs have built-in highlighters too.
- Multiple cursors (`Ctrl`+click), column selection (`Alt`+drag), find and replace with regex, go to line, word wrap.
- Links open with `Ctrl`+click, in every file type: `http://`, `https://` and `mailto:` URLs (underlined while `Ctrl` is
  held), and in Markdown also `[text](target)` links and images, `<https://…>` autolinks, `#headings` and relative
  files, which open in Kladde. **Open link at cursor** in the command palette does the same from the keyboard.
- Line commands (duplicate, move, join, sort, comment, upper / lower case, …), all in the command palette and
  all rebindable. Keyboard shortcut presets (Notepad++, VS Code), chords such as `Ctrl+K Ctrl+C` and a shortcut
  editor in the command palette; see [Shortcuts](#shortcuts).
- Format document or selection (`Shift+Alt+F`) picks the formatter from the tab's language: JSON (numbers and
  strings stay exactly as written; also *Minify JSON*), XML and SVG (own formatter, text, comments and CDATA
  untouched), SQL (sql-formatter, dialect from the language), JavaScript, TypeScript, JSX, TSX, CSS, SCSS,
  LESS, HTML, Vue, Markdown and YAML (Prettier). With a selection only those lines are formatted; indentation
  follows the tab settings. The formatters load on first use, so they cost nothing at startup.
- Optional spell checking with the Windows dictionaries.
- Optional grammar and style checking with [LanguageTool](https://languagetool.org), which Kladde downloads and
  runs locally on request (see below).

**Compare**
- Side-by-side diff of two open tabs, a tab and its file on disk, or a tab and the clipboard
  (**Compare with…** in the command palette). Changed lines and the changed words in them are marked;
  both sides are highlighted with the file's language.
- `F7` / `Shift+F7` jump to the next / previous change. Options for ignoring whitespace and case, and an
  inline view with the removed lines above the added ones.
- When a file with unsaved changes also changed on disk, the banner offers **Compare**.
- Compare tabs are snapshots and read-only; they are not restored after a restart.

![Compare of two versions of a script, changed lines and words marked](docs/screenshot-compare.png)

**Markdown**
- Live preview side by side or full size (`Ctrl+Shift+V`), following the editor as you scroll. Links work in the
  preview and, with `Ctrl`+click, in the editor.
- **Live Preview** (`Ctrl+E`, or the status bar item): Markdown tabs are edited formatted, like in Obsidian. The text stays
  the raw Markdown that is saved, but headings are sized and colored per level (Catppuccin red, peach, yellow, green, sapphire, lavender), bold, italic, strikethrough and code are styled, links show only
  their text, images are drawn, bullets, task boxes, quotes, rules and code blocks look like in the preview, and the
  markup characters appear only where the cursor or a selection touches. A click on a task box toggles it (one undo
  step). Formulas (`$x$`, `$$…$$`, ```` ```math ````) and Mermaid diagrams are drawn too, and their source shows when
  the cursor is in them. `Ctrl+E` switches the tab to **Source** and back; the choice is remembered per tab. It only changes the view:
  never the text, never the unsaved state.
- GitHub-flavoured: tables, task lists, strikethrough with `~one~` or `~~two~~` tildes, autolinks, heading anchors,
  highlighted code blocks; local images
  resolve relative to the file.
- Mermaid diagrams (```` ```mermaid ````) and math with KaTeX (`$inline$`, `$$block$$`, ```` ```math ````), in the
  colors of the current theme. Both load only when a document uses them and work offline.
- Paste an image from the clipboard and it is saved next to the file (`assets/` by default) and linked.
- **Paste Markdown into a new tab** (`Ctrl+N`, `Ctrl+V`) and the tab switches to Markdown by itself: highlighting and the
  preview as `markdownPreview` says. A notice says so and offers **Keep Plain Text**. Only the first paste into an
  empty untitled tab is looked at, and only text that clearly looks like Markdown (headings with text under them, fenced
  code, tables, links and images, lists with other signs, bold) counts; code, JSON, XML, logs, diffs, a plain list of
  bullets and text with a few `#` comments stay Plain Text. A language you picked yourself (also Plain Text), a tab
  with text and every file on disk are never switched.
- **Typed Markdown by hand?** Press `Ctrl+E` (Live Preview) or `Ctrl+Shift+V` (preview) in a Plain Text tab, new or a
  file: it switches to Markdown and shows that view, with **Back to Plain Text** in the notice. Tabs of other languages
  stay as they are.
- **Save as** on an untitled tab proposes the extension of its language: `new 1.md` for Markdown, the language's first
  extension for others, `.txt` for Plain Text.

**Files**
- Hot exit: closing the window never asks. All tabs, including unsaved changes, come back on the next
  start, even after a crash, while the files on disk stay untouched until you save.
- Backups: the text of every unsaved tab is written to disk within about 0.3 seconds of a change, also
  while you keep typing (large documents wait up to 3 seconds between writes), and whenever the window
  loses focus. After a crash at most the last fraction of a second is missing.
- Crash-safe saving: a save writes a temporary file and replaces the original in one step, keeping its
  attributes and permissions, so a crash or a full disk never leaves a half-written file; a save that was
  killed half way is finished at the next start. The session and the backups are written the same way.
- **Move to Recycle Bin** (tab context menu, command palette, `Ctrl+Shift+Delete`) deletes the tab's file safely:
  it only ever goes to the Windows Recycle Bin, never deleted for good. When Windows cannot recycle it (a network
  share, a drive without a bin, a file too big for it), nothing is deleted and a notice says why. The tab closes
  and a notice offers **Restore** for ten seconds, which puts the file back where it was (never over something that
  is there now) and reopens it in its old place. A tab with unsaved changes asks first, with Cancel as the default.
  Works for text, large, image and Word document tabs.
- Backup versions: up to five older backups per unsaved tab (at least five minutes apart). **Restore an
  older backup of this tab** in the command palette lists them and opens the chosen one in a new tab; it
  never overwrites the current tab. Backups of tabs you saved or closed are deleted.
- Encodings: detects UTF-8, UTF-16 (BOM) and legacy code pages; reopen or save with another encoding;
  keeps CRLF, LF or CR line endings.
- Files that are not text (a .docx, a zip, most PDFs: NUL bytes, or bytes that are not valid in the encoding)
  open read-only with a banner, because the editor shows decoded text and saving it again cannot give back the
  original bytes. **Edit anyway** (the banner button, or the command of the same name in the command palette) makes the tab editable; the first save then asks once. The same holds in the
  large file view. A tab without changes is never written: `Ctrl+S` on an unchanged file does nothing (unless
  the file was deleted, then it is written again), so mixed line endings stay as they are until you edit.
- Large files: anything above 32 MB opens in the large file view, which indexes lines in the background and
  only reads what is on screen. Multi-GB logs open instantly, UTF-8, UTF-16 and legacy code pages alike.
  Search runs in the background (Esc cancels it) with Aa (match case; Unicode-aware when off) and .*
  (regular expressions, `^` and `$` per line), plus go to line. Log files are highlighted like in the editor.
  A file that is still being written is followed like `tail -f`; "Open in editor…" loads files up to 256 MB
  into a normal tab.
- Editing large files: you can type, select, delete, paste, cut, copy and undo/redo (`Ctrl+Z`, `Ctrl+Y`) in
  the large file view, and use the line commands (delete, duplicate, move, insert blank line, upper/lower
  case) under their usual shortcuts. Only the changes are kept in memory, so a multi-GB file stays as cheap
  to edit as a small one. Saving streams the document into a temporary file next to the original and
  replaces it in one step, keeping encoding, BOM and line endings (new line breaks use the file's most
  common one). Unsaved edits are part of hot exit: they are backed up as a journal of the changes, and a
  crash restores them. If the file changed on disk in the meantime, Kladde asks instead of applying them. If the
  file is missing at the next start (renamed, a drive that is not connected yet), the tab stays with its edits and
  a message instead of the text, and they come back when the file is there again (Try again, or when the window gets
  focus); Discard edits drops them.
  While a large file has unsaved edits, Kladde does not follow it any more and other programs cannot write
  to it (they can still read it).
- External changes: unmodified tabs reload when the file changes on disk, and the active tab follows a
  growing log live; otherwise a banner asks.
- Image viewer for PNG, JPEG, GIF, WebP and more.
- Word documents (`.docx`) open in a read-only viewer: white pages on the themed background, with headers and
  footers, colors, tables, images and page breaks. The viewer loads on first use (nothing at startup), fits the
  pages to the window width and zooms with the zoom keys and `Ctrl`+wheel; `Ctrl+A` and `Ctrl+C` work on the
  document, links open like everywhere else. Tracked changes show as such (insertions underlined, deletions struck
  through) and comments as a marker with the text on hover. The file is followed while another program saves it,
  and the place in it survives tab switches, reloads and restarts. Nothing in a document can load anything from
  the network, and files above 50 MB, encrypted or damaged ones show a message with **Open in default app** and
  **Open as text** (also a command in the command palette). Searching inside a document, printing and editing
  are not part of it.
- Windows integration: Kladde offers itself as a default editor (once, on first start), appears in "Open
  with" and has an optional "Edit with Kladde" Explorer context menu entry. Per user, no admin rights.

**Look**
- All four [Catppuccin](https://catppuccin.com) flavors (Mocha, Macchiato, Frappé, Latte) with a choice of the
  14 accent colors, optionally following the Windows light/dark setting; Mocha with Rosewater is the default.
  Your own colors go into a `theme.css` (see [Themes](#themes)).
- [JetBrains Mono](https://www.jetbrains.com/lp/mono/) with ligatures in the editor and
  [Inter](https://rsms.me/inter/) for the interface, both bundled.
- Zoom with `Ctrl`+wheel or `Ctrl+Plus` / `Ctrl+Minus`.

## Install

Download the latest version from [Releases](https://github.com/LukasDoubleU/Kladde/releases): the installer
(`…_x64-setup.exe`, installs for the current user without admin rights) or the portable `…_x64_portable.exe`.
Kladde needs 64-bit Windows 10 or 11 with WebView2, which ships with Windows 11. The files are not code-signed yet,
so SmartScreen may ask for confirmation on the first start. You can also [build it yourself](#building).

### Updates

Kladde looks for a newer version a few seconds after start and then every six hours while it is open, in the
background; it never asks more than once an hour, so restarting does not repeat the request. When there is one, a
banner says so: **Update now** (downloads the installer, checks its signature, installs it and restarts Kladde;
unsaved text is backed up first and comes back), **Release notes** or **Later**. **Later** hides that version
until the next start; a newer one is announced anyway. The command **Check for updates** asks right away and
tells you when you are up to date; the top of the settings page (`Ctrl+Alt+S`) does the same with **Check now**,
next to the running version, a link to its release notes and the time of the last check. The portable exe cannot
replace itself, so its banner offers **Download**, which opens the release page.

The check is one request for `latest.json` from the GitHub release page of this repository; Kladde sends
nothing but the request itself (GitHub sees your IP address, as with any download), no identifier and nothing about your files. Update packages are signed with a key whose public half is built into Kladde,
so a tampered download is rejected. Set `checkForUpdates` to `false` in the settings to turn the automatic
check off (the command keeps working). Versions before the one that introduced updates must be updated by hand once.

### Default editor and Explorer

Windows does not let apps make themselves the default; you choose that in its settings. So Kladde registers
itself as a capable app (under `HKCU`, nothing machine-wide) and then opens the Windows default apps page for
you. On the first start a banner offers this: **Choose file types…**, **Not now** (asks again next time) or
**Don't ask again** (stored in the data folder, not in `settings.json`). The same is available any time from
the command palette:

- **Set Kladde as default editor…** lets you opt into groups of file types (plain text, logs, Markdown, config
  and data files, scripts and source code) and the context menu entry, registers them and opens the Windows
  settings. Kladde also shows up in "Open with" for every file.
- **Toggle "Edit with Kladde" in the Explorer context menu** adds or removes only that entry (on Windows 11 it
  is under "Show more options").
- **Remove Kladde from Windows file associations** undoes everything Kladde wrote. The uninstaller does the
  same. Other programs' associations are never touched.

The portable exe registers its current location; if it moves, or a newer version supports more file types,
Kladde refreshes an existing registration silently at the next start.

## Shortcuts

`Ctrl+Shift+P` (or `F1`, `Ctrl+Shift+A`, `Ctrl+3`) lists every command with its shortcut.

| Keys | Action |
|---|---|
| `Ctrl+N` or `Ctrl+T` / `Ctrl+O` | New tab, open file |
| `Ctrl+S` / `Ctrl+Shift+S` / `Ctrl+Alt+Shift+S` | Save, save as, save all |
| `Ctrl+Alt+S` | Settings page |
| `Ctrl+W` / `Ctrl+Shift+T` | Close tab, reopen closed tab |
| `Ctrl+Tab` or `Ctrl+PageDown` / `Ctrl+Shift+Tab` or `Ctrl+PageUp` | Next / previous tab |
| `Alt+Left` / `Alt+Right`, mouse back / forward | Back / forward through recently used tabs |
| `F5` | Reload the file from disk |
| `Alt+Shift+W` | Reveal the file in Explorer |
| `Ctrl+Shift+Delete` | Move the file to the Recycle Bin (with a Restore notice) |
| `Ctrl+F` / `Ctrl+H` / `F3` | Find, replace, find next |
| `Ctrl+G` | Go to line |
| `Ctrl`+click | Open the link under the mouse (elsewhere: add a cursor); **Open link at cursor** has no key by default |
| `Ctrl+D` or `Ctrl+Shift+K` | Delete the line (or all lines of the selection) |
| `Ctrl+Shift+D` / `Ctrl+Shift+L` | Select the next occurrence / all occurrences of the selection (`Ctrl+D` used to do this; it is "delete line" here) |
| `Alt+Up` / `Alt+Down` | Move the line up / down |
| `Shift+Alt+Up` / `Shift+Alt+Down` | Duplicate the line above / below |
| `Ctrl+J` | Join the lines |
| `Ctrl+/` / `Shift+Alt+A` | Toggle line comment / block comment |
| `Ctrl+]` / `Ctrl+[` | Indent / outdent |
| `Ctrl+Shift+[` / `Ctrl+Shift+]` / `Ctrl+Alt+[` / `Ctrl+Alt+]` | Fold, unfold, fold all, unfold all |
| `F7` / `Shift+F7` | In a compare tab: next / previous change |
| `Ctrl+Shift+V` | Markdown preview: side by side, preview only, off (a Plain Text tab switches to Markdown first) |
| `Ctrl+E` | Markdown: Live Preview or Source for the tab (a Plain Text tab switches to Markdown first) |
| `Shift+Alt+F` | Format document or selection |
| `Alt+Z` | Toggle word wrap |
| `Ctrl+Plus` / `Ctrl+Minus` / `Ctrl+0` | Zoom in, out, reset |

The defaults work well with mouse gesture tools that send `Ctrl+T`, `Ctrl+W`, `F5` and `Alt+Left` /
`Alt+Right`. Everything else in the palette that has no key here (sort lines, upper / lower case, trim
trailing whitespace, …) can get one.

### Presets

The `keymap` setting (or **Choose keyboard shortcut preset…** in the command palette) picks the base keys:

| Preset | |
|---|---|
| `default` | The table above: VS Code and CodeMirror keys, plus `Ctrl+T`, `F5` and `Alt+Left` / `Alt+Right`. |
| `notepad++` | Notepad++'s keys: `Ctrl+D` duplicates the line, `Ctrl+L` cuts it, `Ctrl+Shift+L` deletes it, `Ctrl+Shift+Up` / `Down` move lines, `Ctrl+J` joins, `Ctrl+Q` / `Ctrl+Shift+Q` comment, `Ctrl+K` / `Ctrl+Shift+K` add / remove line comments, `Ctrl+U` / `Ctrl+Shift+U` lower / upper case, `Ctrl+B` matching bracket, `Alt+0` / `Alt+Shift+0` fold / unfold all, `Ctrl+R` reload, `Ctrl+Alt+S` save as, `Ctrl+Shift+S` save all (so the settings page has no key here; use the command palette). `Ctrl+T`, `F5` and `Alt+Left` / `Alt+Right` stay for mouse gestures. |
| `vscode` | VS Code's keys: `Ctrl+D` selects the next occurrence, `Ctrl+Shift+K` deletes the line, `Ctrl+L` selects it, and the `Ctrl+K` chords `Ctrl+K Ctrl+C` / `Ctrl+K Ctrl+U` (add / remove line comment), `Ctrl+K Ctrl+0` / `Ctrl+K Ctrl+J` (fold / unfold all), `Ctrl+K Ctrl+X` (trim trailing whitespace), `Ctrl+K V` (preview), `Ctrl+K Ctrl+S` (change a shortcut) and `Ctrl+,` (settings page, besides `Ctrl+Alt+S`). |

### Chords

A key can be several combinations in a row, written with spaces: `Ctrl+K Ctrl+C`. After the first one the
status bar says what Kladde waits for; the chord is cancelled by `Esc` or after two seconds, and the first
key does nothing else meanwhile. A key cannot be a command and the start of a chord at the same time: the
chord wins, and the shortcut editor warns about it.

### Changing shortcuts

Run **Change keyboard shortcut…** from the command palette: pick a command (the list shows its current
keys and its id), then **Set shortcut…**, **Add another shortcut…**, **Remove shortcut** or **Reset to
default**. In the dialog press the new keys (a second key makes a chord), then `Enter`. Kladde names the
command that already uses the key and offers to replace it, writes `keybindings.json` and applies it at
once. Plain letters are refused as the first key because they are for typing.

You can edit `keybindings.json` yourself (**Open keyboard shortcuts**) as well. Each command takes a key, a
list of keys, or `null` to unbind it; entries replace the keys the preset gives that command, everything not
listed keeps them. Every editing command is a command, so unbinding one really frees its key:

```json
{
  "file.new": ["Ctrl+N", "Ctrl+T"],
  "editor.sortLinesAscending": "Ctrl+Alt+O",
  "editor.toUpperCase": "Ctrl+K Ctrl+U",
  "tab.back": null
}
```

Entries that only repeat a command's built-in default are ignored while a preset is selected, so a
`keybindings.json` that lists every default (as older versions created) does not pin them.
## Grammar checking

Kladde can check grammar, style and spelling with [LanguageTool](https://languagetool.org). It is off until you
turn it on, and nothing is downloaded, started or sent anywhere before that.

Run **Toggle grammar checking (LanguageTool)** from the command palette (the state is remembered). Without a
server set up, Kladde offers three ways:

- **Download** (the default): Kladde downloads LanguageTool 6.8 and a Java runtime (Eclipse Temurin 21) once,
  about 300 MB (566 MB on disk), from Maven Central and the Eclipse Temurin releases on GitHub, into its data
  folder. Both files are checked against fixed SHA-256 checksums
  before they are unpacked; a download that does not match is deleted. **After the download nothing leaves your
  machine**: Kladde starts LanguageTool in the background with the first check (a few seconds; the status bar says
  "Starting LanguageTool…"), keeps it on a port of your own computer that no other machine can reach, stops it
  after 15 minutes without a check, when you turn checking off and when Kladde ends (also if it crashes), and
  starts it again when needed. While it runs it uses about 0.6–0.95 GB of RAM (Java heap limited to 768 MB).
  Progress shows in the status bar, a click on it cancels, and a download that is cancelled or fails leaves
  nothing half installed.
- **Use the public API**: your text is then **sent to a third party** (`https://api.languagetool.org`). Kladde asks
  for confirmation once, and the public API limits requests (about 20 a minute), so long documents are checked in
  pieces.
- **A server of your own**: set `languageToolServer` on the settings page (`Ctrl+Alt+S`), e.g.
  `http://localhost:8081` for the HTTP server from a LanguageTool download you run yourself. A server set there
  (your own or the public API) always wins; the local LanguageTool is not started while it is set. Empty the
  field to go back to the local one.

The **Spelling and grammar** section of the settings page shows the local LanguageTool (installed version and size,
running or not) with **Download** and **Remove**; the same commands are in the palette (**Download local
LanguageTool**, **Remove local LanguageTool**). Removing stops the server and deletes both folders.

Findings are underlined (red wavy: spelling, blue wavy: grammar, orange dotted: style). Hover one to read
the message and click a suggestion to apply it; it is a normal edit you can undo. **Ignore word** / **Ignore
rule** hides a finding until Kladde restarts. The status bar shows the number of findings.

- Only Markdown and plain text are checked, unless `languageToolAllFiles` is on. In Markdown, front matter,
  code, math, links' targets, HTML and URLs are left out.
- Kladde checks the paragraphs around the visible part of the document, about a second after you stop
  typing or scrolling. Unchanged paragraphs are remembered, so only edited ones are sent again.
- The language is detected automatically. Pick one for a file with **Set grammar checking language…**
  (remembered with the session), or put `lang: de` in the front matter of a Markdown file.
- If the server is unreachable or refuses, or the local LanguageTool cannot be started, Kladde reports it once,
  keeps your text as is and tries again later with growing pauses.
- It works next to the Windows spell checker; turn that off with **Toggle spell checking** if the double
  underlines bother you.

## Settings

**Settings** in the command palette, or `Ctrl+Alt+S`, opens the settings page: a tab with every setting in
sections (editor, appearance, Markdown preview, large files, keyboard, spelling and grammar, updates, Windows
integration), a search box (it matches the label, the description and the setting's name), a switch, number box,
list or text box per setting, a mark on the ones that differ from the default and **Reset to default** for each.
Changes are written to `settings.json` at once and applied at once; entries Kladde does not know stay in the file,
and a setting set back to its default is removed from it. `Escape` clears the search, then returns to the previous
tab. The page also links to `settings.json`, the shortcut editor and `theme.css`. Above the search, which does
not filter it, a header shows the running version with a link to its release notes, **Check now**, the result of
the check (up to date, an update with **Update now** or **Download**, or the error) and when the last check
completed.

**Open settings (settings.json)** in the command palette opens the file itself; saving it applies the changes, and
the page shows them. The table lists every setting:

| Setting | Default | |
|---|---|---|
| `fontFamily`, `fontSize` | JetBrains Mono, `14` | editor font |
| `fontLigatures` | `true` | ligatures such as `=>` and `!=` |
| `uiFontFamily` | Inter | interface font |
| `theme` | `mocha` | `mocha`, `macchiato`, `frappe`, `latte` or `system` (follow Windows); `dark` and `light` still work as names for Mocha and Latte |
| `themeLight`, `themeDark` | `latte`, `mocha` | the flavors `system` uses while Windows is in light or dark mode |
| `accent` | `rosewater` | `rosewater`, `flamingo`, `pink`, `mauve`, `red`, `maroon`, `peach`, `yellow`, `green`, `teal`, `sky`, `sapphire`, `blue` or `lavender` |
| `tabSize`, `insertSpaces` | `4`, `true` | |
| `wordWrap`, `lineNumbers`, `highlightActiveLine` | `false`, `true`, `true` | |
| `spellCheck` | `false` | can also be toggled from the command palette |
| `grammarCheck` | `false` | grammar checking at start; toggled from the command palette; offers to download LanguageTool on first use |
| `languageToolServer` | `""` | address of a LanguageTool server of your own, e.g. `http://localhost:8081`, or `https://api.languagetool.org`; empty means the local LanguageTool that Kladde downloads, starts and stops itself |
| `languageToolLanguage` | `auto` | `auto` detects the language, or a code such as `de-DE` or `en-GB` |
| `languageToolVariants` | `en-US,de-DE` | variants preferred when the language is detected (`en` can be US, UK, …) |
| `languageToolAllFiles` | `false` | check every text file, not only Markdown and plain text |
| `markdownPreview` | `split` | how Markdown files open: `split`, `only` or `off` |
| `pasteImageFolder` | `assets` | folder for pasted images, relative to the Markdown file |
| `largeFileThresholdMB` | `32` | larger files open in the large file view |
| `keymap` | `default` | base for the keyboard shortcuts: `default`, `notepad++` or `vscode` |
| `offerDefaultEditor` | `true` | offer once at start to register Kladde as a default editor candidate |
| `checkForUpdates` | `true` | look for a newer version at start and every six hours (never more than once an hour, contacts GitHub); the command and **Check now** work either way |

Settings, keyboard shortcuts, the custom theme, the session, the time of the last update check, backups of
unsaved text and the downloaded LanguageTool (`languagetool/`, `jre/`) live in
`%APPDATA%\io.github.lukasdoubleu.kladde`.

### Themes

The `theme`, `themeLight`, `themeDark` and `accent` settings pick a built-in look; the window's title bar follows
(light for Latte, dark for the others). An unknown name is reported and replaced by the default. The light theme
that older versions shipped was replaced by Latte, so `"theme": "light"` now shows Latte.

For anything else, run **Open custom theme (theme.css)** in the command palette. It creates `theme.css` in the
config folder with every variable listed (commented out, with the values of the current theme). The file is loaded
after the built-in theme, so it can override any variable, and saving it applies it immediately.
Everything is colored through these CSS variables: the editor, gutters, search panel, preview (including code
blocks), Mermaid diagrams, compare view, status bar, dialogs, picker and large file viewer.

```css
:root {
  --ctp-base: #1a1b26;        /* retints every surface that is built from the palette */
  --accent: #ff9e64;
  --tok-keyword: #bb9af7;
}
```

| Variables | Used for |
|---|---|
| `--ctp-rosewater` … `--ctp-crust` (26) | the Catppuccin palette; all roles below are built from it. `--ctp-accent` is the chosen accent |
| `--bg`, `--bg-alt`, `--bg-hover`, `--border` | editor and preview background; bars, panels and dialogs; hovered and selected rows; lines |
| `--fg`, `--fg-dim` | text; secondary text, icons |
| `--accent`, `--accent-fg`, `--caret` | accent (focus, selected rows, buttons, diagram borders); text on the accent; text cursor |
| `--link`, `--error`, `--dirty`, `--banner` | links in dialogs; errors; the unsaved-changes mark; background of the "file changed" banner |
| `--selection`, `--selection-match`, `--active-line`, `--bracket-match`, `--special-char` | selection, other occurrences of the selection, current line, matching bracket, control characters |
| `--line-number`, `--active-line-number` | gutter |
| `--search-match`, `--search-match-border`, `--search-match-selected` | find matches |
| `--diff-del-bg`, `--diff-del-text`, `--diff-del-mark`, `--diff-add-bg`, `--diff-add-text`, `--diff-add-mark` | compare view: changed lines, changed words, markers |
| `--paper`, `--paper-text`, `--paper-insert`, `--paper-delete` | Word viewer: the page and its default text color (white and black in every theme), tracked insertions and deletions |
| `--tok-keyword`, `--tok-string`, `--tok-escape`, `--tok-number`, `--tok-comment`, `--tok-function`, `--tok-type`, `--tok-property`, `--tok-variable`, `--tok-operator`, `--tok-punctuation`, `--tok-meta`, `--tok-heading`, `--tok-link`, `--tok-invalid`, `--tok-inserted`, `--tok-deleted`, `--tok-date`, `--tok-warn` | syntax highlighting in the editor and in code blocks of the preview |

Colors can be written in any CSS syntax. Fonts are not part of the theme: use `fontFamily` and `uiFontFamily`
in `settings.json`. If you set `--accent` yourself, also set `--accent-fg` to a readable text color on it.

## Building

Requirements: [Node.js](https://nodejs.org) 20+, [Rust](https://rustup.rs) (stable, MSVC toolchain) and the
Visual Studio C++ Build Tools.

```sh
npm install
npm run tauri dev     # run with hot reload
npm run tauri build   # release build and installer
npm run check         # type-check the frontend
cd src-tauri && cargo test
```

## Feedback

Bugs and feature requests go to [issues](https://github.com/LukasDoubleU/Kladde/issues); there are forms for both. The
version number is at the top of the settings page (`Ctrl+Alt+S`). Do not attach files with private content. Security
problems are reported privately, see [SECURITY.md](SECURITY.md). Requests that do not fit the scope above may be
declined.

## Contributing

Commit messages follow [Conventional Commits](https://www.conventionalcommits.org), e.g.
`feat(preview): render Mermaid diagrams` or `fix: keep the cursor when reloading a file`. `npm install`
sets up a commit-msg hook that checks this, and CI checks it again. Versions follow
[Semantic Versioning](https://semver.org) and are derived from these messages: releases are created on demand
by the Release workflow, which also writes the [changelog](CHANGELOG.md).

How Kladde is built, how it is tested and how work is organized is described in [docs/](docs/architecture.md)
(architecture, decisions, testing, development, roadmap); [CLAUDE.md](CLAUDE.md) is the short version for coding
agents.

## How it works

[Tauri 2](https://v2.tauri.app) with a Rust core for file I/O, encodings, the large file viewer and the
session; [CodeMirror 6](https://codemirror.net) as the editor; [Svelte 5](https://svelte.dev) for the
interface; [markdown-it](https://github.com/markdown-it/markdown-it) and
[DOMPurify](https://github.com/cure53/DOMPurify) for the preview, with
[Mermaid](https://mermaid.js.org) and [KaTeX](https://katex.org) loaded on demand, and
[Prettier](https://prettier.io) and [sql-formatter](https://github.com/sql-formatter-org/sql-formatter) for
formatting, and [docx-preview](https://github.com/VolodymyrBaydalka/docxjs) for Word documents. All open text tabs share one editor
view and keep their own state, including undo history, so switching tabs is instant.

## Roadmap

Planned features and ideas are tracked as [issues](https://github.com/LukasDoubleU/Kladde/issues), among them
code signing and more formatters (TOML); see also [docs/roadmap.md](docs/roadmap.md).

## License

[MIT](LICENSE). Kladde bundles JetBrains Mono and Inter under the
[SIL Open Font License](https://openfontlicense.org); the color palette is
[Catppuccin](https://github.com/catppuccin/catppuccin) (MIT). The Word viewer uses
[docx-preview](https://github.com/VolodymyrBaydalka/docxjs) (Apache-2.0) and [JSZip](https://stuk.github.io/jszip/)
(used under its MIT license).
