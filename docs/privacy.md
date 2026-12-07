# Privacy

Kladde has no accounts, no telemetry, no analytics and no crash reporting. It does not collect data about you or your
files, and it has no server of its own. Your files, the session and the settings stay on your computer.

Kladde contacts other systems only in these cases:

| When | What is contacted | What is sent |
|---|---|---|
| **Update check** (on by default): a few seconds after start and every six hours while Kladde is open | GitHub, the release page of this repository | One request for `latest.json`. No identifier and nothing about your files; GitHub sees your IP address, as with any download. |
| **Installing an update**, after you click **Update now** | GitHub | The download of the installer. |
| **A Markdown preview that shows pictures from the web** (a file that contains `https://` images, while its preview is shown) | The servers named in that file | The request for each picture. |
| **Opening a link** (`Ctrl`+click, or a click in the preview) | Your browser or mail program opens it | Nothing from Kladde. |
| **Grammar checking, local** (off by default; you click to download) | Maven Central and the Eclipse Adoptium releases on GitHub, once | The download of LanguageTool and a Java runtime. After that the text is checked on your computer. |
| **Grammar checking with the public LanguageTool API** (off by default; asks once before the first use) | `api.languagetool.org`, or the server you set | The text being checked. See [LanguageTool's privacy policy](https://languagetool.org/legal/privacy). |

Turning things off:

- The automatic update check: set `checkForUpdates` to `false` on the settings page (`Ctrl+Alt+S`). The command
  **Check for updates** keeps working.
- Grammar checking is off until you turn it on, and sends text to another system only if you choose the public API
  or set a server of your own.

Details: [Updates](install-and-updates.md#updates), [Grammar checking](grammar.md). The project's website and this
repository are hosted by GitHub, whose [privacy statement](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement)
applies to visits there; the website sets no cookies and loads nothing from other sites.
