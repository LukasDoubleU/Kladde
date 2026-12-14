// Rename a file from its tab (issue #43): "Rename…" in the tab's context menu above "Reveal in Explorer", the command
// "Rename file" with F2, the title that turns into a text field (the name before the last extension selected, Enter
// renames, Esc or leaving cancels), the file renamed inside its folder and never over another, names Windows does not
// allow, a change of letter case only, what the tab keeps (text, undo history, dirty state, place), the language that
// follows the new extension like Save As, no "changed on disk" because of the rename, unsaved text that survives a
// restart right after it (text and large tabs), and every kind of tab with a file.
// Needs a debug build:
//   npx tauri build --debug --no-bundle && node --test tests/e2e/rename.test.mjs
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { launch, profileState, removeProfile, tempProfile, writeFixture } from "./kladde.mjs";
import { makeDocx } from "./docx-fixtures.mjs";

const profile = tempProfile("kladde-rename");
after(() => removeProfile(profile));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A folder of its own for the files of one test. */
function folder(name) {
  const dir = join(profile, "files", name);
  mkdirSync(dir, { recursive: true });
  return dir;
}

const names = (dir) => readdirSync(dir).sort();

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==",
  "base64",
);

/** Runs a body with Kladde started on the given files and a profile folder of its own. */
async function session({ port, paths, settings, dir = tempProfile("kladde-rename-run") }, body) {
  if (settings) writeFixture(join(dir, "data"), "settings.json", JSON.stringify(settings));
  const app = await launch({ port, profile: dir, files: paths });
  try {
    await body(app, dir);
  } finally {
    await app.kill().catch(() => {});
    await removeProfile(dir);
  }
}

/** The titles of the tabs that show one (the tab being renamed shows a field instead). */
const tabs = (app) => app.eval(`[...document.querySelectorAll('.tab')].map((t) => t.querySelector('.title')?.textContent ?? '<' + t.querySelector('input')?.value + '>')`);
/** The full path of each tab: its tooltip. */
const tooltips = (app) => app.eval(`[...document.querySelectorAll('.tab')].map((t) => t.getAttribute('title'))`);
const notice = (app) =>
  app.eval(`({ text: document.querySelector('.notice span')?.textContent ?? null, error: !!document.querySelector('.notice.error') })`);

async function waitNotice(app, includes) {
  await app.waitFor(`document.querySelector('.notice span')?.textContent.includes(${JSON.stringify(includes)})`);
}

/** Opens the context menu of the tab with this title (the same event a right click makes). */
async function openMenu(app, title) {
  await app.eval(`(() => {
    const tab = [...document.querySelectorAll('.tab')].find((t) => t.querySelector('.title')?.textContent === ${JSON.stringify(title)});
    const r = tab.getBoundingClientRect();
    tab.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 10, clientY: r.top + 10 }));
  })()`);
  await app.waitFor(`document.querySelector('.menu')`);
}

const menuItems = (app) =>
  app.eval(`[...document.querySelectorAll('.menu button')].map((b) => ({ label: b.textContent, disabled: b.disabled }))`);

async function clickMenuItem(app, label) {
  await app.eval(`[...document.querySelectorAll('.menu button')].find((b) => b.textContent === ${JSON.stringify(label)}).click()`);
}

/** Starts the rename of a tab through its context menu and waits for the field. */
async function renameViaMenu(app, title) {
  await openMenu(app, title);
  await clickMenuItem(app, "Rename…");
  await app.waitFor(`document.activeElement?.matches('.tab input.rename')`);
}

const field = (app) =>
  app.eval(`(() => {
    const i = document.querySelector('.tab input.rename');
    return i && { value: i.value, start: i.selectionStart, end: i.selectionEnd, focused: i === document.activeElement, inActive: !!i.closest('.tab.active') };
  })()`);

/** Types a name over the whole field (the field is focused) and presses Enter. */
async function submit(app, name) {
  await app.eval(`document.querySelector('.tab input.rename').select()`);
  await app.type(name);
  await app.key("Enter");
}

