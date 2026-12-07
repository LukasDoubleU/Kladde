# Security policy

## Reporting a vulnerability

Please report security problems privately, not as a public issue: use **Report a vulnerability** on the
[Security tab](https://github.com/LukasDoubleU/Kladde/security/advisories/new) of this repository (GitHub's private
vulnerability reporting). Describe what you found, the Kladde version (top of the settings page) and, if you can, how to
reproduce it. Do not attach files with private content.

Kladde is a personal project maintained by one person in spare time: there is no promised response time and no bug
bounty. Reports are read, and confirmed problems are fixed in the next release.

## Supported versions

Only the latest release is supported. Kladde checks for updates by itself (see "Updates" in the
[Install and updates](docs/install-and-updates.md#updates)); fixes are not backported.

## What is in scope

Kladde runs entirely on your machine. The things that matter most: opening files from other people (Markdown preview,
Word documents and large files must not run code or load remote content), saving and the session files (no data loss, no
writing outside what you asked for), the update check and installer, and the optional download of LanguageTool. How
these are designed is described in [docs/architecture.md](docs/architecture.md) and [docs/decisions.md](docs/decisions.md).
