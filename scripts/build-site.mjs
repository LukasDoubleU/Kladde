// Assembles the website for GitHub Pages: node scripts/build-site.mjs <version> [outDir]
//
// Copies site/ into outDir (default _site), adds the pictures the page shares with the README (they have one
// source: docs/ and assets/), and writes the version into the download links. No dependencies.
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const version = (process.argv[2] ?? "").replace(/^v/, "");
const out = resolve(process.argv[3] ?? join(root, "_site"));

if (!/^\d+\.\d+\.\d+$/.test(version)) {
  console.error("Usage: node scripts/build-site.mjs <version, e.g. 1.2.3> [outDir]");
  process.exit(1);
}

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
cpSync(join(root, "site"), out, { recursive: true });
for (const [from, to] of [
  ["assets/icon.svg", "icon.svg"],
  ["docs/screenshot.png", "screenshot.png"],
  ["docs/screenshot-preview.png", "screenshot-preview.png"],
  ["docs/screenshot-compare.png", "screenshot-compare.png"],
]) {
  cpSync(join(root, from), join(out, to));
}

const page = join(out, "index.html");
const html = readFileSync(page, "utf8");
if (!html.includes("__VERSION__")) {
  console.error("site/index.html has no __VERSION__ placeholder.");
  process.exit(1);
}
writeFileSync(page, html.replaceAll("__VERSION__", version));
// GitHub Pages would run the files through Jekyll otherwise.
writeFileSync(join(out, ".nojekyll"), "");
console.log(`Site for v${version} in ${out}`);
