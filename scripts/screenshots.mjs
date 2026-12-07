// Regenerates the screenshots in docs/ (used by the README) from the debug build, with an isolated profile and
// made-up demo files, so they contain nothing personal and look the same on every run:
//
//   npx tauri build --debug --no-bundle
//   node scripts/screenshots.mjs [outputDir]
//
// Output (default docs/): screenshot.png (Live Preview, several tabs), screenshot-preview.png (source and preview side
// by side) and screenshot-compare.png (Compare). Uses the e2e harness, so nothing is sent to the desktop and the
// window stays off screen; the native title bar is not part of the page and so not in the pictures. DevTools ports
// 9490 and 9491. PNGs above ~400 KB are reduced to 256 colors when ImageMagick (`magick`) is on the PATH.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { launch, removeProfile, tempProfile, writeFixture } from "../tests/e2e/kladde.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = resolve(process.argv[2] ?? join(root, "docs"));
mkdirSync(outDir, { recursive: true });

const WIDTH = 1600;
const HEIGHT = 1000;
const SCALE = 1.5; // 2400 x 1500 pixels: crisp text, still a reasonable file size
const MAX_BYTES = 400 * 1024;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const TRIP = `# Lisbon in five days

A rough plan for a long weekend, written in a hurry and *edited on the train*. Trams are covered in
[this guide](https://example.com/lisbon-trams); everything else is **flexible**.

## Before we go

- [x] Book the flights
- [x] Reserve the apartment in Alfama
- [ ] Buy a 72 hour transport card
- [ ] Print the museum tickets

## Itinerary

### Day 1: Alfama

#### Morning

Walk up to the castle before the crowds arrive, coffee at the viewpoint.

##### Getting there

Tram 28 takes ~~forty~~ twenty minutes if it runs at all.

###### Plan B

Walk. It is downhill on the way back.

| Day | Area | Budget |
|-----|------|-------:|
| 1 | Alfama | 70 |
| 2 | Belem | 95 |
| 3 | Sintra | 120 |

> Book the Sintra palace tickets a week ahead, they sell out.

\`\`\`bash
# Pastries first, then the rest
for stop in belem alfama chiado; do echo "visit $stop"; done
\`\`\`

Budget per day: $\\frac{420}{5} = 84$ EUR, plus the pastries.
`;

const SERVER_LOG = Array.from({ length: 60 }, (_, i) => {
  const second = String(i * 3).padStart(2, "0");
  const level = i % 17 === 9 ? "WARN" : i % 29 === 14 ? "ERROR" : "INFO";
  const text = {
    INFO: ["request served in 12 ms", "cache hit for /index", "session opened", "job finished"][i % 4],
    WARN: "slow response from upstream (850 ms)",
    ERROR: "connection reset by peer",
  }[level];
  return `2025-03-14 09:${String(10 + Math.floor(i / 20)).padStart(2, "0")}:${second} ${level} [worker-${(i % 3) + 1}] ${text}`;
}).join("\n") + "\n";

const BACKUP_PS1 = `# Copies the notes folder to the backup drive and keeps the last seven copies.
param(
    [string]$Source = "$HOME\\Documents\\Notes",
    [string]$Target = "D:\\Backup"
)

$stamp = Get-Date -Format "yyyy-MM-dd"
$dest = Join-Path $Target "notes-$stamp"

if (-not (Test-Path $Target)) {
    Write-Warning "Backup drive not found: $Target"
    exit 1
}

Copy-Item -Path $Source -Destination $dest -Recurse -Force
Get-ChildItem $Target -Directory |
    Sort-Object LastWriteTime -Descending |
    Select-Object -Skip 7 |
    Remove-Item -Recurse -Force

Write-Host "Backed up to $dest"
`;

const CONFIG_JSON = `{
  "name": "demo-service",
  "port": 8080,
  "logLevel": "info",
  "features": {
    "cache": true,
    "metrics": false
  },
  "upstreams": ["https://api.example.com", "https://backup.example.com"],
  "timeoutSeconds": 30
}
`;

// The script as it was before a few edits, for the Compare picture.
const BACKUP_OLD_PS1 = BACKUP_PS1.replace("D:\\Backup", "E:\\Backup")
  .replace('Write-Warning "Backup drive not found: $Target"\n    exit 1', 'Write-Host "no backup drive"\n    exit')
  .replace("-Skip 7", "-Skip 3")
  .replace('Get-Date -Format "yyyy-MM-dd"', 'Get-Date -Format "yyyyMMdd"')
  .replace("keeps the last seven copies", "keeps the last three copies");

const PLAN_MD = `# Project note: photo archive

Sort the scanned photos by year and keep one folder per year.

## Pipeline

\`\`\`mermaid
flowchart LR
  A[Scan] --> B[Rename]
  B --> C{Duplicate?}
  C -->|yes| D[Delete copy]
  C -->|no| E[Move to year folder]
\`\`\`

## Storage estimate

With $n$ photos of $s$ MB each the archive needs $n \\cdot s$ MB, so for 4000 photos:

$$
4000 \\cdot 3 = 12000 \\text{ MB} \\approx 11.7 \\text{ GB}
$$

## Open points

- [x] Pick a naming scheme
- [ ] Decide what to do with the blurry ones
- [ ] Back up the finished archive twice
`;

