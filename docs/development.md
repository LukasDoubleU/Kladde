# Development

Outside pull requests are closed (the repository only accepts them from collaborators): bug reports and feature
requests come in as [issues](https://github.com/LukasDoubleU/Kladde/issues/new/choose) and are implemented here.
Code from outside is read, never checked out, built or run (see [CLAUDE.md](../CLAUDE.md)). This page describes how
the work is done.

## Setup

- Windows with Node.js 20+ (24 is used), Rust stable with the MSVC toolchain and the Visual Studio C++ Build Tools
  (VCTools workload). WebView2 ships with Windows 11.
- `npm install` also points `core.hooksPath` at `.githooks` (commit-msg check).
- First Rust build of a fresh checkout takes several minutes; `src-tauri/target` grows to ~5 GB per checkout.
- App builds: `npx tauri build --debug --no-bundle` for testing (fast, embeds the frontend), `npm run tauri dev`
  for hot reload, `npm run tauri build` for the optimized exe and installer (LTO, slow; normally only CI does it).
- A built exe is locked while it runs; stop running test instances before rebuilding.

## How work is organized

- Every feature or bug is a GitHub issue; commits reference it (`Refs #n`, the finishing one `Closes #n`).
- Larger batches were done with one agent per issue, each in its own git worktree and branch
  (`git worktree add -b issue/<n>-<slug> ../kladde-worktrees/issue-<n> main`), committing but not pushing. A
  coordinator reviews each branch, rebases it onto `main`, runs **all** checks (see [testing.md](testing.md)) on
  the combined state, fast-forwards `main`, pushes and removes the worktree. Merging one branch at a time keeps
  conflicts small.
- Give each parallel agent its own e2e ports and keep its edits to shared files additive (command list in
  `App.svelte`, `settings.svelte.ts`, the tables in the user guide, `package.json`).

### Typical merge conflicts

- `package-lock.json` / `Cargo.lock`: take `main`'s version, then `npm install` / let cargo update the lock (e.g.
  `cargo metadata`), and commit the result. Never hand-merge lockfiles.
- `package.json` / `Cargo.toml` dependency lists, the command list in `App.svelte`, the tables in the user guide, CLAUDE.md
  notes: usually "keep both sides".
- Beware "keep both" in CSS and settings: themes moved from `app.css` to `themes.css`, so colors added by an older
  branch to `app.css` belong into the role block of `themes.css`, and old duplicate setting definitions must go.
- After resolving: `npm run check` catches most leftovers.

## Screenshots for the README

`node scripts/screenshots.mjs [outputDir]` (after `npx tauri build --debug --no-bundle`) regenerates the pictures in
`docs/`: `screenshot.png` (Markdown in Live Preview with several tabs open), `screenshot-preview.png` (source and
preview side by side) and `screenshot-compare.png`. It drives the debug build through the e2e harness with an isolated
profile and made-up demo files (English, nothing personal), at 1600 x 1000 CSS pixels with a device scale factor of
1.5, Catppuccin Mocha with the default accent. The window stays off screen and gets no input from the desktop; the
native title bar is not part of the page and so not in the pictures. PNGs above about 400 KB are reduced to 256 colors
if ImageMagick (`magick`) is installed. Re-run it when the look of the UI changes, and look at the pictures before
committing them: they are public. It uses DevTools ports 9490 and 9491.

## Commits

- Conventional Commits, enforced by `.githooks/commit-msg` and CI (`scripts/check-commit-msg.sh`). Types and scopes
  are listed in CLAUDE.md. Commit bodies explain why.
- Commits that predate the convention (the first ones up to the README) appear as "Other changes" in the first
  changelog; public history is never rewritten.

## Releases

- Only through the **Release** workflow (Actions → Release → Run workflow, `bump`: auto/patch/minor/major,
  `prerelease`, `dry_run`). It runs on `windows-latest`, refuses other branches than `main`, and:
  1. computes the next version with git-cliff (`cliff.toml`; before 1.0 features and breaking changes bump the
     minor), fails if the tag exists (no new commits);
  2. sets it everywhere with `scripts/set-version.mjs` (package.json, package-lock.json, tauri.conf.json,
     Cargo.toml, Cargo.lock);
  3. type-checks, runs `cargo test`, builds (signed updater artifacts when the `TAURI_SIGNING_PRIVATE_KEY` secret
     exists, via `src-tauri/tauri.updater.conf.json`);
  4. collects `Kladde_X.Y.Z_x64-setup.exe`, `Kladde_X.Y.Z_x64_portable.exe`, `SHA256SUMS.txt` and, when signed,
     `…-setup.exe.sig` and `latest.json` (`scripts/make-update-manifest.mjs`);
  5. writes `CHANGELOG.md` and the release notes (git-cliff + `.github/release-footer.md`);
  6. commits `chore(release): vX.Y.Z` as github-actions[bot], tags, pushes to `main` and publishes the release.
