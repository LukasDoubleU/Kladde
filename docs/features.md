# Features

Everything Kladde can do, by area. The commands named here are in the command palette (`Ctrl+Shift+P`); the keys are
listed in [Shortcuts](shortcuts.md).

## Scope

Kladde is a text editor for Windows that opens quickly, opens anything, and never loses what you typed. It is for the
files you edit in a plain editor every day: notes, Markdown, logs, configuration, scripts, a bit of code. It
highlights about 145 languages, handles any encoding and multi-gigabyte logs, and edits Markdown formatted, like in
Obsidian, while the file stays plain Markdown. It is a single small program (the installer is about 7 MB); closing the
window never asks, and every tab, saved or not, is there at the next start.

**It is:** single files in tabs, a command palette for everything, keyboard-driven but fully usable with the mouse,
safe by default (crash-safe saving, backups of unsaved text, nothing leaves your machine unless you turn it on).

**It is not:** an IDE. There is no project tree, no Git integration, no language servers, no autocompletion and no
plugin system, on purpose. If you want those, you want a different editor.

## Compared with Notepad++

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

![Kladde with a Markdown file and its preview side by side: Mermaid diagram, math and task list](screenshot-preview.png)

## Editing

- Tabs of single files: open from Explorer, the command line, drag and drop or `Ctrl+O`. A second launch
  hands its files to the running window. The window title shows the active file's full path, as in Notepad++.
- An empty new tab shows a quiet hint with the keys for all commands and for opening a file (the keys you have bound,
  not fixed ones) and says that files can be dropped on the window. It goes away as soon as you type and comes back if
  you empty the tab again; saved files and the other kinds of tabs never show it.
- Syntax highlighting for ~145 languages, detected by extension, file name and shebang line. Grammars load
  on demand; batch files and logs have built-in highlighters too.
- Multiple cursors (`Ctrl`+click), column selection (`Alt`+drag), find and replace with regex, go to line, word wrap.
- Links open with `Ctrl`+click, in every file type: `http://`, `https://` and `mailto:` URLs (underlined while `Ctrl` is
  held), and in Markdown also `[text](target)` links and images, `<https://…>` autolinks, `#headings` and relative
  files, which open in Kladde. **Open link at cursor** in the command palette does the same from the keyboard.
- Line commands (duplicate, move, join, sort, comment, upper / lower case, …), all in the command palette and
  all rebindable. Keyboard shortcut presets (Notepad++, VS Code), chords such as `Ctrl+K Ctrl+C` and a shortcut
  editor in the command palette; see [Shortcuts](shortcuts.md).
- Format document or selection (`Shift+Alt+F`) picks the formatter from the tab's language: JSON (numbers and
  strings stay exactly as written; also *Minify JSON*), XML and SVG (own formatter, text, comments and CDATA
  untouched), SQL (sql-formatter, dialect from the language), JavaScript, TypeScript, JSX, TSX, CSS, SCSS,
  LESS, HTML, Vue, Markdown and YAML (Prettier). With a selection only those lines are formatted; indentation
  follows the tab settings. The formatters load on first use, so they cost nothing at startup.
