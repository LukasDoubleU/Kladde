# Shortcuts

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
| `F2` | Rename the file (the tab's title becomes a text field) |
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

## Presets

The `keymap` setting (or **Choose keyboard shortcut preset…** in the command palette) picks the base keys:

| Preset | |
|---|---|
| `default` | The table above: VS Code and CodeMirror keys, plus `Ctrl+T`, `F5` and `Alt+Left` / `Alt+Right`. |
| `notepad++` | Notepad++'s keys: `Ctrl+D` duplicates the line, `Ctrl+L` cuts it, `Ctrl+Shift+L` deletes it, `Ctrl+Shift+Up` / `Down` move lines, `Ctrl+J` joins, `Ctrl+Q` / `Ctrl+Shift+Q` comment, `Ctrl+K` / `Ctrl+Shift+K` add / remove line comments, `Ctrl+U` / `Ctrl+Shift+U` lower / upper case, `Ctrl+B` matching bracket, `Alt+0` / `Alt+Shift+0` fold / unfold all, `Ctrl+R` reload, `Ctrl+Alt+S` save as, `Ctrl+Shift+S` save all (so the settings page has no key here; use the command palette). `Ctrl+T`, `F5` and `Alt+Left` / `Alt+Right` stay for mouse gestures. |
| `vscode` | VS Code's keys: `Ctrl+D` selects the next occurrence, `Ctrl+Shift+K` deletes the line, `Ctrl+L` selects it, and the `Ctrl+K` chords `Ctrl+K Ctrl+C` / `Ctrl+K Ctrl+U` (add / remove line comment), `Ctrl+K Ctrl+0` / `Ctrl+K Ctrl+J` (fold / unfold all), `Ctrl+K Ctrl+X` (trim trailing whitespace), `Ctrl+K V` (preview), `Ctrl+K Ctrl+S` (change a shortcut) and `Ctrl+,` (settings page, besides `Ctrl+Alt+S`). |

## Chords

A key can be several combinations in a row, written with spaces: `Ctrl+K Ctrl+C`. After the first one the
status bar says what Kladde waits for; the chord is cancelled by `Esc` or after two seconds, and the first
key does nothing else meanwhile. A key cannot be a command and the start of a chord at the same time: the
chord wins, and the shortcut editor warns about it.

## Changing shortcuts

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