/** Clicks a tab (a real mouse click; tabs react to pointer events) and waits until it is the active one. */
async function activate(app, title) {
  const active = `document.querySelector('.tab.active .title')?.textContent === ${JSON.stringify(title)}`;
  for (let attempt = 0; ; attempt++) {
    const { x, y } = await app.eval(`(() => {
      const tab = [...document.querySelectorAll('.tab')].find((t) => t.querySelector('.title')?.textContent === ${JSON.stringify(title)});
      const r = tab.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    for (const type of ["mousePressed", "mouseReleased"]) {
      await app.cdp.send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
    }
    // The layout can still move right after the start: look again before giving up.
    try {
      return await app.waitFor(active, attempt < 2 ? 1500 : 5000);
    } catch (e) {
      if (attempt >= 2) throw e;
    }
  }
}

/** The editor holds the keyboard (after a rename, a cancel). */
const editorFocused = (app) => app.waitFor(`!!document.activeElement?.closest('.cm-content')`);

/** The native window title, as the page can ask for it. */
const windowTitle = (app) => app.eval(`window.__TAURI_INTERNALS__.invoke('plugin:window|title', { label: 'main' })`);

const sessionOf = (dir) => {
  try {
    return JSON.parse(readFileSync(join(dir, "data", "session.json"), "utf8"));
  } catch {
    return { tabs: [] };
  }
};

async function until(condition, what, timeout = 8000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (condition()) return;
    await sleep(50);
  }
  assert.fail(`timed out waiting for ${what}`);
}

const footer = (app) => app.eval(`document.querySelector('footer')?.textContent ?? ''`);
const languageOf = (app) => app.eval(`document.querySelector('footer button[title="Select language"]')?.textContent.trim() ?? null`);

test("the context menu renames a dirty text tab: file moved, title, tooltip and window title follow, everything else stays", async () => {
  const dir = folder("menu");
  writeFileSync(join(dir, "a.txt"), "alpha");
  writeFileSync(join(dir, "notes.v2.txt"), "beta");
  writeFileSync(join(dir, "c.txt"), "gamma");
  const paths = ["a.txt", "notes.v2.txt", "c.txt"].map((n) => join(dir, n));
  await session({ port: 9500, paths }, async (app) => {
    await activate(app, "notes.v2.txt");
    await app.eval(`document.querySelector('.cm-content').focus()`);
    await app.key("Ctrl+End");
    await app.type(" edited");
    await app.waitFor(`document.querySelector('.tab.dirty')`);

    // The item sits directly above "Reveal in Explorer".
    await openMenu(app, "notes.v2.txt");
    const items = await menuItems(app);
    const labels = items.map((i) => i.label);
    assert.equal(labels[labels.indexOf("Reveal in Explorer") - 1], "Rename…");
    assert.equal(items.find((i) => i.label === "Rename…").disabled, false);
    await clickMenuItem(app, "Rename…");
    await app.waitFor(`document.activeElement?.matches('.tab input.rename')`);

    // The field is in the tab, prefilled, with the part before the last extension selected, and has the focus.
    const f = await field(app);
    assert.deepEqual(f, { value: "notes.v2.txt", start: 0, end: "notes.v2".length, focused: true, inActive: true });
    assert.deepEqual(await tabs(app), ["a.txt", "<notes.v2.txt>", "c.txt"]);
    // The field takes the editor's place: what is typed goes into it, not into the document.
    await app.type("journal");
    await app.key("Enter");
    await app.waitFor(`[...document.querySelectorAll('.tab .title')].map((t) => t.textContent).join() === 'a.txt,journal.txt,c.txt'`);

    assert.deepEqual(names(dir), ["a.txt", "c.txt", "journal.txt"]);
    assert.equal(readFileSync(join(dir, "journal.txt"), "utf8"), "beta", "the file as it was saved: the edit is still unsaved");
    assert.deepEqual(await tooltips(app), [join(dir, "a.txt"), join(dir, "journal.txt"), join(dir, "c.txt")]);
    assert.equal(await app.eval(`!!document.querySelector('.tab input')`), false, "the field is gone");
    // Same place, still active and unsaved, with its text; the keyboard is back in the editor.
    const s = await app.state();
    assert.equal(s.active, "journal.txt");
    assert.deepEqual(s.dirty, ["journal.txt"]);
    assert.match(s.text, /beta edited/);
    await editorFocused(app);
    assert.equal(await windowTitle(app), `● ${join(dir, "journal.txt")} – Kladde`);

    // The undo history and the cursor came along: typing continues at the end, and Ctrl+Z takes the edit back.
    await app.type("!");
    assert.match((await app.state()).text, /beta edited!/);
    await app.key("Ctrl+Z");
    await app.key("Ctrl+Z");
    assert.equal((await app.state()).text, "beta");
    await app.waitFor(`!document.querySelector('.tab.dirty')`);

    // The tab is the file under its new name: saving writes there and nowhere else.
    await app.type(" more");
    await app.key("Ctrl+S");
    await app.waitFor(`!document.querySelector('.tab.dirty')`);
    assert.equal(readFileSync(join(dir, "journal.txt"), "utf8"), "beta more");
    assert.deepEqual(names(dir), ["a.txt", "c.txt", "journal.txt"], "no file was recreated under the old name");

    // The change check sees nothing: no badge, no banner, nothing reloaded (the poll of the active tab runs every 2 s).
    await sleep(2600);
    assert.equal(await app.eval(`!!document.querySelector('.badge.warn') || !!document.querySelector('.banner')`), false);
    assert.equal((await notice(app)).text, null);
    assert.match((await app.state()).text, /beta more/);
  });
});

test("a clean tab: no 'changed on disk' badge after the rename, also when the window gets the focus again", async () => {
  const dir = folder("clean");
  writeFileSync(join(dir, "a.txt"), "alpha");
  writeFileSync(join(dir, "b.txt"), "beta");
  await session({ port: 9500, paths: [join(dir, "a.txt"), join(dir, "b.txt")] }, async (app) => {
    const before = statSync(join(dir, "a.txt"));
    await renameViaMenu(app, "a.txt");
    await submit(app, "alpha.txt");
    await app.waitFor(`[...document.querySelectorAll('.tab .title')].map((t) => t.textContent).join() === 'alpha.txt,b.txt'`);
    const after = statSync(join(dir, "alpha.txt"));
    assert.equal(after.mtimeMs, before.mtimeMs, "a rename does not touch the file's time");
    assert.equal(after.size, before.size);
    // Both of the checks: the one on focus (all tabs) and the poll of the active one.
    await app.eval(`window.dispatchEvent(new Event('focus'))`);
    await sleep(2600);
    assert.equal(await app.eval(`!!document.querySelector('.badge.warn') || !!document.querySelector('.banner')`), false);
    assert.deepEqual((await app.state()).dirty, []);
    assert.equal((await app.state()).text, "alpha");
    // "Reopen closed tab" finds the file under its new name: close the tab, bring it back.
    await app.key("Ctrl+W");
    await app.waitFor(`document.querySelectorAll('.tab').length === 1`);
    await app.key("Ctrl+Shift+T");
    await app.waitFor(`[...document.querySelectorAll('.tab .title')].map((t) => t.textContent).join() === 'b.txt,alpha.txt'`);
  });
});

test("F2 starts the rename of the active tab; Esc and leaving the field cancel; keys typed there reach nobody else", async () => {
  const dir = folder("f2");
  writeFileSync(join(dir, "a.txt"), "alpha");
  writeFileSync(join(dir, "b.txt"), "beta");
  await session({ port: 9501, paths: [join(dir, "a.txt"), join(dir, "b.txt")] }, async (app) => {
    await activate(app, "a.txt");
    await app.eval(`document.querySelector('.cm-content').focus()`);
    await app.key("Ctrl+End");
    await app.key("F2");
    await app.waitFor(`document.activeElement?.matches('.tab input.rename')`);
    assert.deepEqual(await field(app), { value: "a.txt", start: 0, end: 1, focused: true, inActive: true });

    // Typing, commands and tab keys go to the field or nowhere: no new tab, no closed tab, no palette, nothing in the editor.
    await app.type("zzz");
    await app.key("Ctrl+N");
    await app.key("Ctrl+W");
    await app.key("Ctrl+Tab");
    await app.key("Ctrl+Shift+Delete");
    await app.key("Ctrl+S");
    await sleep(200);
    assert.equal(await app.eval(`document.querySelector('.picker') !== null || document.querySelector('.dialog') !== null`), false);
    assert.deepEqual(await tabs(app), ["<zzz.txt>", "b.txt"]);
    assert.equal((await field(app)).value, "zzz.txt");
    assert.equal(await app.eval(`document.querySelector('.cm-content').innerText`), "alpha", "nothing reached the editor");
    // The shortcut again while editing does not start another one or end this one.
    await app.key("F2");
    assert.equal((await field(app)).value, "zzz.txt");

    // Mouse: the middle button does not close the tab, a drag in the field does not move it, a click does not end it.
    const box = await app.eval(`(() => { const r = document.querySelector('.tab input.rename').getBoundingClientRect(); const o = document.querySelectorAll('.tab')[1].getBoundingClientRect(); return { x: r.left + 20, y: r.top + 8, ox: o.left + o.width / 2 }; })()`);
    await app.cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: box.x, y: box.y, button: "middle", buttons: 4, clickCount: 1 });
    await app.cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: box.x, y: box.y, button: "middle", clickCount: 1 });
    await app.cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: box.x, y: box.y, button: "left", buttons: 1, clickCount: 1 });
    await app.cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: box.ox, y: box.y, button: "left", buttons: 1 });
    await app.cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: box.ox, y: box.y, button: "left", clickCount: 1 });
    await sleep(150);
    assert.deepEqual(await tabs(app), ["<zzz.txt>", "b.txt"], "not closed, not moved");
    assert.equal((await field(app)).focused, true);

    // Esc cancels: the old title, nothing on disk, the keyboard in the editor.
    await app.key("Escape");
    await app.waitFor(`!document.querySelector('.tab input')`);
    assert.deepEqual(await tabs(app), ["a.txt", "b.txt"]);
    assert.deepEqual(names(dir), ["a.txt", "b.txt"]);
    await editorFocused(app);
    await app.type("!");
    assert.equal((await app.state()).text, "alpha!", "the editor has the keyboard again");

    // Leaving the field cancels as well.
    await app.key("F2");
    await app.waitFor(`document.activeElement?.matches('.tab input.rename')`);
    await app.type("other");
    await app.eval(`document.querySelector('.cm-content').focus()`);
    await app.waitFor(`!document.querySelector('.tab input')`);
    assert.deepEqual(await tabs(app), ["a.txt", "b.txt"]);
    assert.deepEqual(names(dir), ["a.txt", "b.txt"]);
    await editorFocused(app);

    // The same name is a rename of nothing: no notice, no change.
    await app.key("F2");
    await app.waitFor(`document.activeElement?.matches('.tab input.rename')`);
    await app.key("Enter");
    await app.waitFor(`!document.querySelector('.tab input')`);
    await sleep(200);
    assert.equal((await notice(app)).text, null);
    assert.deepEqual(names(dir), ["a.txt", "b.txt"]);

    // The command is in the palette with its key, for the active tab.
    await app.key("Ctrl+Shift+P");
    await app.type("rename file");
    await app.waitFor(`document.querySelector('.picker')?.textContent.includes('Rename file')`);
    assert.match(await app.eval(`document.querySelector('.picker').textContent`), /F2/);
    await app.key("Enter");
    await app.waitFor(`document.activeElement?.matches('.tab input.rename')`);
    assert.equal((await field(app)).value, "a.txt", "the field kept the focus the palette gave back");
    await app.type("viaPalette");
    await app.key("Enter");
    await app.waitFor(`[...document.querySelectorAll('.tab .title')].map((t) => t.textContent).join() === 'viaPalette.txt,b.txt'`);
    assert.deepEqual(names(dir), ["b.txt", "viaPalette.txt"]);
  });
});

test("tabs without a file cannot be renamed: the item is disabled, the key and the palette do nothing", async () => {
  const dir = folder("untitled");
  writeFileSync(join(dir, "a.txt"), "alpha");
  await session({ port: 9502, paths: [join(dir, "a.txt")] }, async (app) => {
    await app.key("Ctrl+N");
    await app.waitFor(`document.querySelector('.tab.active .title')?.textContent === 'new 1'`);
    await openMenu(app, "new 1");
    assert.equal((await menuItems(app)).find((i) => i.label === "Rename…").disabled, true);
    await app.key("Escape");
    await app.key("F2");
    await sleep(300);
    assert.equal(await app.eval(`!!document.querySelector('.tab input')`), false);
    assert.deepEqual(await tabs(app), ["a.txt", "new 1"]);
    // Not in the palette while the tab has no file; the settings tab has none either.
    await app.key("Ctrl+Shift+P");
    await app.type("rename file");
    await sleep(300);
    assert.equal(await app.eval(`document.querySelector('.picker')?.textContent.includes('Rename file') ?? false`), false);
    await app.key("Escape");
    // A tab that has a file still gets the item enabled.
    await openMenu(app, "a.txt");
    assert.equal((await menuItems(app)).find((i) => i.label === "Rename…").disabled, false);
    await app.key("Escape");
  });
});

test("a name that is taken is refused: nothing is overwritten and the tab stays as it was", async () => {
  const dir = folder("taken");
  writeFileSync(join(dir, "a.txt"), "alpha");
  writeFileSync(join(dir, "b.txt"), "beta");
  writeFileSync(join(dir, "c.txt"), "gamma");
  mkdirSync(join(dir, "folder.txt"));
  // b.txt is open in a tab as well: the refusal covers it.
  await session({ port: 9503, paths: [join(dir, "a.txt"), join(dir, "b.txt")] }, async (app) => {
    await activate(app, "a.txt");
    await app.eval(`document.querySelector('.cm-content').focus()`);
    await app.key("Ctrl+End");
    await app.type(" edited");
    await app.waitFor(`document.querySelector('.tab.dirty')`);
    for (const taken of ["b.txt", "c.txt", "B.TXT", "folder.txt"]) {
      await renameViaMenu(app, "a.txt");
      await submit(app, taken);
      await waitNotice(app, "Could not rename a.txt");
      const shown = await notice(app);
      assert.equal(shown.error, true, taken);
      assert.match(shown.text, /already exists/, taken);
      assert.match(shown.text, /Nothing was changed/, taken);
      assert.equal(readFileSync(join(dir, "a.txt"), "utf8"), "alpha", `${taken}: the file is as it was`);
      assert.equal(readFileSync(join(dir, "b.txt"), "utf8"), "beta", `${taken}: the other file is untouched`);
      assert.equal(readFileSync(join(dir, "c.txt"), "utf8"), "gamma");
      assert.deepEqual(names(dir), ["a.txt", "b.txt", "c.txt", "folder.txt"], taken);
      // The tab is exactly as it was: title, path, active, unsaved text and the keyboard in the editor.
      assert.deepEqual(await tabs(app), ["a.txt", "b.txt"]);
      assert.deepEqual(await tooltips(app), [join(dir, "a.txt"), join(dir, "b.txt")]);
      const s = await app.state();
      assert.equal(s.active, "a.txt");
      assert.deepEqual(s.dirty, ["a.txt"]);
      assert.match(s.text, /alpha edited/);
      await editorFocused(app);
      await app.eval(`document.querySelector('.notice .close')?.click()`);
    }
    // Saving still goes to the old name.
    await app.key("Ctrl+S");
    await app.waitFor(`!document.querySelector('.tab.dirty')`);
    assert.equal(readFileSync(join(dir, "a.txt"), "utf8"), "alpha edited");
  });
});

test("a name Windows does not allow is refused with the reason and nothing changes", async () => {
  const dir = folder("invalid");
  writeFileSync(join(dir, "a.txt"), "alpha");
  writeFileSync(join(dir, "b.txt"), "beta");
  await session({ port: 9504, paths: [join(dir, "a.txt"), join(dir, "b.txt")] }, async (app) => {
    const cases = [
      ["", /name is empty/],
      ["x/y.txt", /cannot contain "\/"/],
      ["x\\y.txt", /cannot contain/],
      ["..\\outside.txt", /cannot contain/],
      ["a:b.txt", /cannot contain ":"/],
      ["what?.txt", /cannot contain "\?"/],
      ['say "hi".txt', /cannot contain/],
      ["a|b", /cannot contain "\|"/],
      ["name.", /end with a dot or a space/],
      ["  name. ", /end with a dot or a space/],
      ["NUL", /reserved name/],
      ["con.txt", /reserved name/],
      ["x".repeat(256), /too long/],
    ];
    for (const [name, reason] of cases) {
      await activate(app, "a.txt");
      await app.key("F2");
      await app.waitFor(`document.activeElement?.matches('.tab input.rename')`);
      await submit(app, name);
      await waitNotice(app, "Could not rename a.txt");
      const shown = await notice(app);
      assert.equal(shown.error, true, JSON.stringify(name));
      assert.match(shown.text, reason, JSON.stringify(name));
      assert.deepEqual(names(dir), ["a.txt", "b.txt"], JSON.stringify(name));
      assert.deepEqual(await tabs(app), ["a.txt", "b.txt"]);
      assert.deepEqual(await tooltips(app), [join(dir, "a.txt"), join(dir, "b.txt")]);
      await app.eval(`document.querySelector('.notice .close')?.click()`);
      await app.waitFor(`!document.querySelector('.notice')`);
    }
    // A control character, which a person can only paste.
    await app.key("F2");
    await app.waitFor(`document.activeElement?.matches('.tab input.rename')`);
    await submit(app, "tab\there.txt");
    await waitNotice(app, "Could not rename a.txt");
    assert.match((await notice(app)).text, /control character/);
    assert.deepEqual(names(dir), ["a.txt", "b.txt"]);
  });
});

test("a change of letter case only is a rename", async () => {
  const dir = folder("case");
  writeFileSync(join(dir, "notes.txt"), "alpha");
  writeFileSync(join(dir, "z.txt"), "zeta");
  await session({ port: 9505, paths: [join(dir, "notes.txt"), join(dir, "z.txt")] }, async (app, data) => {
    await renameViaMenu(app, "notes.txt");
    await submit(app, "Notes.txt");
    await app.waitFor(`[...document.querySelectorAll('.tab .title')].map((t) => t.textContent).join() === 'Notes.txt,z.txt'`);
    assert.equal((await notice(app)).text, null);
    assert.deepEqual(names(dir), ["Notes.txt", "z.txt"]);
    assert.equal(readFileSync(join(dir, "Notes.txt"), "utf8"), "alpha");
    assert.deepEqual(await tooltips(app), [join(dir, "Notes.txt"), join(dir, "z.txt")]);
    assert.equal(await app.eval(`!!document.querySelector('.badge.warn')`), false);
    // And again, once the first rename is through (the session is written at its end).
    await until(() => sessionOf(data).tabs.some((t) => t.title === "Notes.txt"), "the session naming Notes.txt");
    await app.key("F2");
    await app.waitFor(`document.activeElement?.matches('.tab input.rename')`);
    await submit(app, "NOTES.TXT");
    await app.waitFor(`document.querySelector('.tab .title')?.textContent === 'NOTES.TXT'`);
    assert.deepEqual(names(dir), ["NOTES.TXT", "z.txt"]);
  });
});

test("the language follows the new extension like Save As does", async () => {
  const dir = folder("language");
  writeFileSync(join(dir, "script.txt"), "def f():\n    return 1\n");
  writeFileSync(join(dir, "doc.txt"), "# Title\n\ntext\n");
  await session({ port: 9506, paths: [join(dir, "script.txt"), join(dir, "doc.txt")] }, async (app) => {
    await activate(app, "script.txt");
    assert.equal(await languageOf(app), "Plain Text");
    await app.key("F2");
    await app.waitFor(`document.activeElement?.matches('.tab input.rename')`);
    // Only the part before the extension is selected: typing keeps ".txt", the way to a new extension is to select all.
    await submit(app, "script.py");
    await app.waitFor(`document.querySelector('.tab.active .title')?.textContent === 'script.py'`);
    await app.waitFor(`document.querySelector('footer button[title="Select language"]')?.textContent.trim() === 'Python'`);
    assert.match((await app.state()).text, /def f/);

    // A markdown extension turns on the Markdown view, like a Save As to a .md file.
    await activate(app, "doc.txt");
    await app.key("F2");
    await app.waitFor(`document.activeElement?.matches('.tab input.rename')`);
    await submit(app, "doc.md");
    await app.waitFor(`document.querySelector('.tab.active .title')?.textContent === 'doc.md'`);
    await app.waitFor(`document.querySelector('footer button[title="Select language"]')?.textContent.trim() === 'Markdown'`);

    // An extension without a language of its own leaves the language alone (Save As does the same).
    await app.key("F2");
    await app.waitFor(`document.activeElement?.matches('.tab input.rename')`);
    await submit(app, "doc.dat");
    await app.waitFor(`document.querySelector('.tab.active .title')?.textContent === 'doc.dat'`);
    assert.equal(await languageOf(app), "Markdown");
    assert.deepEqual(names(dir), ["doc.dat", "script.py"]);
  });
});

test("unsaved text survives a restart right after the rename, under the new path (text tab)", async () => {
  const dir = folder("restart");
  writeFileSync(join(dir, "a.txt"), "alpha");
  writeFileSync(join(dir, "b.txt"), "beta");
  const data = tempProfile("kladde-rename-restart");
  try {
    for (const way of ["kill", "close"]) {
      writeFileSync(join(dir, way === "kill" ? "a.txt" : "renamed-kill.txt"), "alpha");
      const start = way === "kill" ? "a.txt" : "renamed-kill.txt";
      const target = way === "kill" ? "renamed-kill.txt" : "renamed-close.txt";
      let app = await launch({ port: way === "kill" ? 9507 : 9500, profile: data, files: way === "kill" ? [join(dir, start), join(dir, "b.txt")] : [] });
      await app.waitFor(`document.querySelectorAll('.tab').length >= 2`);
      await activate(app, start);
      await app.eval(`document.querySelector('.cm-content').focus()`);
      await app.key("Ctrl+End");
      await app.type(` unsaved by ${way}`);
      // The backup is on disk and the session lists the tab with it.
      await until(() => sessionOf(data).tabs.some((t) => t.title === start && t.hasBackup), "the backup of the edit");
      await renameViaMenu(app, start);
      await submit(app, target);
      // The session is written at once, not by the throttle: it names the new path before anything else happens.
      await until(() => sessionOf(data).tabs.some((t) => t.title === target && t.path === join(dir, target)), `the session naming ${target}\n${profileState(data)}`);
      assert.equal(sessionOf(data).tabs.some((t) => t.title === start), false, "the old path is gone from the session");
      assert.equal(sessionOf(data).tabs.find((t) => t.title === target).hasBackup, true);
      if (way === "kill") await app.kill();
      else await app.close();

      app = await launch({ port: way === "kill" ? 9501 : 9502, profile: data });
      try {
        assert.deepEqual((await app.state()).tabs, [target, "b.txt"], `after ${way}`);
        await activate(app, target);
        const s = await app.state();
        assert.deepEqual(s.dirty, [target], `after ${way}: still unsaved`);
        assert.match(s.text, new RegExp(`alpha unsaved by ${way}`));
        assert.equal(await app.eval(`!document.querySelector('.badge.warn') && !document.querySelector('.banner')`), true, "no 'deleted' state");
        assert.equal(existsSync(join(dir, start)), false);
        assert.equal(readFileSync(join(dir, target), "utf8"), "alpha", "the file holds what was saved");
        // Saving writes the unsaved text into the renamed file.
        await app.key("Ctrl+S");
        await app.waitFor(`!document.querySelector('.tab.dirty')`);
        assert.equal(readFileSync(join(dir, target), "utf8"), `alpha unsaved by ${way}`);
        assert.equal(existsSync(join(dir, start)), false);
        // The session lets go of the backup before the next round starts from the saved file.
        await until(() => sessionOf(data).tabs.every((t) => !t.hasBackup), "the session without a backup");
      } finally {
        await app.kill();
      }
    }
  } finally {
    await removeProfile(data);
  }
});

/** The hot-exit journal of the only large tab in a profile, or null. */
function journalOf(dir) {
  const folder = join(dir, "data", "backup");
  if (!existsSync(folder)) return null;
  const name = readdirSync(folder).find((n) => n.endsWith(".large.json"));
  return name ? JSON.parse(readFileSync(join(folder, name), "utf8")) : null;
}

const bigText = () => Array.from({ length: 4000 }, (_, i) => `line ${i} of the large file`).join("\n");
const shown = (app) => app.eval(`[...document.querySelectorAll('.large .line .text')].map((e) => e.textContent)`);

test("a large-file tab, also with unsaved edits, is renamed: the viewer keeps its handle, edits and journal follow", async () => {
  const data = tempProfile("kladde-rename-large");
  writeFixture(join(data, "data"), "settings.json", JSON.stringify({ largeFileThresholdMB: 0.05 }));
  const dir = folder("large");
  const text = bigText();
  writeFileSync(join(dir, "big.log"), text);
  writeFileSync(join(dir, "small.txt"), "small");
  try {
    let app = await launch({ port: 9503, profile: data, files: [join(dir, "big.log"), join(dir, "small.txt")] });
    try {
      await activate(app, "big.log");
      await app.waitFor(`document.querySelector('.large .line') && !document.body.innerText.includes('Indexing')`, 10000);
      assert.equal(await app.eval(`!!document.querySelector('.tab.active .badge')`), true, "it is the large viewer");

      // Clean first: the file moves while Kladde holds it open.
      await renameViaMenu(app, "big.log");
      await submit(app, "big-renamed.log");
      await app.waitFor(`[...document.querySelectorAll('.tab .title')].map((t) => t.textContent).join() === 'big-renamed.log,small.txt'`);
      assert.deepEqual(names(dir), ["big-renamed.log", "small.txt"]);
      assert.deepEqual((await shown(app)).slice(0, 2), ["line 0 of the large file", "line 1 of the large file"], "the view still reads the file");
      assert.equal(await app.eval(`!!document.querySelector('.tab.active .badge')`), true);
      // Focus is back in the viewer.
      await app.waitFor(`document.activeElement?.matches('.large .input')`);

      // Now with unsaved edits (they are in a journal while Kladde runs).
      await app.key("Ctrl+Home");
      await app.type("EDITED ");
      await app.waitFor(`document.querySelector('.tab.dirty')`);
      await until(() => journalOf(data)?.addedLen === "EDITED ".length, "the journal of the edit");
      await renameViaMenu(app, "big-renamed.log");
      await submit(app, "big-again.log");
      await app.waitFor(`document.querySelector('.tab.active .title')?.textContent === 'big-again.log'`);
      assert.deepEqual(names(dir), ["big-again.log", "small.txt"]);
      assert.equal(readFileSync(join(dir, "big-again.log"), "utf8"), text, "the file on disk is unchanged until saved");
      assert.equal((await shown(app))[0], "EDITED line 0 of the large file");
      assert.deepEqual((await app.state()).dirty, ["big-again.log"]);
      await sleep(2600);
      assert.equal(await app.eval(`!!document.querySelector('.badge.warn') || !!document.querySelector('.banner')`), false, "no changed-on-disk state");

      // The edit is still typed into the same document, and the next edit is journaled and saved under the new name.
      await app.type("MORE ");
      assert.equal((await shown(app))[0], "EDITED MORE line 0 of the large file");
      await until(() => journalOf(data)?.addedLen === "EDITED MORE ".length, "the journal after the rename");
      await until(() => sessionOf(data).tabs.some((t) => t.title === "big-again.log" && t.path === join(dir, "big-again.log")), "the session with the new path");
      await app.kill();

      // A crash right after the rename: the journal is valid for the renamed file.
      app = await launch({ port: 9504, profile: data });
      await app.waitFor(`document.querySelector('.large .line') && document.querySelector('.tab.dirty') && !document.querySelector('footer').textContent.includes('Restoring')`, 10000);
      assert.deepEqual((await app.state()).tabs, ["big-again.log", "small.txt"]);
      assert.equal((await shown(app))[0], "EDITED MORE line 0 of the large file");
      assert.equal(await app.eval(`!!document.querySelector('.banner')`), false, "no conflict: the file is the one the edits are for");

      // Rename the restored tab once more and save: the edits land in the renamed file, no file appears under the old name.
      await renameViaMenu(app, "big-again.log");
      await submit(app, "final.log");
      await app.waitFor(`document.querySelector('.tab.active .title')?.textContent === 'final.log'`);
      await app.waitFor(`document.activeElement?.matches('.large .input')`);
      await app.key("Ctrl+S");
      await app.waitFor(`!document.querySelector('.tab.dirty')`, 10000);
      assert.deepEqual(names(dir), ["final.log", "small.txt"]);
      assert.equal(readFileSync(join(dir, "final.log"), "utf8"), "EDITED MORE " + text);
      await until(() => journalOf(data) === null, "the journal to be removed");
    } finally {
      await app.kill().catch(() => {});
    }
  } finally {
    await removeProfile(data);
  }
});

test("a large tab whose name is taken keeps working", async () => {
  const dir = folder("large-taken");
  writeFileSync(join(dir, "big.log"), bigText());
  writeFileSync(join(dir, "other.log"), "other");
  await session({ port: 9505, paths: [join(dir, "big.log")], settings: { largeFileThresholdMB: 0.05 } }, async (app) => {
    await app.waitFor(`document.querySelector('.large .line') && !document.body.innerText.includes('Indexing')`, 10000);
    await renameViaMenu(app, "big.log");
    await submit(app, "other.log");
    await waitNotice(app, "already exists");
    assert.equal(readFileSync(join(dir, "other.log"), "utf8"), "other");
    assert.deepEqual(names(dir), ["big.log", "other.log"]);
    assert.deepEqual((await shown(app)).slice(0, 1), ["line 0 of the large file"]);
    await app.type("X");
    await app.waitFor(`document.querySelector('.tab.dirty')`);
    await app.key("Ctrl+S");
    await app.waitFor(`!document.querySelector('.tab.dirty')`, 10000);
    assert.equal(readFileSync(join(dir, "big.log"), "utf8").slice(0, 6), "Xline ");
  });
});

test("image and Word document tabs are renamed too", async () => {
  const dir = folder("kinds");
  const docx = Buffer.from(await makeDocx({ pages: 2 }));
  writeFileSync(join(dir, "pic.png"), PNG);
  writeFileSync(join(dir, "doc.docx"), docx);
  writeFileSync(join(dir, "a.txt"), "alpha");
  await session({ port: 9506, paths: ["pic.png", "doc.docx", "a.txt"].map((n) => join(dir, n)) }, async (app) => {
    await activate(app, "pic.png");
    await app.waitFor(`!!document.querySelector('.image-view img')`);
    await renameViaMenu(app, "pic.png");
    await submit(app, "picture.png");
    await app.waitFor(`document.querySelector('.tab.active .title')?.textContent === 'picture.png'`);
    assert.deepEqual(names(dir), ["a.txt", "doc.docx", "picture.png"]);
    assert.deepEqual(readFileSync(join(dir, "picture.png")), PNG);
    // The image is read from the new path (its address changed) and shows.
    await app.waitFor(`document.querySelector('.image-view img')?.src.includes('picture.png') && document.querySelector('.image-view img').naturalWidth === 1`);
    assert.equal(await app.eval(`!!document.querySelector('.badge.warn')`), false);

    await activate(app, "doc.docx");
    await app.waitFor(`!!document.querySelector('.document-view')`);
    await renameViaMenu(app, "doc.docx");
    await submit(app, "report.docx");
    await app.waitFor(`document.querySelector('.tab.active .title')?.textContent === 'report.docx'`);
    assert.deepEqual(names(dir), ["a.txt", "picture.png", "report.docx"]);
    assert.deepEqual(readFileSync(join(dir, "report.docx")), docx);
    assert.equal(await app.eval(`!!document.querySelector('.document-view')`), true);
    // The viewer's keyboard is back in the document, not in the (gone) field.
    assert.equal(await app.eval(`!document.querySelector('.tab input')`), true);
    await sleep(2600);
    assert.equal(await app.eval(`!!document.querySelector('.badge.warn')`), false);
    assert.deepEqual((await app.state()).tabs, ["picture.png", "report.docx", "a.txt"]);
  });
});

test("a file that is gone cannot be renamed: the item is disabled; a failed rename leaves the tab as it was", async () => {
  const dir = folder("gone");
  writeFileSync(join(dir, "a.txt"), "alpha");
  writeFileSync(join(dir, "b.txt"), "beta");
  await session({ port: 9507, paths: [join(dir, "a.txt"), join(dir, "b.txt")] }, async (app) => {
    await activate(app, "b.txt");
    // The file vanishes between starting the rename and pressing Enter: Rust says so, the tab is as it was.
    await app.key("F2");
    await app.waitFor(`document.activeElement?.matches('.tab input.rename')`);
    (await import("node:fs")).rmSync(join(dir, "b.txt"));
    await submit(app, "c.txt");
    await waitNotice(app, "Could not rename b.txt");
    assert.match((await notice(app)).text, /not there any more/);
    assert.deepEqual(names(dir), ["a.txt"], "nothing was created");
    assert.deepEqual((await app.state()).tabs, ["a.txt", "b.txt"]);
    // The "deleted or moved" state that the poll then finds disables the item.
    await app.waitFor(`document.querySelector('.tab.active .badge.warn')`, 10000);
    await openMenu(app, "b.txt");
    assert.equal((await menuItems(app)).find((i) => i.label === "Rename…").disabled, true);
    await app.key("Escape");
    await app.key("F2");
    await sleep(300);
    assert.equal(await app.eval(`!!document.querySelector('.tab input')`), false);
  });
});

// A held file cannot be renamed (the error comes from Windows and says so) and the tab stays as it was. The file is
// held like another program holds it: opened without sharing delete, by a hidden child process.
test("a file another program holds open is not renamed: the notice says why and the tab stays", async () => {
  const { spawn } = await import("node:child_process");
  const dir = folder("held");
  writeFileSync(join(dir, "held.txt"), "alpha");
  await session({ port: 9500, paths: [join(dir, "held.txt")] }, async (app) => {
    const script = `$f = [System.IO.File]::Open('${join(dir, "held.txt").replace(/'/g, "''")}', 'Open', 'Read', 'Read'); Write-Output held; Start-Sleep -Seconds 120`;
    const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
    try {
      await new Promise((resolve, reject) => {
        child.stdout.on("data", (d) => String(d).includes("held") && resolve());
        child.on("error", reject);
        setTimeout(() => reject(new Error("the helper did not start")), 15000);
      });
      await renameViaMenu(app, "held.txt");
      await submit(app, "free.txt");
      await waitNotice(app, "Could not rename held.txt");
      assert.match((await notice(app)).text, /Another program has the file open/);
      assert.deepEqual(names(dir), ["held.txt"]);
      assert.deepEqual(await tabs(app), ["held.txt"]);
    } finally {
      child.kill();
    }
  });
});