- Optional spell checking with the Windows dictionaries.
- Optional grammar and style checking with [LanguageTool](https://languagetool.org), which Kladde downloads and
  runs locally on request (see [Grammar checking](grammar.md)).

## Compare

- Side-by-side diff of two open tabs, a tab and its file on disk, or a tab and the clipboard
  (**Compare with…** in the command palette). Changed lines and the changed words in them are marked;
  both sides are highlighted with the file's language.
- `F7` / `Shift+F7` jump to the next / previous change. Options for ignoring whitespace and case, and an
  inline view with the removed lines above the added ones.
- When a file with unsaved changes also changed on disk, the banner offers **Compare**.
- Compare tabs are snapshots and read-only; they are not restored after a restart.

![Compare of two versions of a script, changed lines and words marked](screenshot-compare.png)

## Markdown

- A preview pane next to the editor or full size (`Ctrl+Shift+V`, off by default: set `markdownPreview` to open Markdown
  files with it), following the editor as you scroll. Links work in the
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
- Paste an image from the clipboard and it is saved next to the file (`assets/` by default) and linked. In a new note
  that has no file yet, Kladde offers to save it as an MDZip archive, which has room for the image.
- **MDZip archives (`.mdz`)**: one file that holds a Markdown note and its images
  ([the format](https://github.com/mdzip-project/mdzip-spec) is a ZIP file, so every ZIP program can open it). It opens
  and edits like a Markdown file, with its images in Live Preview and in the preview; nothing is unpacked to the disk.
  - A save replaces the note and leaves everything else in the archive as it is, byte for byte. A pasted image goes into
    the archive at once, under `images/`; its link is part of the text, which you save as usual.
  - **Convert to MDZip (embed linked images)** in the command palette makes `<name>.mdz` next to a saved Markdown file and
    opens it. The Markdown file and its images are not changed; images that are missing or on the web stay links.
  - **Save As** with the extension `.mdz` works from any text tab, and from an archive to a text file (which leaves the
    images behind, so Kladde asks). **Extract MDZip to folder…** writes everything into a new folder. **Remove unused
    images from archive…** lists the images that nothing mentions and asks.
  - An archive that breaks the rules of the format, is encrypted or is too large (above 256 MB, or its note above
    `largeFileThresholdMB` or 50 MB) is not opened as a note; **Open as text** shows its bytes, read-only. One with a damaged entry
    may open, but it cannot be saved; Save As gets the text out.
  - Not part of it: following links between several notes in an archive, a list of its files, and choosing which note to
    edit (Kladde shows the main one).
- **Paste Markdown into a new tab** (`Ctrl+N`, `Ctrl+V`) and the tab switches to Markdown by itself: highlighting and the
  preview as `markdownPreview` says (none by default). A notice says so and offers **Keep Plain Text**. Only the first paste into an
  empty untitled tab is looked at, and only text that clearly looks like Markdown (headings with text under them, fenced
  code, tables, links and images, lists with other signs, bold) counts; code, JSON, XML, logs, diffs, a plain list of
  bullets and text with a few `#` comments stay Plain Text. A language you picked yourself (also Plain Text), a tab
  with text and every file on disk are never switched.
- **Typed Markdown by hand?** Press `Ctrl+E` (Live Preview) or `Ctrl+Shift+V` (preview) in a Plain Text tab, new or a
  file: it switches to Markdown and shows that view, with **Back to Plain Text** in the notice. Tabs of other languages
  stay as they are.
- **Save as** on an untitled tab proposes the extension of its language: `new 1.md` for Markdown, the language's first
  extension for others, `.txt` for Plain Text.

## Files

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
- **Rename** (tab context menu "Rename…" above "Reveal in Explorer", command palette "Rename file", `F2`) turns the
  tab's title into a text field with the name before the last extension selected: `Enter` renames, `Esc` or clicking
  away cancels. The file is renamed inside its folder and never replaces anything: a name that is taken, a name
  Windows does not allow (empty, `\ / : * ? " < > |`, a trailing dot or space, `NUL`, `CON`, …) and a file another
  program holds open are refused with a notice and nothing changes. Spaces around the name are dropped. A change of letter case only (`notes.txt` to
  `Notes.txt`) works. The tab keeps its text, unsaved changes, undo history, cursor and place; the language follows
  the new extension like Save as does. The session is written at once, so unsaved changes also survive a restart right
  after. Works for text, large, image and Word document tabs; not for a tab without a file or whose file is gone.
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

## Windows

- **A tab moves into a window of its own**: drag it out of the tab bar and let go, or use **Move to new window** in
  the tab's context menu or the command palette ("Move tab to new window"; no default key, it can be given one).
  Dropped on another Kladde window, the tab moves there. `Esc` cancels a drag. The tab keeps everything: text, unsaved
  changes, undo history, cursor and place, language, encoding and line endings, read-only state, preview and Live
  Preview mode. Works for text, large file, image and Word document tabs, with or without a file; the settings page and
  compare tabs stay where they are. The only tab of a window can move into another window, not into a new one.
- The first window is the main one: closing it quits Kladde. Closing another window gives its tabs back to the main
  window, at the end of its tab bar and with their unsaved text; nothing is asked and nothing is closed. Closing the
  last tab of such a window closes it.
- Every window comes back at the next start, also after a crash, with its tabs, unsaved text, position and size. A
  window whose monitor is gone comes back on one that is there.
- A file is open in one window only: opening it again (`Ctrl+O`, a drop, Explorer, a link) brings
  that window and tab to the front. Files from Explorer open in the window used last.
- Settings, theme and keyboard shortcuts apply to all windows at once. Each window's title is the path of its tab.

## Look

- All four [Catppuccin](https://catppuccin.com) flavors (Mocha, Macchiato, Frappé, Latte) with a choice of the
  14 accent colors, optionally following the Windows light/dark setting; Mocha with Rosewater is the default.
  Your own colors go into a `theme.css` (see [Themes](settings.md#themes)).
- [JetBrains Mono](https://www.jetbrains.com/lp/mono/) with ligatures in the editor and
  [Inter](https://rsms.me/inter/) for the interface, both bundled.
- Zoom with `Ctrl`+wheel or `Ctrl+Plus` / `Ctrl+Minus`.
