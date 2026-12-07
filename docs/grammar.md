# Grammar checking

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
