// Preview: Mermaid diagrams and KaTeX math. Needs a debug build:
//   npx tauri build --debug --no-bundle && npm run test:e2e
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { launch, removeProfile, tempProfile, writeFixture } from "./kladde.mjs";

const profile = tempProfile("kladde-preview");
const second = tempProfile("kladde-preview2");
const third = tempProfile("kladde-preview3");
writeFixture(join(third, "data"), "settings.json", JSON.stringify({ markdownPreview: "only" }));
// The tests look at the preview pane, which is not open by default.
for (const dir of [profile, second]) writeFixture(join(dir, "data"), "settings.json", JSON.stringify({ markdownPreview: "split" }));
after(() => Promise.all([removeProfile(profile), removeProfile(second), removeProfile(third)]));

const DOC = `# Diagrams and math

Inline math $E = mc^2$ and a price of $5 and $10 stay apart.

$$
\\int_0^1 x^2 \\, dx = \\frac{1}{3}
$$

\`\`\`math
\\sqrt{a^2 + b^2}
\`\`\`

\`\`\`mermaid
flowchart LR
  A[Edit] --> B{Preview}
  B -->|valid| C[Diagram]
  B -->|invalid| D[Error box]
\`\`\`

\`\`\`mermaid
flowchart LR
  A -->
  this is not a diagram ((
\`\`\`

\`\`\`js
const code = "stays highlighted";
\`\`\`
`;

test("renders Mermaid diagrams, math and error boxes", async () => {
  const file = writeFixture(profile, "diagrams.md", DOC);
  const app = await launch({ port: 9346, profile, files: [file] });
  try {
    await app.waitFor("document.querySelector('.tab.active .title')?.textContent === 'diagrams.md'");
    // Diagram and math chunks are loaded on demand, so give them time.
    await app.waitFor("document.querySelectorAll('.markdown .mermaid-block svg').length === 1", 20000);
    await app.waitFor("document.querySelector('.markdown .mermaid-error')", 20000);
    await app.waitFor("document.querySelectorAll('.markdown .katex').length >= 3", 20000);

    const result = await app.eval(`({
      svgs: document.querySelectorAll('.markdown .mermaid-block svg').length,
      labels: [...document.querySelectorAll('.markdown .mermaid-block svg')].map((s) => s.textContent).join(' '),
      error: document.querySelector('.markdown .mermaid-error pre')?.textContent ?? '',
      katex: document.querySelectorAll('.markdown .katex').length,
      display: document.querySelectorAll('.markdown .katex-display').length,
      price: [...document.querySelectorAll('.markdown p')].some((p) => p.textContent.includes('$5 and $10')),
      lines: [...document.querySelectorAll('.markdown .mermaid-block, .markdown .math-block')].every((e) => e.dataset.line !== undefined && e.dataset.line !== ''),
      highlighted: document.querySelectorAll('.markdown pre code span').length > 0,
    })`);
    assert.equal(result.svgs, 1);
    assert.match(result.labels, /Preview/);
    assert.notEqual(result.error, "");
    assert.equal(result.katex, 3, "one inline and two display formulas");
    assert.equal(result.display, 2);
    assert.ok(result.price, "prices are not math");
    assert.ok(result.lines, "diagrams and display math keep data-line for scroll sync");
    assert.ok(result.highlighted, "other code blocks are still highlighted");

    // The profile is deleted afterwards, so the screenshot goes next to it.
    const shot = join(tmpdir(), "kladde-preview-dark.png");
    await app.screenshot(shot, { width: 1000, height: 900 });
    console.log("screenshot:", shot);
  } finally {
    await app.kill();
  }
});