/** Makes the page this size and waits until fonts and layout have settled. */
async function frame(app) {
  await app.cdp.send("Emulation.setDeviceMetricsOverride", { width: WIDTH, height: HEIGHT, deviceScaleFactor: SCALE, mobile: false });
  await app.eval("document.fonts.ready.then(() => true)");
  await sleep(700);
}

async function shot(app, name) {
  const { data } = await app.cdp.send("Page.captureScreenshot", { format: "png" });
  const path = join(outDir, name);
  writeFileSync(path, Buffer.from(data, "base64"));
  if (statSync(path).size > MAX_BYTES) {
    try {
      execFileSync("magick", [path, "-dither", "None", "-colors", "256", `PNG8:${path}`], { stdio: "ignore" });
    } catch {
      console.warn(`${name} is larger than ${MAX_BYTES / 1024} KB and ImageMagick is not available to reduce it`);
    }
  }
  console.log(`${path}: ${Math.round(statSync(path).size / 1024)} KB`);
}

async function activate(app, title) {
  for (let i = 0; i < 8; i++) {
    if ((await app.state()).active === title) return;
    await app.key("Ctrl+Tab");
    await sleep(100);
  }
  throw new Error(`could not activate ${title}`);
}

/** Puts the cursor into the editor at the end of the first line that contains the text (no mouse). */
const cursorAfter = (app, needle) =>
  app.eval(`(() => {
    const view = document.querySelector('.cm-content').cmTile.view;
    const text = view.state.doc.toString();
    const at = text.indexOf(${JSON.stringify(needle)});
    const end = text.indexOf("\\n", at);
    view.dispatch({ selection: { anchor: end < 0 ? text.length : end } });
    view.focus();
  })()`);

async function main() {
  const demo = tempProfile("kladde-shots-files");
  const profileA = tempProfile("kladde-shots-a");
  const profileB = tempProfile("kladde-shots-b");
  try {
    // 1. Live Preview with several tabs, and the side-by-side preview. The preview pane is set to off explicitly (the default) so
    // that the first tab is Live Preview alone; the second picture turns it on for another file.
    mkdirSync(join(profileA, "data"), { recursive: true });
    writeFileSync(join(profileA, "data", "settings.json"), JSON.stringify({ markdownPreview: "off" }));
    const files = [
      writeFixture(demo, "trip-plan.md", TRIP),
      writeFixture(demo, "config.json", CONFIG_JSON),
      writeFixture(demo, "server.log", SERVER_LOG),
      writeFixture(demo, "backup.ps1", BACKUP_PS1),
      writeFixture(demo, "photo-archive.md", PLAN_MD),
    ];
    let app = await launch({ port: 9490, profile: profileA, files });
    try {
      await frame(app);
      await activate(app, "trip-plan.md");
      await app.waitFor("!!document.querySelector('.cm-editor.cm-live-preview')");
      await app.waitFor("!!document.querySelector('.katex')", 30000);
      await cursorAfter(app, "Walk up to the castle");
      await sleep(500);
      await shot(app, "screenshot.png");

      await activate(app, "photo-archive.md");
      await app.key("Ctrl+E"); // Source
      await app.waitFor("!document.querySelector('.cm-editor.cm-live-preview')");
      await app.key("Ctrl+Shift+V"); // side by side
      await app.waitFor("document.querySelectorAll('.markdown .mermaid-block svg').length === 1", 30000);
      await app.waitFor("document.querySelectorAll('.markdown .katex').length >= 3", 30000);
      await cursorAfter(app, "Sort the scanned photos");
      await sleep(600);
      await shot(app, "screenshot-preview.png");
    } finally {
      await app.close();
    }

    // 2. Compare: two versions of a script.
    const older = writeFixture(demo, "backup.old.ps1", BACKUP_OLD_PS1);
    const newer = writeFixture(demo, "backup.ps1", BACKUP_PS1);
    app = await launch({ port: 9491, profile: profileB, files: [older, newer] });
    try {
      await frame(app);
      await app.key("Ctrl+Shift+P");
      await app.type("compare with…");
      await app.key("Enter");
      await app.waitFor("document.querySelector('input[placeholder^=\"Compare \"]')");
      await app.type("backup.old.ps1");
      await app.key("Enter");
      await app.waitFor("document.querySelectorAll('.cm-mergeView .cm-changedLine').length > 0");
      await sleep(700);
      await shot(app, "screenshot-compare.png");
    } finally {
      await app.close();
    }
  } finally {
    await Promise.all([removeProfile(demo), removeProfile(profileA), removeProfile(profileB)]);
  }
}

await main();
