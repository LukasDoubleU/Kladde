<p align="center">
  <img src="assets/icon.svg" width="112" alt="Kladde icon">
</p>

<h1 align="center">Kladde</h1>

<p align="center">
  A lightweight text editor for Windows: a Notepad++ replacement with first-class Markdown.
</p>

<p align="center">
  <a href="https://kladde.lukasdoubleu.com"><b>kladde.lukasdoubleu.com</b></a> ·
  <a href="https://github.com/LukasDoubleU/Kladde/releases/latest">Download</a> ·
  <a href="docs/README.md">User guide</a>
</p>

> [!IMPORTANT]
> **Written by AI.** Kladde's code, tests and documentation are written by AI coding agents (Anthropic's Claude, via
> Claude Code), directed by me. I decide what gets built and I use it every day, but I do not review every line. It is
> tested (unit, Rust and end-to-end tests run on every change), but it is not hand-written: judge it accordingly.

> [!NOTE]
> **Windows only.** Kladde runs on Windows 10 and 11 (x64) only. There are no macOS or Linux builds: it uses Windows
> APIs directly.

<p align="center">
  <img src="docs/screenshot.png" alt="Kladde editing a Markdown file in Live Preview, with several other files open in tabs">
</p>

*Kladde* is German for a rough-draft notebook.

## What it is

Kladde is a text editor that opens quickly, opens anything and never loses what you typed. It is for the files you edit
in a plain editor every day: notes, Markdown, logs, configuration, scripts, a bit of code. It is a single small program
(the installer is about 7 MB), keyboard-driven but fully usable with the mouse, and safe by default: nothing leaves your
machine unless you turn it on. It is not an IDE: no project tree, no Git integration, no language servers, no
autocompletion and no plugins, on purpose.

- **Never loses text:** closing the window never asks, and every tab, saved or not, is there at the next start, even
  after a crash ([hot exit, backups and crash-safe saving](docs/features.md#files)).
- **Opens anything:** about 145 languages, any encoding, and multi-gigabyte logs that open at once
  ([large files](docs/features.md#files)).
- **Markdown, formatted:** edit it like in Obsidian with [Live Preview](docs/features.md#markdown), or side by side with a
  preview that draws Mermaid diagrams and math.
- **Compare:** a [built-in side-by-side diff](docs/features.md#compare) of two tabs, a tab and its file, or the clipboard.
- **Commands, not menus:** everything is in the command palette, with [keyboard presets](docs/shortcuts.md) for
  Notepad++ and VS Code users and a shortcut editor.
- **Looks:** [Catppuccin themes](docs/settings.md#themes) with your own colors in a `theme.css`.
- **Optional [grammar checking](docs/grammar.md)** with a LanguageTool that Kladde downloads and runs locally on
  request.

How it differs from Notepad++, and what is missing, is in [Features](docs/features.md#compared-with-notepad).

## Install

Download the latest version from [Releases](https://github.com/LukasDoubleU/Kladde/releases): the installer
(`…_x64-setup.exe`, installs for the current user without admin rights) or the portable `…_x64_portable.exe`.
Kladde needs 64-bit Windows 10 or 11 with WebView2, which ships with Windows 11. The files are not code-signed yet,
so SmartScreen may ask for confirmation on the first start. More in [Install and updates](docs/install-and-updates.md);
you can also [build it yourself](docs/development.md#setup).

## First steps

- `Ctrl+Shift+P` opens the command palette, which lists every command with its shortcut. Most things are only there.
- `Ctrl+Alt+S` opens the [settings page](docs/settings.md); `Ctrl+O` opens a file, `Ctrl+N` a new tab, and files can be
  dropped on the window.
- Closing the window never asks: all tabs come back at the next start ([hot exit](docs/features.md#files)).
- In a Markdown file, `Ctrl+E` switches [Live Preview](docs/features.md#markdown) on and off; `Ctrl+Shift+V` shows the
  side-by-side preview (the `markdownPreview` setting opens every Markdown file that way).
- Coming from Notepad++ or VS Code? Pick its keys with **Choose keyboard shortcut preset…** ([Shortcuts](docs/shortcuts.md)).
- Kladde checks GitHub for updates in the background and asks before installing one; it can be turned off
  ([Updates](docs/install-and-updates.md#updates)).

## Opinionated by design

I build Kladde for my own use, so its features and defaults follow my preferences: Windows only, English only,
Catppuccin-themed (a pastel color palette), my own choice of keyboard shortcuts, and only the features I need. That
keeps it small and consistent, and most of it should work as sensible defaults for others too: the keyboard presets,
the themes and `settings.json` cover the common differences. You are welcome to use it, but I may decline requests that
do not fit how I work, and there is no promise of support. Bug reports are welcome, see [Feedback](#feedback).

## Documentation

- **[User guide](docs/README.md)**: [features](docs/features.md), [shortcuts](docs/shortcuts.md),
  [settings and themes](docs/settings.md), [grammar checking](docs/grammar.md),
  [install and updates](docs/install-and-updates.md).
- **Developer docs** ([architecture](docs/architecture.md), [decisions](docs/decisions.md),
  [development](docs/development.md), [testing](docs/testing.md), [roadmap](docs/roadmap.md)): how Kladde is built, tested
  and released. Planned features and ideas are tracked as [issues](https://github.com/LukasDoubleU/Kladde/issues).

## Feedback

Bug reports and feature requests are very welcome: open an [issue](https://github.com/LukasDoubleU/Kladde/issues/new/choose),
there are forms for both. The version number is at the top of the settings page (`Ctrl+Alt+S`). Do not attach files
with private content. Security problems are reported privately, see [SECURITY.md](SECURITY.md). Requests that do not
fit the scope above may be declined.

## Contributing

**Pull requests from outside are closed; issues are how you contribute.** Kladde's code is written by AI agents under
my direction (see the note at the top), and I do not build or run code from people I do not know. So describe the bug
or the idea in an issue instead of sending a patch: a good report or a well-argued request is the most useful
contribution, and if it fits, it gets built. A short code snippet in an issue is fine as an illustration.

The repository is still open to read, fork and build under the [MIT license](LICENSE). How Kladde is built, tested
and released is in [docs/development.md](docs/development.md); [CLAUDE.md](CLAUDE.md) is the short version for coding
agents. Commits follow [Conventional Commits](https://www.conventionalcommits.org), versions
[Semantic Versioning](https://semver.org), and the Release workflow writes the [changelog](CHANGELOG.md).

## Privacy

Kladde collects no data; what it contacts and when, and how to turn that off, is in the
[privacy policy](docs/privacy.md).

## Built with

[Tauri 2](https://v2.tauri.app) (Rust core), [CodeMirror 6](https://codemirror.net) and [Svelte 5](https://svelte.dev);
see [docs/architecture.md](docs/architecture.md#stack-and-why) for the rest.

## License

[MIT](LICENSE). Kladde bundles JetBrains Mono and Inter under the
[SIL Open Font License](https://openfontlicense.org); the color palette is
[Catppuccin](https://github.com/catppuccin/catppuccin) (MIT). The Word viewer uses
[docx-preview](https://github.com/VolodymyrBaydalka/docxjs) (Apache-2.0) and [JSZip](https://stuk.github.io/jszip/)
(used under its MIT license). MDZip archives are read and written with
[mdzip-core](https://crates.io/crates/mdzip-core) (Apache-2.0).