- Before anything is committed or published, `scripts/check-installer.ps1` installs the built setup silently (`/S`, as
  winget does) on the runner, checks the exe, the uninstaller, the shortcuts and the per-user Apps & features entry (key
  `Kladde`, publisher from `bundle.publisher`), that nothing started, then uninstalls silently and checks that everything
  is gone, the installer's registry keys included. It refuses to run outside GitHub Actions
  (it would replace the developer's own installed copy). `installer.yml` runs it on a debug build in pull requests that
  touch the installer (`tauri.conf.json`, `src-tauri/windows/`, the script). There it also upgrades from the v0.13.0
  release (see below).
- **winget:** after a published, non-prerelease release the `winget` job (`winget.yml`, komac) opens the pull request
  that adds the version to microsoft/winget-pkgs. It needs the repository secret `WINGET_TOKEN`: a classic personal
  access token with the scope `public_repo` of an account that owns a fork of `microsoft/winget-pkgs`; without the
  secret, or while the package is not in winget-pkgs yet, it skips with a notice. The first version is submitted by
  hand from `packaging/winget/`, which also explains the manifest fields and the token in detail.
- When the workflow itself changed, run a **dry run** first: it does everything except commit/tag/publish and
  uploads the files and notes as an artifact.
- Don't push to `main` while a release runs: the release commit and tag are pushed atomically at the end and are
  rejected if `main` moved (then rerun the workflow). After a release, pull `main` (the bot commit) before
  continuing.
- The updater key pair: public key in `tauri.conf.json` (`plugins.updater.pubkey`), private key only as the
  repository secret. Never commit it, never replace it: installed copies could no longer update.
- `cliff.toml` gotcha: write regexes as TOML literal strings (`'^chore\(release\)'`); escaping in basic strings
  is easy to get wrong and silently changes the pattern.

## Website

`site/` is the one-page website (plain HTML and CSS, no build tools, no tracking, nothing loaded from other sites; the
two fonts are copies of the app's). `node scripts/build-site.mjs <version> [outDir]` assembles it: it adds the icon and
the README's screenshots (one source: `assets/` and `docs/`) and writes the version into the download links.
`pages.yml` publishes it to GitHub Pages when those files change on main and after every release (called by
`release.yml`). The custom domain is set in the repository's Pages settings; its DNS record is a CNAME to
`lukasdoubleu.github.io`.

## Installer and publisher

`bundle.publisher` (`LukasDoubleU`) is what Apps & features shows. Without it Tauri takes the second part of the
identifier, which was `github` up to v0.13.0. In Tauri's NSIS template (`installer.nsi`, tauri-cli 2.12.4) the
publisher, `MANUFACTURER`, is used for:

- the `Publisher` value of the Apps & features entry. The entry's key is `...\Uninstall\Kladde`, the product name, so
  an upgrade overwrites the same entry and there is exactly one;
- `HKCU\Software\<publisher>\Kladde`, whose default value is the install folder. It is read in `.onInit` (the default
  folder of the next install), by the reinstall page (the folder it hands the old uninstaller as `_?=`) and written
  by every install. The template deletes it only with the "delete app data" box, which a silent uninstall never ticks;
- nothing else: not the Start menu folder (`startMenuFolder` is unset, the shortcut is `Kladde.lnk` in Programs), not the
  updater's path.

An update (`/P /UPDATE`, what tauri-plugin-updater runs) or a silent install over an older version does not run the old
uninstaller at all: the new files go over the old ones, so the "Open with" registrations stay. Only the interactive
reinstall page uninstalls first (it is the default there), and that is the path that needs the folder from the key.

Changing the publisher therefore moves the folder key. `installer-hooks.nsh` hands it over (the names are written out
there because the hooks file comes before the template's definitions; `tests/unit/installer-config.test.mjs` pins them):
at the first page and again as the first section (silent installs skip pages) the old key's folder is copied to the new
key and becomes the default folder unless one was chosen with `/D=`; after the install the old key (and its parent when
empty) is deleted; the uninstaller removes both keys. The upgrade scenarios of `check-installer.ps1` prove it on a
runner: default folder through `/P /UPDATE` and `/S`, and a custom folder. The interactive reinstall page has no check.
The hand-over can be dropped once nobody runs v0.13.0 or older any more.

## Windows, WebView2 and Tauri pitfalls

- WebView2 handles browser accelerators (F5 reload, Ctrl+P print, Ctrl+F find bar, F7 caret browsing, Ctrl+wheel
  zoom) unless the page calls `preventDefault`; `App.svelte` swallows them and maps zoom to the editor font size.
- Tauri file drag and drop disables HTML5 drag and drop in the page (tabs are reordered with pointer events).
- A link, form or script in the preview must never navigate the window: `navigation.rs` cancels everything but the first load of
  the own origin (and unparseable URIs, in a raw WebView2 handler: Tauri allows those), the CSP has `form-action 'none'`, and WebView2's native context menu (Refresh, Back) is only left on editable
  text (`lib/native-menu.ts`). New UI that needs a context menu uses `ContextMenu.svelte`; the asset protocol scope lists
  image extensions only, so a new image type needs a glob in `tauri.conf.json` (and `IMAGE_EXTENSIONS`).
- The mouse back/forward buttons would navigate the WebView's history; they are captured (`button` 3/4).
- CodeMirror injects inline styles: the CSP needs `'unsafe-inline'` for styles and Tauri must not add hashes
  (`dangerousDisableAssetCspModification: ["style-src"]`).
- The page cannot reach arbitrary HTTP servers (CSP, CORS): such requests go through Rust commands.
- `Emulation.setFocusEmulationEnabled` and other CDP tricks only exist for tests; production code must not rely on
  them.
- `ReplaceFileW` fails on some file systems or locked files; `write_safely` then writes in place.
- `ReplaceFileW` is not one step: killed inside it, a process leaves the old file as `<name>~RF<hex>.TMP` and
  nothing under the name. Kladde's own files therefore use `write_atomic` (a plain rename over the old file). The
  user's files keep `ReplaceFileW` for their metadata, with `.<name>.kladde-old` as its backup name, and
  `finish_interrupted_save` puts the file back together at the next start (`files::swap_in`).
- Renaming a folder right after writing many files into it fails with "access denied" while a virus scanner still
  holds them (it happened on the first real install of the local LanguageTool): extract in place and write a marker
  last instead (`lt_install.rs`), and retry deletions.
- A Windows job object with `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` is how a child process is tied to Kladde (the
  local LanguageTool): the OS kills it when the handle closes, whatever way Kladde ends.

## Svelte 5 pitfalls

- Never put CodeMirror objects (`EditorView`, `EditorState`, merge views) into `$state`; keep them in plain maps or
  plain class fields.
- Objects pushed into a `$state` array are proxied; mutate the element taken from the array (`this.tabs.find(…)`,
  `workspace.active`), not the original object you pushed.
- When building objects from partial input, put defaults first and computed values after the spread: an explicit
  `id: undefined` in the input once overwrote generated ids, so every tab had the same key and the keyed `each`
  threw (`each_key_duplicate`), freezing the UI.
- `$effect`s that call into CodeMirror can pick up reactive reads from inside the dispatch; wrap such calls in
  `untrack`.
- Frontend errors go to `window.onerror` → `frontend_log` (stderr of a debug build) and an error notice; error
  notices are also logged, which helps when testing a debug build.

## Adding things

- **Setting:** `Settings` + `defaultSettings` + its entry in `SETTING_META` (group, label, description, control) in
  `settings-schema.ts` (flat, typed: `loadSettings` ignores values of the wrong type; a missing `SETTING_META` entry
  does not compile and fails `tests/unit/settings.test.mjs`), the settings table in [settings.md](settings.md), and wherever it applies (often an `$effect` in `App.svelte` or
  `applyViewOptions`).
- **Command:** an action in `App.svelte` (or `editorCommands` in `editor-actions.ts` for text commands) with a
  stable id, a label and default keys that don't clash (`tests/unit/keys.test.mjs` checks). the shortcut table in [shortcuts.md](shortcuts.md)
  for important ones.
- **Language:** `@codemirror/language-data` covers most; extension overrides and own stream parsers live in
  `languages.ts`. Formatters are mapped by language name in `formatters.ts`.
- **Colored UI:** a role variable in `themes.css` (built from the palette), `THEME_VARIABLES` in `theme.ts`, the theming
  table in [settings.md](settings.md#themes); never literal colors in components.
- **New LanguageTool or Java version:** change the version, URL, SHA-256 and size constants in `lt_install.rs`.
  - LanguageTool: take the version from Maven Central's `maven-metadata.xml` for
    `org.languagetool:languagetool-standalone` (`https://repo1.maven.org/maven2/org/languagetool/languagetool-standalone/maven-metadata.xml`),
    the zip from `…/<version>/languagetool-standalone-<version>.zip` (permanent URLs) and the hash from the
    `.zip.sha256` file next to it; download the zip once and check that the hash matches, the top folder is
    `LanguageTool-<version>/` and the Java requirement in [grammar.md](grammar.md) still fits the bundled JRE.
  - Java: an LTS Temurin JRE zip from the adoptium GitHub releases, with the hash from its `.sha256.txt`.
  - Then re-measure memory and startup with a manual run (docs/architecture.md, "Heap and measurements") and update the
    numbers in grammar.md, decisions.md and the architecture notes. Old versions are removed on the next install
    automatically.
- **Big dependency:** dynamic `import()` at the point of use, and report the chunk size (`npm run build`).
