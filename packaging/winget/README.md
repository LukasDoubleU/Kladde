# Windows Package Manager (winget)

Goal: `winget install LukasDoubleU.Kladde` and `winget upgrade` work. winget has no registry of its own: a package
is a set of YAML manifests in the community repository [microsoft/winget-pkgs](https://github.com/microsoft/winget-pkgs),
added by pull request, checked by Microsoft's bots (they download the installer, run it silently in a VM and scan it)
and merged by a moderator, usually within a day or two.

`manifests/l/LukasDoubleU/Kladde/<version>/` holds the manifests of one version in the layout winget-pkgs uses
(version, installer and default locale file). It is the seed for the **first** submission and is not updated per
release: later versions are generated from the release by the automation below.

## What the manifest says, and why

| Field | Value | Why |
|---|---|---|
| `InstallerType` | `nullsoft` | Tauri's NSIS installer (`bundle.targets: ["nsis"]`). |
| `Scope` | `user` | `installMode: currentUser`: installs into `%LOCALAPPDATA%\Kladde`, no admin rights. |
| `InstallerSwitches` | `/S` (silent), `/D=<INSTALLPATH>` | The installer's silent mode. It starts nothing (only `/R` would). |
| `ProductCode` | `Kladde` | The installer's uninstall key is `HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\Kladde`: the **product name, not a GUID** (`UNINSTKEY` in Tauri's `installer.nsi`; komac's NSIS analysis of the real release gives the same). winget uses the key name to find the installed package. |
| `AppsAndFeaturesEntries` | name `Kladde`, publisher `LukasDoubleU` (`github` for 0.13.0), version = package version | What the installer writes (`DisplayName`, `Publisher`, `DisplayVersion`). Up to 0.13.0 the publisher was `github`, because Tauri takes it from the app identifier `io.github.lukasdoubleu.kladde` when `bundle.publisher` is not set; the 0.13.0 manifest in this folder keeps `github`, since that is what 0.13.0 writes. Later versions have `bundle.publisher: LukasDoubleU`, and the automation takes the publisher from the new installer: check that its pull request says `LukasDoubleU`. |
| `UpgradeBehavior` | `install` | Kladde updates itself, and the installer upgrades in place (silently, or with `/UPDATE` from the app's updater, it installs over the old files without running the old uninstaller, so the user's "Open with" registrations stay; `scripts/check-installer.ps1` checks both on every installer change). `uninstallPrevious` would run the old uninstaller without `/UPDATE` and drop them. After a self-update winget sees the new version through `DisplayVersion`, so nothing needs to be told to skip. |
| `MinimumOSVersion` | `10.0.17763.0` | The README promises Windows 10 or 11; 1809 is the oldest Windows 10 still serviced (LTSC) and WebView2-capable. The installer downloads the WebView2 runtime when it is missing. |
| `Architecture` | `x64` | The setup's NSIS stub is 32-bit (analysis tools report `x86`), the app inside is x64. |

The installer is not code-signed yet (issue #9). winget does not require it, but SmartScreen and the moderators'
scan are more likely to complain about a new, unsigned binary.

Check a manifest set without installing anything: `winget validate --manifest packaging/winget/manifests/l/LukasDoubleU/Kladde/<version>`.
Never run `winget install --manifest` or the installer on a machine that has Kladde installed: it is a per-user
install into the same folder and overwrites the installed copy and its uninstall entry.

## First submission (manual, once)

The automation below can only add versions to a package that already exists, so the package itself is added by hand:

1. Fork `microsoft/winget-pkgs` to your account.
2. Copy `manifests/l/LukasDoubleU/Kladde/<version>/` into the same path in a branch of the fork, commit
   (`New package: LukasDoubleU.Kladde version <version>`) and open a pull request against `microsoft/winget-pkgs`.
   Alternatively `komac new LukasDoubleU.Kladde --version <version> --urls "<installer url>|x64" --submit` does the
   same interactively.
3. Wait for the validation bot's labels. Fix what it asks for in the same pull request.
4. After the merge, check `winget search LukasDoubleU.Kladde` (the source index can take a few hours), and add the
   `winget install LukasDoubleU.Kladde` line to the README's Install section.

If the manifest needs a change for a newer release before the first submission, regenerate the seed from that release:
set the version, `InstallerUrl`, `InstallerSha256` (uppercase, from `SHA256SUMS.txt`), `ReleaseDate` and
`ReleaseNotesUrl`, then validate.

## Automation (every later release)

`.github/workflows/winget.yml` runs after the Release workflow published a (non-prerelease) release and opens the
winget-pkgs pull request for the new version with [komac](https://github.com/russellbanks/Komac) (a pinned version,
downloaded and checked against a pinned SHA-256). It copies the previous manifests, takes URL, hash, release date and
the Apps & features values from the new installer, and links the release notes. "Actions → Winget → Run workflow"
(input: the tag, e.g. `v0.14.0`) repeats a submission, for example after fixing the token.

It **skips with a notice** (the run stays green) when

- the repository secret `WINGET_TOKEN` is not set, or
- the package is not in winget-pkgs yet (komac can only add versions to existing packages: do the first submission
  by hand), or
- the tag is not a final `vX.Y.Z` release.

Pull requests of the automation go through the same validation and moderation as the first one. Check the first few of them (komac must keep `Architecture: x64`, `ProductCode: Kladde` and `UpgradeBehavior: install`).

### The token (`WINGET_TOKEN`)

1. A **fork of `microsoft/winget-pkgs`** under the account that owns the token (komac pushes its branch there and
   opens the pull request from it). Keep it; komac syncs it itself.
2. A **personal access token (classic)** of that account with the scope **`public_repo`** and nothing else
   (GitHub → Settings → Developer settings → Personal access tokens → Tokens (classic)). komac documents the classic token; a
   fine-grained one is limited to repositories the account owns and so cannot open the pull request in winget-pkgs. Give it an expiry you can live with
   (a yearly reminder); the workflow fails visibly once it has expired.
3. Store it as the repository secret **`WINGET_TOKEN`** (Settings → Secrets and variables → Actions → New repository
   secret). Never commit it or print it into a log.

The token can write to every public repository of that account, so use the account that owns Kladde only if that is
acceptable; a dedicated bot account with only the fork is the stricter choice.
