# Settings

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
| `markdownPreview` | `off` | how Markdown files open: `off` (Live Preview or source only), `split` (source and preview side by side) or `only`; `Ctrl+Shift+V` changes it per tab |
| `pasteImageFolder` | `assets` | folder for pasted images, relative to the Markdown file |
| `largeFileThresholdMB` | `32` | larger files open in the large file view |
| `keymap` | `default` | base for the keyboard shortcuts: `default`, `notepad++` or `vscode` |
| `offerDefaultEditor` | `true` | offer once at start to register Kladde as a default editor candidate |
| `checkForUpdates` | `true` | look for a newer version at start and every six hours (never more than once an hour, contacts GitHub); the command and **Check now** work either way |

Settings, keyboard shortcuts, the custom theme, the session, the time of the last update check, backups of
unsaved text and the downloaded LanguageTool (`languagetool/`, `jre/`) live in
`%APPDATA%\io.github.lukasdoubleu.kladde`.

## Themes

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
