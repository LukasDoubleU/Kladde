# Install and updates

## Install

Download the latest version from [Releases](https://github.com/LukasDoubleU/Kladde/releases): the installer
(`…_x64-setup.exe`, installs for the current user without admin rights) or the portable `…_x64_portable.exe`.
Kladde needs 64-bit Windows 10 or 11 with WebView2, which ships with Windows 11. The files are not code-signed yet,
so SmartScreen may ask for confirmation on the first start. You can also [build it yourself](development.md#setup).

## Updates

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

## Saving to Documents is blocked

If Kladde can open files in Documents, Pictures or on the Desktop but not save there, the ransomware protection of
Windows (Controlled folder access) is probably on. It stops programs that Microsoft does not know as trusted, and
Kladde is not code-signed yet. Saving then fails with "access denied" (os error 5), and the **Save as** dialog of
Windows claims "File not found" for a new file. Kladde cannot change this itself; to allow it:

1. Open **Windows Security** > **Virus & threat protection** > **Manage ransomware protection**.
2. Choose **Allow an app through Controlled folder access** > **Add an allowed app** > **Recently blocked apps** and
   pick Kladde (or browse to its exe). This needs admin rights.
3. Restart Kladde. Unsaved text comes back.

The permission belongs to the location of the exe, so a portable exe that moves must be allowed again. On managed
computers the administrator may have to do this.

## Default editor and Explorer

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