test("a diagram follows edits and the theme", async () => {
  const file = writeFixture(second, "edit.md", "```mermaid\nflowchart LR\n  A --> B\n```\n");
  const app = await launch({ port: 9376, profile: second, files: [file] });
  try {
    await app.waitFor("document.querySelectorAll('.markdown .mermaid-block svg').length === 1", 20000);
    const fill = () => app.eval(`getComputedStyle(document.querySelector('.markdown .mermaid-block svg .node rect, .markdown .mermaid-block svg .node polygon')).fill`);
    const dark = await fill();

    // Typing at the end of the file changes the diagram source.
    await app.click(".cm-content");
    await app.key("Ctrl+Home");
    await app.key("Down");
    await app.key("End");
    await app.type("\n  B --> C");
    await app.waitFor("document.querySelector('.markdown .mermaid-block svg')?.textContent.includes('C')", 20000);

    // Switching the theme redraws with the light palette (what the theme setting does: attribute and event).
    await app.eval(`document.documentElement.dataset.theme = 'latte'; window.dispatchEvent(new Event('kladde-theme'))`);
    await app.waitFor(
      `getComputedStyle(document.querySelector('.markdown .mermaid-block svg .node rect, .markdown .mermaid-block svg .node polygon')).fill !== ${JSON.stringify(dark)}`,
      20000,
    );
  } finally {
    await app.kill();
  }
});

/** Clicks the tab with that title and waits until it is the active one. */
async function activate(app, title) {
  const { x, y } = await app.eval(`(() => {
    const tab = [...document.querySelectorAll('.tab')].find((t) => t.querySelector('.title')?.textContent === ${JSON.stringify(title)});
    const r = tab.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);
  for (const type of ["mousePressed", "mouseReleased"]) {
    await app.cdp.send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
  }
  await app.waitFor(`document.querySelector('.tab.active .title')?.textContent === ${JSON.stringify(title)}`);
}

test("the preview-only view keeps its scroll position per tab across tab switches (issue #44)", async () => {
  const long = (name) => `# ${name}\n\n` + Array.from({ length: 200 }, (_, i) => `Paragraph ${i + 1} of ${name}.\n`).join("\n");
  const a = writeFixture(third, "a.md", long("a"));
  const b = writeFixture(third, "b.md", long("b"));
  const plain = writeFixture(third, "plain.txt", "no preview here\n");
  const app = await launch({ port: 9508, profile: third, files: [a, b, plain] });
  try {
    const top = () => app.eval(`Math.round(document.querySelector('.preview')?.scrollTop ?? -1)`);
    const shows = (name) => app.waitFor(`document.querySelector('.preview .markdown h1')?.textContent === ${JSON.stringify(name)}`);
    const scrollTo = async (y) => {
      await app.eval(`document.querySelector('.preview').scrollTop = ${y}`);
      await app.waitFor(`Math.round(document.querySelector('.preview').scrollTop) === ${y}`);
      // The scroll event that remembers the position comes with the next frame.
      await app.eval(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))`);
    };

    await activate(app, "a.md");
    await shows("a");
    assert.equal(await app.eval(`!!document.querySelector('.cm-editor')?.offsetParent`), false, "preview only");
    await scrollTo(900);

    // To a tab without a preview (the pane is gone meanwhile) and back.
    await activate(app, "plain.txt");
    await app.waitFor(`!document.querySelector('.preview')`);
    await activate(app, "a.md");
    await shows("a");
    await app.waitFor(`Math.round(document.querySelector('.preview').scrollTop) === 900`);

    // To another preview-only tab (the same pane gets other content): each tab has its own position.
    await activate(app, "b.md");
    await shows("b");
    await app.waitFor(`Math.round(document.querySelector('.preview').scrollTop) === 0`);
    await scrollTo(400);
    await activate(app, "a.md");
    await shows("a");
    await app.waitFor(`Math.round(document.querySelector('.preview').scrollTop) === 900`);
    await activate(app, "b.md");
    await shows("b");
    await app.waitFor(`Math.round(document.querySelector('.preview').scrollTop) === 400`);
    assert.equal(await top(), 400);
  } finally {
    await app.kill();
  }
});
