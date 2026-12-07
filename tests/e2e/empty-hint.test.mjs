// The hint over an empty untitled tab (issue #40): which keys it names, when it shows and when it does not. Needs a
// debug build: npx tauri build --debug --no-bundle && npm run test:e2e
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { launch, removeProfile, tempProfile, writeFixture } from "./kladde.mjs";

const HINT = ".empty-hint";
const hintText = (app) => app.eval(`document.querySelector('${HINT}')?.textContent.trim() ?? null`);
const activeTab = (name) => `document.querySelector('.tab.active .title')?.textContent === ${JSON.stringify(name)}`;

test("a new tab shows the hint with the keys in use; typing hides it, emptying brings it back", async () => {
  const app = await launch({ port: 9492, profile: tempProfile("kladde-hint-a") });
  try {
    await app.waitFor(`!!document.querySelector('${HINT}')`);
    assert.equal(await hintText(app), "Ctrl+Shift+P all commands · Ctrl+O open a file · or drop files here");

    // It is an overlay: not inside the editor's content (the text the tests and the user see), no mouse, themed.
    const look = await app.eval(`(() => {
      const hint = document.querySelector('${HINT}');
      const style = getComputedStyle(hint);
      const dim = getComputedStyle(document.documentElement).getPropertyValue('--fg-dim').trim();
      const probe = document.createElement('i');
      probe.style.color = dim;
      document.body.append(probe);
      const dimRgb = getComputedStyle(probe).color;
      probe.remove();
      const box = hint.getBoundingClientRect();
      const editor = document.querySelector('.cm-editor').getBoundingClientRect();
      return {
        inContent: !!hint.closest('.cm-editor'),
        pointerEvents: style.pointerEvents,
        color: style.color,
        dimRgb,
        fontFamily: style.fontFamily,
        covers: box.left <= editor.left + 1 && box.right >= editor.right - 1 && box.top <= editor.top + 1 && box.bottom >= editor.bottom - 1,
      };
    })()`);
    assert.equal(look.inContent, false, "outside the CodeMirror tree");
    assert.equal(look.pointerEvents, "none");
    assert.equal(look.color, look.dimRgb, "the dimmed text color of the theme");
    assert.match(look.fontFamily, /Inter/, "the interface font");
    assert.ok(look.covers, "over the editor area");
    assert.equal((await app.state()).text.trim(), "", "the hint is not document text");

    await app.type("x");
    await app.waitFor(`!document.querySelector('${HINT}')`);
    await app.key("Backspace");
    await app.waitFor(`!!document.querySelector('${HINT}')`);

    // Another new tab has it too, and so does the first when it is shown again (nothing is typed in it).
    await app.key("Ctrl+N");
    await app.waitFor(activeTab("new 2"));
    assert.ok(await hintText(app));
    await app.type("text");
    await app.waitFor(`!document.querySelector('${HINT}')`);
    await app.key("Ctrl+Shift+Tab");
    await app.waitFor(activeTab("new 1"));
    await app.waitFor(`!!document.querySelector('${HINT}')`);
    await app.key("Ctrl+Tab");
    await app.waitFor(activeTab("new 2"));
    assert.equal(await hintText(app), null, "the tab with text has none");
  } finally {
    await app.kill();
  }
});

test("the keys come from the bindings: a rebound palette and open command show their own keys", async () => {
  const dir = tempProfile("kladde-hint-b");
  writeFixture(join(dir, "data"), "keybindings.json", JSON.stringify({ "view.commandPalette": "Ctrl+Alt+K", "file.open": null }));
  const app = await launch({ port: 9493, profile: dir });
  try {
    await app.waitFor(`!!document.querySelector('${HINT}')`);
    // The palette keys of the default are gone, the open command has no key at all: its part is left out.
    assert.equal(await hintText(app), "Ctrl+Alt+K all commands · or drop files here");
  } finally {
    await app.kill();
    await removeProfile(dir);
  }
});

test("files and the other kinds of tabs never show it", async () => {
  const dir = tempProfile("kladde-hint-c");
  writeFixture(join(dir, "data"), "settings.json", JSON.stringify({ largeFileThresholdMB: 0.05 }));
  const empty = writeFixture(dir, "empty.txt", "");
  const text = writeFixture(dir, "full.txt", "some text\n");
  const large = writeFixture(dir, "large.log", "a line of a log file\n".repeat(4000));
  const app = await launch({ port: 9494, profile: dir, files: [empty, text, large] });
  try {
    await app.waitFor(activeTab("large.log"));
    await app.waitFor("!!document.querySelector('.large')");
    assert.equal(await hintText(app), null, "large file");
    await app.key("Ctrl+Shift+Tab");
    await app.waitFor(activeTab("full.txt"));
    assert.equal(await hintText(app), null, "file with text");
    await app.key("Ctrl+Shift+Tab");
    await app.waitFor(activeTab("empty.txt"));
    assert.equal(await hintText(app), null, "an empty file on disk is not an untitled tab");
    // A compare tab (a snapshot of two tabs) is another kind of tab.
    await app.key("Ctrl+Shift+P");
    await app.type("compare with…");
    await app.key("Enter");
    await app.waitFor("!!document.querySelector('input[placeholder^=\"Compare \"]')");
    await app.type("full.txt");
    await app.key("Enter");
    await app.waitFor(activeTab("empty.txt ↔ full.txt"));
    await app.waitFor("!!document.querySelector('.cm-mergeView')");
    assert.equal(await hintText(app), null, "compare tab");

    await app.key("Ctrl+Alt+S");
    await app.waitFor(activeTab("Settings"));
    assert.equal(await hintText(app), null, "settings page");
  } finally {
    await app.kill();
    await removeProfile(dir);
  }
});

test("after a restart the tab with text has none, and emptying it brings the hint back", async () => {
  const dir = tempProfile("kladde-hint-d");
  let app = await launch({ port: 9495, profile: dir });
  try {
    await app.waitFor(`!!document.querySelector('${HINT}')`);
    await app.type("kept text");
    await app.waitFor(`!document.querySelector('${HINT}')`);
    // The close is a hot exit: the tab (an empty untitled one is not saved) comes back with its text.
    await app.close();
    app = await launch({ port: 9492, profile: dir });
    await app.waitFor("document.querySelector('.cm-content')?.textContent === 'kept text'");
    assert.equal(await hintText(app), null, "the restored text is there");
    await app.key("Ctrl+A");
    await app.key("Delete");
    await app.waitFor(`!!document.querySelector('${HINT}')`);
  } finally {
    await app.kill();
    await removeProfile(dir);
  }
});
