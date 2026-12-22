// Several windows: a tab moves into a new or another window (menu, command, dragging), a closed window gives its
// tabs back to the main one, and hot exit brings every window back with its unsaved text. Every window of a test
// instance stays off screen and never takes the focus. Needs a debug build:
//   npx tauri build --debug --no-bundle && npm run test:e2e
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { makeDocx } from "./docx-fixtures.mjs";
import { launch, removeProfile, tempProfile, writeFixture } from "./kladde.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Polls a condition on the Node side (for things only the file system knows). */
async function until(condition, what, timeout = 8000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await condition()) return;
    await sleep(50);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

const invoke = (win, command, args = {}) => win.eval(`window.__TAURI_INTERNALS__.invoke(${JSON.stringify(command)}, ${JSON.stringify(args)})`);
const focusEditor = (win) => win.eval("document.querySelector('.cm-content').focus(), true");
const position = (win) => win.eval("document.querySelector('footer').innerText.match(/Ln (\\d+), Col (\\d+)/)?.slice(1).join(':')");
const language = (win) => win.eval(`document.querySelector('footer button[title="Select language"]')?.textContent.trim() ?? null`);
const titles = async (win) => (await win.state()).tabs;

/** The session file of a window as it is on disk (replaced atomically, so always whole); null when there is none. */
function sessionOf(profile, label = "main") {
  const name = label === "main" ? "session.json" : `window-${label.slice(2)}.json`;
  try {
    return JSON.parse(readFileSync(join(profile, "data", name), "utf8"));
  } catch (e) {
    if (e.code === "ENOENT") return null;
    throw e;
  }
}

const sessionTitles = (profile, label) => (sessionOf(profile, label)?.tabs ?? []).map((t) => t.title);

/** The session files of the windows other than the main one. */
const windowFiles = (profile) => readdirSync(join(profile, "data")).filter((n) => /^window-\d+\.json$/.test(n)).sort();

/** The names in the backup folder. */
function backupFiles(profile) {
  const folder = join(profile, "data", "backup");
  return existsSync(folder) ? readdirSync(folder).sort() : [];
}

/** Clicks a tab, like the user does. */
async function showTab(win, title) {
  const { x, y } = await win.eval(`(() => {
    const tab = [...document.querySelectorAll('.tab')].find((t) => t.querySelector('.title')?.textContent === ${JSON.stringify(title)});
    const r = tab.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);
  for (const type of ["mousePressed", "mouseReleased"]) {
    await win.cdp.send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
  }
  await win.waitFor(`document.querySelector('.tab.active .title')?.textContent === ${JSON.stringify(title)}`);
}

/** Opens the context menu of a tab and returns its entries: [{ label, disabled }]. */
async function openTabMenu(win, title) {
  await win.eval(`(() => {
    const tab = [...document.querySelectorAll('.tab')].find((t) => t.querySelector('.title')?.textContent === ${JSON.stringify(title)});
    const r = tab.getBoundingClientRect();
    tab.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 8, clientY: r.top + 8 }));
    return true;
  })()`);
  await win.waitFor("!!document.querySelector('.menu')");
  return win.eval("[...document.querySelectorAll('.menu button')].map((b) => ({ label: b.textContent, disabled: b.disabled }))");
}

/** Picks an entry of the open context menu. */
async function pickMenu(win, label) {
  await win.eval(`(() => {
    const item = [...document.querySelectorAll('.menu button')].find((b) => b.textContent === ${JSON.stringify(label)});
    if (!item) throw new Error('no menu entry ' + ${JSON.stringify(label)});
    item.click();
    return true;
  })()`);
}

const closeMenu = (win) => win.key("Escape");

/** "Move to new window" from the tab's context menu; returns the new window. */
async function moveToNewWindow(app, win, title, label) {
  await openTabMenu(win, title);
  await pickMenu(win, "Move to new window");
  const target = await app.window(label);
  await target.waitFor(`[...document.querySelectorAll('.tab .title')].some((t) => t.textContent === ${JSON.stringify(title)})`);
  return target;
}

/** A new untitled tab with text in it (the editor has the focus afterwards). */
async function newTabWith(win, text) {
  await win.eval("document.querySelector('.tabbar .new').click(), true");
  await sleep(100);
  await focusEditor(win);
  await win.type(text);
}

test("the tab menu moves an unsaved tab into a new window with its text, cursor and language", async () => {
  const profile = tempProfile("kladde-windows-menu");
  const file = writeFixture(join(profile, "files"), "kept.txt", "kept\n");
  const app = await launch({ port: 9510, profile, files: [file] });
  try {
    // One tab: nothing to move it away from.
    const alone = await openTabMenu(app, "kept.txt");
    assert.equal(alone.find((i) => i.label === "Move to new window").disabled, true, "a single tab cannot move to a new window");
    await closeMenu(app);

    await newTabWith(app, "# Heading\nsecond line\nthird");
    const title = (await app.state()).active;
    // A language chosen by hand, and a cursor that is not at the end.
    await app.eval(`(() => { const b = document.querySelector('footer button[title="Select language"]'); b.click(); return true; })()`);
    await app.waitFor("document.activeElement?.matches('.picker input')");
    await app.type("JSON");
    await app.key("Enter");
    await app.waitFor(`document.querySelector('footer button[title="Select language"]')?.textContent.trim() === 'JSON'`);
    await focusEditor(app);
    await app.key("Ctrl+Home");
    await app.key("ArrowDown");
    await app.key("ArrowRight");
    await app.key("ArrowRight");
    assert.equal(await position(app), "2:3");
    assert.deepEqual((await app.state()).dirty, [title]);

    const second = await moveToNewWindow(app, app, title, "w-1");
    // The source lost the tab, the new window has nothing but it.
    await app.waitFor("document.querySelectorAll('.tab').length === 1");
    assert.deepEqual(await titles(app), ["kept.txt"]);
    const state = await second.state();
    assert.deepEqual(state.tabs, [title]);
    assert.deepEqual(state.dirty, [title], "still unsaved");
    assert.equal(state.active, title);
    assert.equal(state.text.replace(/\n$/, ""), "# Heading\nsecond line\nthird");
    assert.equal(await position(second), "2:3", "the cursor is where it was");
    assert.equal(await language(second), "JSON", "the language chosen by hand");
    assert.deepEqual(await app.labels(), ["main", "w-1"]);
    // Each window has its own title.
    assert.match(await invoke(second, "plugin:window|title", { label: "w-1" }), new RegExp(`${title} – Kladde$`));
    assert.match(await invoke(app, "plugin:window|title", { label: "main" }), /kept\.txt – Kladde$/);

    // Undo history came along: one step takes back the typing.
    await focusEditor(second);
    await second.key("Ctrl+Z");
    await second.waitFor("(document.querySelector('.cm-content')?.innerText ?? 'x').trim() === ''");
    await second.key("Ctrl+Y");
    await second.waitFor("document.querySelector('.cm-content').innerText.includes('second line')");

    // Each window has its session file; the tab is in exactly one of them, with its backup.
    await until(() => sessionTitles(profile, "w-1").includes(title) && !sessionTitles(profile, "main").includes(title), "the sessions of both windows");
    assert.deepEqual(windowFiles(profile), ["window-1.json"]);
    const id = sessionOf(profile, "w-1").tabs[0].id;
    assert.ok(backupFiles(profile).includes(`${id}.txt`), "the backup stays in the shared folder");
  } finally {
    await app.kill();
    await removeProfile(profile);
  }
});

/** Runs a command through the command palette. */
async function palette(win, command) {
  // The first key press after a launch is sometimes not delivered: once more then.
  await win.key("Ctrl+Shift+P").catch(() => win.key("Ctrl+Shift+P"));
  await win.type(command);
  await win.key("Enter");
}

/** Whether the command palette offers a command right now. */
async function offered(win, command) {
  await win.key("Ctrl+Shift+P").catch(() => win.key("Ctrl+Shift+P"));
  await win.type(command);
  await sleep(150);
  const list = await win.eval("document.querySelector('.picker .list')?.innerText ?? ''");
  await win.key("Escape");
  await win.waitFor("!document.querySelector('.picker')");
  return list.split("\n").some((line) => line.trim() === command);
}

const active = (title) => `document.querySelector('.tab.active .title')?.textContent === ${JSON.stringify(title)}`;
const hasTab = (title) => `[...document.querySelectorAll('.tab .title')].some((t) => t.textContent === ${JSON.stringify(title)})`;

test("the command moves the active tab; settings, compare and single tabs stay; start-up offers are the main window's", async () => {
  const profile = tempProfile("kladde-windows-command");
  const a = writeFixture(join(profile, "files"), "a.txt", "alpha\n");
  const b = writeFixture(join(profile, "files"), "b.txt", "beta\n");
  // The default editor offer shows at the start (an isolated profile only reads a throwaway registry key for it).
  const app = await launch({ port: 9511, profile, files: [a, b], env: { KLADDE_TEST_OFFER: "1" } });
  try {
    await app.waitFor("!!document.querySelector('.offer')");
    await app.waitFor(active("b.txt"));

    // The settings page is one per window and stays where it is.
    await app.key("Ctrl+Alt+S");
    await app.waitFor(active("Settings"));
    assert.equal((await openTabMenu(app, "Settings")).find((i) => i.label === "Move to new window").disabled, true);
    await closeMenu(app);
    // Esc on the settings page also leads back to the tab it was opened from.
    await showTab(app, "Settings");
    assert.equal(await offered(app, "Move tab to new window"), false, "not offered for the settings page");

    // A compare tab is a snapshot of two texts in this window.
    await showTab(app, "a.txt");
    await palette(app, "compare with…");
    await app.waitFor("document.querySelector('input[placeholder^=\"Compare \"]')");
    await app.type("b.txt");
    await app.key("Enter");
    await app.waitFor(active("a.txt ↔ b.txt"));
    assert.equal((await openTabMenu(app, "a.txt ↔ b.txt")).find((i) => i.label === "Move to new window").disabled, true);
    await closeMenu(app);
    assert.equal(await offered(app, "Move tab to new window"), false, "not offered for a compare tab");

    // The command acts on the active tab.
    await showTab(app, "a.txt");
    assert.equal(await offered(app, "Move tab to new window"), true);
    await palette(app, "Move tab to new window");
    const second = await app.window("w-1");
    await second.waitFor(active("a.txt"));
    assert.deepEqual(await titles(second), ["a.txt"]);
    assert.equal((await second.state()).text.trim(), "alpha");
    await app.waitFor(`!${hasTab("a.txt")}`);
    // The compare tab keeps its snapshot of the tab that left.
    assert.deepEqual(await titles(app), ["a.txt ↔ b.txt", "b.txt", "Settings"]);

    // The only tab of the new window cannot get yet another window.
    assert.equal((await openTabMenu(second, "a.txt")).find((i) => i.label === "Move to new window").disabled, true);
    await closeMenu(second);
    assert.equal(await offered(second, "Move tab to new window"), false);

    // What happens once per start happened in the main window only.
    assert.equal(await app.eval("!!document.querySelector('.offer')"), true);
    assert.equal(await second.eval("!!document.querySelector('.offer')"), false, "no second default editor offer");
  } finally {
    await app.kill();
    await removeProfile(profile);
  }
});

const tabCenter = (win, title) =>
  win.eval(`(() => {
    const tab = [...document.querySelectorAll('.tab')].find((t) => t.querySelector('.title')?.textContent === ${JSON.stringify(title)});
    const r = tab.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);

const mouse = (win, type, x, y) =>
  win.cdp.send("Input.dispatchMouseEvent", { type, x, y, button: type === "mouseMoved" ? "none" : "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1 });

/** Presses the mouse on a tab and moves it by (dx, dy) in steps; the button stays down. */
async function dragTabBy(win, title, dx, dy) {
  const from = await tabCenter(win, title);
  await mouse(win, "mousePressed", from.x, from.y);
  for (let i = 1; i <= 4; i++) await mouse(win, "mouseMoved", from.x + (dx * i) / 4, from.y + (dy * i) / 4);
  return { x: from.x + dx, y: from.y + dy };
}

/**
 * Drags a tab out of the tab bar and lets it go. Where that is on the screen comes from `hint` (a test instance
 * never looks at the real pointer): `{ label }` is over that window, `{ x, y }` a point outside every window.
 */
async function dragOut(win, title, hint) {
  await win.eval(`(window.__kladdeDropHint = ${JSON.stringify(hint)}, true)`);
  const at = await dragTabBy(win, title, 30, 160);
  await win.waitFor("!!document.querySelector('.detached')");
  await mouse(win, "mouseReleased", at.x, at.y);
}

test("dragging a tab out of the tab bar moves it into a new window or into the window it is dropped on", async () => {
  const profile = tempProfile("kladde-windows-drag");
  const [a, b, c] = ["a.txt", "b.txt", "c.txt"].map((name) => writeFixture(join(profile, "files"), name, `${name}\n`));
  const app = await launch({ port: 9512, profile, files: [a, b, c] });
  try {
    await app.waitFor(active("c.txt"));

    // Below the tab bar the drag turns into "take it out": the tab is dimmed and a label follows the pointer.
    let at = await dragTabBy(app, "b.txt", 20, 160);
    await app.waitFor("document.querySelector('.detached')?.textContent === 'b.txt'");
    assert.equal(await app.eval("document.querySelector('.tab.leaving .title')?.textContent"), "b.txt");
    // Back over the tab bar it is the reordering it was.
    const home = await tabCenter(app, "b.txt");
    await mouse(app, "mouseMoved", home.x, home.y);
    await app.waitFor("!document.querySelector('.detached') && !document.querySelector('.tab.leaving')");
    // Out again, and Esc cancels: letting go then does nothing.
    await mouse(app, "mouseMoved", at.x, at.y);
    await app.waitFor("!!document.querySelector('.detached')");
    await app.key("Escape");
    await app.waitFor("!document.querySelector('.detached') && !document.querySelector('.tab.leaving')");
    await mouse(app, "mouseReleased", at.x, at.y);
    await sleep(300);
    assert.deepEqual(await app.labels(), ["main"]);
    assert.deepEqual(await titles(app), ["a.txt", "b.txt", "c.txt"]);

    // Dropped outside every window: a new window there, with the tab.
    await dragOut(app, "b.txt", { x: 300, y: 200 });
    const second = await app.window("w-1");
    await second.waitFor(active("b.txt"));
    assert.deepEqual(await titles(second), ["b.txt"]);
    await app.waitFor(`!${hasTab("b.txt")}`);
    assert.deepEqual(await titles(app), ["a.txt", "c.txt"]);
    // It has a place on a monitor and the size of the window it came from (kept for the next start; a test
    // window itself stays off screen).
    const placed = (await invoke(app, "window_list")).find((w) => w.label === "w-1").geometry;
    assert.ok(placed && placed.width > 200 && placed.height > 150 && !placed.maximized, JSON.stringify(placed));

    // Dropped on another window: it moves there, at the end, and is shown.
    await dragOut(app, "a.txt", { label: "w-1" });
    await second.waitFor(active("a.txt"));
    assert.deepEqual(await titles(second), ["b.txt", "a.txt"]);
    await app.waitFor(`!${hasTab("a.txt")}`);
    assert.deepEqual(await app.labels(), ["main", "w-1"]);

    // The only tab of a window, dropped outside: nothing happens.
    await dragOut(app, "c.txt", { x: 400, y: 300 });
    await sleep(500);
    assert.deepEqual(await app.labels(), ["main", "w-1"]);
    assert.deepEqual(await titles(app), ["c.txt"]);

    // The only tab of the main window, dropped on another window: it moves, and the main window keeps an empty tab.
    await dragOut(app, "c.txt", { label: "w-1" });
    await second.waitFor(active("c.txt"));
    assert.deepEqual(await titles(second), ["b.txt", "a.txt", "c.txt"]);
    await app.waitFor(`!${hasTab("c.txt")}`);
    assert.deepEqual(await titles(app), ["new 1"]);

    // From a window that is not the main one into a third window …
    await dragOut(second, "a.txt", { x: 500, y: 250 });
    const third = await app.window("w-2");
    await third.waitFor(active("a.txt"));
    assert.deepEqual(await titles(second), ["b.txt", "c.txt"]);
    // … whose only tab, dropped on the main window, takes the window with it. The empty tab there makes way.
    await dragOut(third, "a.txt", { label: "main" });
    await app.waitFor(active("a.txt"));
    await app.waitForWindows(["main", "w-1"]);
    assert.deepEqual(await titles(app), ["a.txt"]);
    await until(() => windowFiles(profile).join() === "window-1.json", "the session file of the closed window to go");
    assert.equal((await app.state()).text.trim(), "a.txt");
  } finally {
    await app.kill();
    await removeProfile(profile);
  }
});

test("closing a window gives its tabs back to the main window; closing its last tab closes it", async () => {
  const profile = tempProfile("kladde-windows-close");
  const a = writeFixture(join(profile, "files"), "a.txt", "alpha\n");
  const b = writeFixture(join(profile, "files"), "b.txt", "beta\n");
  const app = await launch({ port: 9513, profile, files: [a, b] });
  try {
    await app.waitFor(active("b.txt"));
    await newTabWith(app, "unsaved one");
    const one = (await app.state()).active;
    const second = await moveToNewWindow(app, app, one, "w-1");
    // More in the second window: another unsaved tab, a file with unsaved edits, and the settings page.
    await newTabWith(second, "unsaved two");
    const two = (await second.state()).active;
    assert.notEqual(two, one);
    await moveToNewWindow(app, app, "b.txt", "w-2").then((w) => w.waitFor(active("b.txt")));
    const third = await app.window("w-2");
    await focusEditor(third);
    await third.key("Ctrl+End");
    await third.type("edited");
    await third.waitFor("!!document.querySelector('.tab.dirty')");
    await second.key("Ctrl+Alt+S");
    await second.waitFor(active("Settings"));
    await until(() => sessionTitles(profile, "w-1").length === 2 && sessionTitles(profile, "w-2").length === 1, "the sessions of the windows");
    assert.deepEqual(windowFiles(profile), ["window-1.json", "window-2.json"]);
    await showTab(app, "a.txt");

    // The title bar's close button (asked for through a test hook): nothing is asked, nothing is lost.
    await app.closeWindow("w-1");
    await app.waitForWindows(["main", "w-2"]);
    await app.waitFor(`${hasTab(one)} && ${hasTab(two)}`);
    let state = await app.state();
    assert.deepEqual(state.tabs, ["a.txt", one, two], "appended at the end, the settings page is not a tab to keep");
    assert.deepEqual(state.dirty, [one, two]);
    assert.equal(state.active, "a.txt", "the main window keeps showing its tab");
    assert.equal(state.dialog, null);
    await showTab(app, one);
    assert.equal((await app.state()).text.trim(), "unsaved one");
    await showTab(app, two);
    assert.equal((await app.state()).text.trim(), "unsaved two");
    await until(() => windowFiles(profile).join() === "window-2.json", "the session file of the closed window to go");
    await until(() => [one, two].every((t) => sessionTitles(profile, "main").includes(t)), "the main session to list the tabs");

    await app.closeWindow("w-2");
    await app.waitForWindows(["main"]);
    await app.waitFor(hasTab("b.txt"));
    state = await app.state();
    assert.deepEqual(state.tabs, ["a.txt", one, two, "b.txt"]);
    assert.deepEqual(state.dirty, [one, two, "b.txt"]);
    await showTab(app, "b.txt");
    assert.equal((await app.state()).text.trim(), "beta\nedited");
    assert.equal(readFileSync(b, "utf8"), "beta\n", "the file on disk is untouched");
    // Undo still works on the tab that came back.
    await focusEditor(app);
    await app.key("Ctrl+Z");
    await app.waitFor("!document.querySelector('.tab.active.dirty')");
    await until(() => windowFiles(profile).length === 0, "the session files of the closed windows to go");

    // The last tab of a window that is not the main one takes the window along.
    const fourth = await moveToNewWindow(app, app, "a.txt", "w-3");
    await fourth.eval("document.querySelector('.tab .close').click(), true").catch(() => {});
    await app.waitForWindows(["main"]);
    await until(() => windowFiles(profile).length === 0, "the session file of the closed window to go");
    assert.deepEqual(await titles(app), [one, two, "b.txt"], "the closed tab is closed, not moved back");
  } finally {
    await app.kill();
    await removeProfile(profile);
  }
});

/** What every window shows: { label: { tabs, dirty } }. */
async function overview(app) {
  const result = {};
  for (const label of await app.labels()) {
    const win = await app.window(label);
    const state = await win.state();
    result[label] = { tabs: state.tabs, dirty: state.dirty };
  }
  return result;
}

test("every window comes back with its tabs and unsaved text after closing Kladde and after a crash", async () => {
  const profile = tempProfile("kladde-windows-restart");
  const a = writeFixture(join(profile, "files"), "a.txt", "alpha\n");
  const b = writeFixture(join(profile, "files"), "b.txt", "beta\n");
  let app = await launch({ port: 9514, profile, files: [a, b] });
  try {
    await app.waitFor(active("b.txt"));
    await newTabWith(app, "text of the main window");
    const mainTab = (await app.state()).active;
    let second = await moveToNewWindow(app, app, "b.txt", "w-1");
    await focusEditor(second);
    await second.key("Ctrl+End");
    await second.type("edited in the second window");
    await newTabWith(second, "untitled in the second window");
    const secondTab = (await second.state()).active;
    const expected = {
      main: { tabs: ["a.txt", mainTab], dirty: [mainTab] },
      "w-1": { tabs: ["b.txt", secondTab], dirty: ["b.txt", secondTab] },
    };
    assert.deepEqual(await overview(app), expected);
    await until(() => sessionTitles(profile, "w-1").length === 2 && (sessionOf(profile, "w-1").tabs ?? []).every((t) => t.hasBackup), "the session of the second window");
    const placed = (await invoke(app, "window_list")).find((w) => w.label === "w-1").geometry;

    // Closing the main window quits Kladde: no window gives its tabs away, all of them come back.
    await app.close();
    assert.deepEqual(windowFiles(profile), ["window-1.json"]);
    assert.deepEqual(sessionTitles(profile, "main"), ["a.txt", mainTab]);
    assert.deepEqual(sessionTitles(profile, "w-1"), ["b.txt", secondTab]);

    const check = async (how) => {
      assert.deepEqual(await overview(app), expected, how);
      second = await app.window("w-1");
      await showTab(second, "b.txt");
      assert.equal((await second.state()).text.trim(), "beta\nedited in the second window", how);
      await showTab(second, secondTab);
      assert.equal((await second.state()).text.trim(), "untitled in the second window", how);
      await showTab(app, mainTab);
      assert.equal((await app.state()).text.trim(), "text of the main window", how);
      assert.deepEqual((await invoke(app, "window_list")).find((w) => w.label === "w-1").geometry, placed, `${how}: the window's place`);
    };
    app = await launch({ port: 9514, profile });
    await check("after closing");

    // The same after a crash, with something typed in each window shortly before.
    await focusEditor(app);
    await app.key("Ctrl+End");
    await app.type(" and more");
    // Typing that never arrived is not a missing backup: say which of the two it was.
    await until(async () => (await app.state()).text.trim() === "text of the main window and more", "the text typed in the main window");
    second = await app.window("w-1");
    await focusEditor(second);
    await second.key("Ctrl+End");
    await second.type(" and more");
    await until(async () => (await second.state()).text.trim() === "untitled in the second window and more", "the text typed in the second window");
    const backupsHave = (text) => backupFiles(profile).some((n) => /^[^.]+\.txt$/.test(n) && readFileSync(join(profile, "data", "backup", n), "utf8").includes(text));
    await until(() => backupsHave("text of the main window and more") && backupsHave("untitled in the second window and more"), "the backups of both windows");
    await app.kill();
    app = await launch({ port: 9514, profile });
    assert.deepEqual(await overview(app), expected, "after a crash");
    second = await app.window("w-1");
    await showTab(second, secondTab);
    assert.equal((await second.state()).text.trim(), "untitled in the second window and more");
    await showTab(app, mainTab);
    assert.equal((await app.state()).text.trim(), "text of the main window and more");
    assert.equal(readFileSync(b, "utf8"), "beta\n");
  } finally {
    await app.kill();
    await removeProfile(profile);
  }
});

/** Whether a current backup (not an older version of one) holds this text. */
const backupsHave = (profile, text) =>
  backupFiles(profile).some((n) => {
    if (!/^[^.]+\.txt$/.test(n)) return false;
    try {
      return readFileSync(join(profile, "data", "backup", n), "utf8").includes(text);
    } catch {
      // Replaced or pruned between listing and reading.
      return false;
    }
  });

test("a crash in the middle of a move leaves the tab in one window, with its unsaved text", async () => {
  const profile = tempProfile("kladde-windows-crash");
  const a = writeFixture(join(profile, "files"), "a.txt", "alpha\n");
  // Every session write waits (test hook): the moment in which both windows name the tab is wide enough to hit.
  let app = await launch({ port: 9515, profile, files: [a], env: { KLADDE_SESSION_DELAY_MS: "1500" } });
  let title;
  try {
    await app.waitFor(active("a.txt"));
    await newTabWith(app, "moved while crashing");
    title = (await app.state()).active;
    await until(() => sessionTitles(profile, "main").includes(title) && backupsHave(profile, "moved while crashing"), "the session of the main window", 15000);
    await openTabMenu(app, title);
    await pickMenu(app, "Move to new window");
    // The new window has written its session with the tab. The old window drops the tab only after that, and its
    // session write waits.
    await until(() => sessionTitles(profile, "w-1").includes(title), "the session of the new window", 20000);
  } finally {
    await app.kill();
  }
  assert.ok(sessionTitles(profile, "main").includes(title), "the crash came before the old window let go of the tab");
  assert.ok(sessionTitles(profile, "w-1").includes(title));

  app = await launch({ port: 9515, profile });
  try {
    // Both sessions name the tab: it comes back once, in the main window, and the window that would be empty stays away.
    await app.waitFor(hasTab(title));
    assert.deepEqual(await app.labels(), ["main"]);
    const state = await app.state();
    assert.deepEqual(state.tabs, ["a.txt", title]);
    assert.deepEqual(state.dirty, [title]);
    assert.equal(state.dialog, null);
    await showTab(app, title);
    assert.equal((await app.state()).text.trim(), "moved while crashing");
    assert.deepEqual(windowFiles(profile), [], "the session file of the window that does not come back is gone");
    assert.ok(backupsHave(profile, "moved while crashing"));
  } finally {
    await app.kill();
    await removeProfile(profile);
  }
});

test("a window never removes the backups of another window", async () => {
  const profile = tempProfile("kladde-windows-prune");
  const a = writeFixture(join(profile, "files"), "a.txt", "alpha\n");
  const b = writeFixture(join(profile, "files"), "b.txt", "beta\n");
  let app = await launch({ port: 9516, profile, files: [a, b] });
  try {
    await app.waitFor(active("b.txt"));
    await newTabWith(app, "text of x");
    const x = (await app.state()).active;
    let second = await moveToNewWindow(app, app, "b.txt", "w-1");
    await focusEditor(second);
    await second.key("Ctrl+End");
    await second.type("edited b");
    await newTabWith(second, "text of y");
    const y = (await second.state()).active;
    await showTab(app, "a.txt");
    await focusEditor(app);
    await app.key("Ctrl+End");
    await app.type("edited a");
    const all = ["text of x", "text of y", "edited a", "edited b"];
    await until(() => all.every((t) => backupsHave(profile, t)), "the backups of both windows");

    // Saving makes the backup of a.txt needless: the main window prunes it, and nothing of the other window.
    await app.key("Ctrl+S");
    await until(() => !backupsHave(profile, "edited a"), "the main window to prune");
    await sleep(700);
    for (const text of ["text of x", "text of y", "edited b"]) assert.ok(backupsHave(profile, text), `backup "${text}" after the main window pruned`);

    // And the other way round.
    await showTab(second, "b.txt");
    await focusEditor(second);
    await second.key("Ctrl+S");
    await until(() => !backupsHave(profile, "edited b"), "the second window to prune");
    await sleep(700);
    for (const text of ["text of x", "text of y"]) assert.ok(backupsHave(profile, text), `backup "${text}" after the second window pruned`);
    assert.equal(readFileSync(a, "utf8"), "alpha\nedited a");
    assert.equal(readFileSync(b, "utf8"), "beta\nedited b");

    // What is left restores: the backups are the ones the sessions name.
    await app.kill();
    app = await launch({ port: 9516, profile });
    second = await app.window("w-1");
    assert.deepEqual(await overview(app), { main: { tabs: ["a.txt", x], dirty: [x] }, "w-1": { tabs: ["b.txt", y], dirty: [y] } });
    await showTab(app, x);
    assert.equal((await app.state()).text.trim(), "text of x");
    await showTab(second, y);
    assert.equal((await second.state()).text.trim(), "text of y");
  } finally {
    await app.kill();
    await removeProfile(profile);
  }
});

/** Hands paths to a window like a second start of Kladde or a drop does. */
const openIn = (win, label, paths) => invoke(win, "plugin:event|emit_to", { target: { kind: "WebviewWindow", label }, event: "open-paths", payload: paths });

test("a file that is open in another window is shown there, not opened a second time", async () => {
  const profile = tempProfile("kladde-windows-same-file");
  const [a, b, c, d, e] = ["a.txt", "b.txt", "c.txt", "d.txt", "e.txt"].map((name) => writeFixture(join(profile, "files"), name, `${name}\n`));
  let app = await launch({ port: 9517, profile, files: [a, b, c, d] });
  try {
    await app.waitFor(active("d.txt"));
    let second = await moveToNewWindow(app, app, "b.txt", "w-1");
    await dragOut(app, "d.txt", { label: "w-1" });
    await second.waitFor(active("d.txt"));
    await showTab(app, "a.txt");

    // Asked of the main window, open in the second one: that one shows it.
    await openIn(app, "main", [b]);
    await second.waitFor(active("b.txt"));
    assert.deepEqual(await overview(app), { main: { tabs: ["a.txt", "c.txt"], dirty: [] }, "w-1": { tabs: ["b.txt", "d.txt"], dirty: [] } });
    assert.equal((await app.state()).active, "a.txt");
    // The other way round.
    await openIn(app, "w-1", [c]);
    await app.waitFor(active("c.txt"));
    assert.deepEqual(await titles(second), ["b.txt", "d.txt"]);
    // A file that is open nowhere opens in the window that was asked; one of several goes where it is open.
    await openIn(app, "w-1", [e, a]);
    await second.waitFor(active("e.txt"));
    await app.waitFor(active("a.txt"));
    assert.deepEqual(await overview(app), { main: { tabs: ["a.txt", "c.txt"], dirty: [] }, "w-1": { tabs: ["b.txt", "d.txt", "e.txt"], dirty: [] } });
    await until(() => sessionTitles(profile, "w-1").includes("e.txt"), "the session of the second window");
    await app.kill();

    // Sessions that name a file in two windows (written by hand here): it is restored in one of them only.
    const file = join(profile, "data", "window-1.json");
    const session = JSON.parse(readFileSync(file, "utf8"));
    const twin = sessionOf(profile, "main").tabs.find((t) => t.title === "a.txt");
    session.tabs.push({ ...twin, id: "00000000-0000-4000-8000-000000000001" });
    writeFileSync(file, JSON.stringify(session));
    app = await launch({ port: 9517, profile });
    second = await app.window("w-1");
    assert.deepEqual(await overview(app), { main: { tabs: ["a.txt", "c.txt"], dirty: [] }, "w-1": { tabs: ["b.txt", "d.txt", "e.txt"], dirty: [] } });
  } finally {
    await app.kill();
    await removeProfile(profile);
  }
});

const rowOf = (i) => `row ${i} ${"x".repeat(24)}`;
const largeShown = (win, expected) =>
  win.waitFor(
    `(() => { const got = [...document.querySelectorAll('.large .line .text')].map((e) => e.textContent); return JSON.stringify(got.slice(0, ${expected.length})) === ${JSON.stringify(JSON.stringify(expected))}; })()`,
    10000,
  );
const largeReady = (win) => win.waitFor("document.querySelector('.large .line') && !document.body.innerText.includes('Indexing') && !document.querySelector('footer').textContent.includes('Restoring')", 15000);
const journals = (profile) => backupFiles(profile).filter((n) => n.endsWith(".large.json"));

test("a large file with unsaved edits moves to another window and keeps them", async () => {
  const profile = tempProfile("kladde-windows-large");
  // Everything above 50 KB opens in the large file view.
  writeFixture(join(profile, "data"), "settings.json", JSON.stringify({ largeFileThresholdMB: 0.05 }));
  const lines = Array.from({ length: 3000 }, (_, i) => rowOf(i)).join("\r\n") + "\r\n";
  const big = writeFixture(join(profile, "files"), "big.txt", lines);
  const a = writeFixture(join(profile, "files"), "a.txt", "alpha\n");
  let app = await launch({ port: 9518, profile, files: [a, big] });
  try {
    await largeReady(app);
    await app.eval("document.querySelector('.large .input').focus(), true");
    await app.key("Ctrl+Home");
    await app.type("X");
    await largeShown(app, [`X${rowOf(0)}`, rowOf(1)]);
    await until(() => journals(profile).length === 1, "the journal of the edit", 15000);

    let second = await moveToNewWindow(app, app, "big.txt", "w-1");
    await largeReady(second);
    await largeShown(second, [`X${rowOf(0)}`, rowOf(1)]);
    assert.deepEqual(await overview(app), { main: { tabs: ["a.txt"], dirty: [] }, "w-1": { tabs: ["big.txt"], dirty: ["big.txt"] } });
    // The edits came with the tab, not through the journal of a crash: nothing to confirm, nothing reported.
    assert.equal(await second.eval("document.querySelector('.banner')?.textContent ?? null"), null);
    assert.equal(await second.eval("document.querySelector('.notice')?.textContent ?? null"), null);
    assert.equal(await app.eval("document.querySelector('.notice')?.textContent ?? null"), null);
    // The cursor came along: typing goes on behind the X.
    await second.eval("document.querySelector('.large .input').focus(), true");
    await second.type("Y");
    await largeShown(second, [`XY${rowOf(0)}`, rowOf(1)]);
    // Undo reaches back over the move. Typing without a pause is one step, so it takes the Y alone or both letters.
    await second.key("Ctrl+Z");
    const first = "document.querySelector('.large .line .text')?.textContent";
    await second.waitFor(`${first} !== ${JSON.stringify(`XY${rowOf(0)}`)}`);
    assert.ok([`X${rowOf(0)}`, rowOf(0)].includes(await second.eval(first)), await second.eval(first));
    await second.key("Ctrl+Y");
    await largeShown(second, [`XY${rowOf(0)}`]);
    await second.waitFor("!!document.querySelector('.tab.dirty')");
    assert.equal(readFileSync(big, "utf8"), lines, "nothing was written to the file");
    await until(() => journals(profile).length === 1 && sessionTitles(profile, "w-1").includes("big.txt") && !sessionTitles(profile, "main").includes("big.txt"), "the sessions after the move");
    await until(() => JSON.parse(readFileSync(join(profile, "data", "backup", journals(profile)[0]), "utf8")).addedLen === 2, "the journal of the second window", 15000);

    // A crash now: the edits come back in the window the tab moved to.
    await app.kill();
    app = await launch({ port: 9518, profile });
    second = await app.window("w-1");
    await second.waitFor("!!document.querySelector('.tab.dirty')", 15000);
    await largeReady(second);
    await largeShown(second, [`XY${rowOf(0)}`, rowOf(1)]);
    assert.deepEqual(await overview(app), { main: { tabs: ["a.txt"], dirty: [] }, "w-1": { tabs: ["big.txt"], dirty: ["big.txt"] } });

    // Closing the window gives the large tab back to the main window, still with its edits; saving writes them.
    await app.closeWindow("w-1");
    await app.waitForWindows(["main"]);
    await app.waitFor(hasTab("big.txt"));
    await showTab(app, "big.txt");
    await largeReady(app);
    await largeShown(app, [`XY${rowOf(0)}`, rowOf(1)]);
    assert.deepEqual((await app.state()).dirty, ["big.txt"]);
    await app.eval("document.querySelector('.large .input').focus(), true");
    await app.key("Ctrl+S");
    await app.waitFor("!document.querySelector('.tab.dirty')", 15000);
    assert.equal(readFileSync(big, "utf8"), "XY" + lines);
    await until(() => journals(profile).length === 0, "the journal to be removed");
  } finally {
    await app.kill();
    await removeProfile(profile);
  }
});

const wrapped = (win) => win.eval("document.querySelector('.cm-content').classList.contains('cm-lineWrapping')");
const fontSize = (px) => `getComputedStyle(document.documentElement).getPropertyValue('--editor-font-size') === '${px}px'`;

test("a changed setting applies in every window at once", async () => {
  const profile = tempProfile("kladde-windows-settings");
  const a = writeFixture(join(profile, "files"), "a.txt", "alpha\n");
  const b = writeFixture(join(profile, "files"), "b.txt", "beta\n");
  const app = await launch({ port: 9519, profile, files: [a, b] });
  try {
    await app.waitFor(active("b.txt"));
    const second = await moveToNewWindow(app, app, "b.txt", "w-1");
    assert.equal(await wrapped(second), false);

    // The settings page of the main window: a switch, a number, a theme.
    await app.key("Ctrl+Alt+S");
    await app.waitFor(`${active("Settings")} && document.querySelector('.page [data-setting=wordWrap] .switch')`);
    await app.click(".page [data-setting=wordWrap] .switch");
    await second.waitFor("document.querySelector('.cm-content').classList.contains('cm-lineWrapping')");
    await app.eval("(() => { const i = document.querySelector('.page [data-setting=fontSize] input'); i.focus(); i.select(); return true; })()");
    await app.type("20");
    await app.key("Tab");
    await app.waitFor(fontSize(20));
    await second.waitFor(fontSize(20));
    await app.eval("(() => { const s = document.querySelector('.page [data-setting=theme] select'); s.value = 'latte'; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()");
    await app.waitFor("document.documentElement.dataset.theme === 'latte'");
    await second.waitFor("document.documentElement.dataset.theme === 'latte'");
    await showTab(app, "a.txt");
    assert.equal(await wrapped(app), true);

    // settings.json edited and saved in the other window: the main window follows, its settings page included.
    await palette(second, "Open settings (settings.json)");
    await second.waitFor(active("settings.json"));
    await focusEditor(second);
    await second.key("Ctrl+A");
    await second.type(JSON.stringify({ fontSize: 17, theme: "mocha" }));
    await second.key("Ctrl+S");
    await second.waitFor(`${fontSize(17)} && document.documentElement.dataset.theme === 'mocha'`);
    await app.waitFor(`${fontSize(17)} && document.documentElement.dataset.theme === 'mocha'`);
    await showTab(app, "Settings");
    assert.equal(await app.eval("document.querySelector('.page [data-setting=fontSize] input').value"), "17");
    // settings.json is open in the second window now: the main window shows it there instead of opening it again.
    await showTab(app, "a.txt");
    await palette(app, "Open settings (settings.json)");
    await sleep(500);
    assert.deepEqual(await titles(app), ["a.txt", "Settings"]);
    assert.equal((await second.state()).active, "settings.json");
  } finally {
    await app.kill();
    await removeProfile(profile);
  }
});

test("the update check runs once, in the main window, whichever window asks for it", async () => {
  // A local server plays the release feed (KLADDE_UPDATE_URL, honored only with an isolated profile). Nothing is
  // downloaded or installed.
  const requests = [];
  const server = createServer((req, res) => {
    requests.push(req.url);
    if (req.url !== "/latest.json") return void res.writeHead(404).end();
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ version: "99.9.9", notes: "Fake release", pub_date: "2030-01-01T00:00:00Z", platforms: { "windows-x86_64": { signature: "ZmFrZQ==", url: `http://127.0.0.1:${server.address().port}/setup.exe` } } }));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const env = { KLADDE_UPDATE_URL: `http://127.0.0.1:${server.address().port}/latest.json` };
  const checks = () => requests.filter((r) => r === "/latest.json").length;
  const profile = tempProfile("kladde-windows-update");
  const a = writeFixture(join(profile, "files"), "a.txt", "alpha\n");
  const b = writeFixture(join(profile, "files"), "b.txt", "beta\n");
  let app = await launch({ port: 9520, profile, files: [a, b], env });
  try {
    await app.waitFor(active("b.txt"));
    await moveToNewWindow(app, app, "b.txt", "w-1");
    await until(() => sessionTitles(profile, "w-1").includes("b.txt"), "the session of the second window");
    await app.close();
    // Whether the first start got as far as its check or not: the next one checks again.
    rmSync(join(profile, "data", "last-update-check"), { force: true });
    requests.length = 0;

    // Two windows start: one check, one banner.
    app = await launch({ port: 9520, profile, env });
    const second = await app.window("w-1");
    await app.waitFor("!!document.querySelector('.update')", 20000);
    await sleep(2000);
    assert.equal(checks(), 1, "one check for all windows");
    assert.equal(await second.eval("!!document.querySelector('.update')"), false);

    // The command in the other window asks the main window to check: the banner comes back there.
    await app.eval("[...document.querySelectorAll('.update button')].find((b) => b.textContent.trim() === 'Later').click(), true");
    await app.waitFor("!document.querySelector('.update')");
    await palette(second, "Check for updates");
    await app.waitFor("!!document.querySelector('.update')", 10000);
    assert.equal(checks(), 2);
    assert.equal(await second.eval("!!document.querySelector('.update')"), false);
    assert.equal(requests.some((r) => r.endsWith(".exe")), false, "nothing is downloaded");
  } finally {
    await app.kill();
    await removeProfile(profile);
    server.close();
  }
});

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const DOCUMENT_TEXT = "document.querySelector('.fill:not(.hidden) .document-view')?.querySelector('.frame')?.contentDocument?.querySelector('.docx-wrapper')?.innerText ?? ''";
const documentShows = (text) => `(${DOCUMENT_TEXT}).includes(${JSON.stringify(text)})`;
const imageShown = "(() => { const i = document.querySelector('.image-view img'); return !!i && i.complete && i.naturalWidth === 1; })()";
const previewShows = (heading) => `document.querySelector('.preview .markdown h1')?.textContent === ${JSON.stringify(heading)}`;
const footer = (win) => win.eval("document.querySelector('footer').innerText");

test("image, Word document and Markdown tabs move with what they show", async () => {
  const profile = tempProfile("kladde-windows-kinds");
  const dir = join(profile, "files");
  const a = writeFixture(dir, "a.txt", "alpha\n");
  const pic = writeFixture(dir, "pic.png", PNG);
  const doc = writeFixture(dir, "doc.docx", await makeDocx({ pages: 1, marker: "Moved document" }));
  // UTF-16 with a BOM and CRLF: what a tab knows about its file besides the text.
  const notes = writeFixture(dir, "notes.md", Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("# Title\r\n\r\nbody text\r\n", "utf16le")]));
  const app = await launch({ port: 9521, profile, files: [a, pic, doc, notes] });
  try {
    await app.waitFor(active("notes.md"));
    const sessionTab = (label) => sessionOf(profile, label)?.tabs.find((t) => t.title === "notes.md");
    if (!(await app.eval(previewShows("Title")))) await palette(app, "Toggle Markdown preview");
    await app.waitFor(previewShows("Title"));
    assert.match(await footer(app), /UTF-16/);
    assert.match(await footer(app), /CRLF/);
    await until(() => sessionTab("main") && sessionTab("main").preview !== "off", "the session to know the preview");
    const before = sessionTab("main");

    const second = await moveToNewWindow(app, app, "notes.md", "w-1");
    await second.waitFor(previewShows("Title"));
    assert.match(await footer(second), /UTF-16/);
    assert.match(await footer(second), /CRLF/);
    await until(() => sessionTab("w-1"), "the session of the new window");
    const { cursor: _c, scrollTop: _s, ...kept } = before;
    const { cursor: _c2, scrollTop: _s2, ...now } = sessionTab("w-1");
    assert.deepEqual(now, kept, "the tab is the same one: id, encoding, BOM, line endings, language, preview");
    // Saving there writes the file as it was encoded.
    await focusEditor(second);
    await second.key("Ctrl+End");
    await second.type("more");
    await second.key("Ctrl+S");
    await second.waitFor("!document.querySelector('.tab.dirty')");
    assert.deepEqual(readFileSync(notes), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("# Title\r\n\r\nbody text\r\nmore", "utf16le")]));

    await dragOut(app, "pic.png", { label: "w-1" });
    await second.waitFor(`${active("pic.png")} && ${imageShown}`, 10000);
    await dragOut(app, "doc.docx", { label: "w-1" });
    await second.waitFor(active("doc.docx"));
    await second.waitFor(documentShows("Moved document"), 30000);
    assert.deepEqual(await overview(app), { main: { tabs: ["a.txt"], dirty: [] }, "w-1": { tabs: ["notes.md", "pic.png", "doc.docx"], dirty: [] } });

    // And back, when their window closes.
    await app.closeWindow("w-1");
    await app.waitForWindows(["main"]);
    await app.waitFor(hasTab("doc.docx"));
    assert.deepEqual(await titles(app), ["a.txt", "notes.md", "pic.png", "doc.docx"]);
    await showTab(app, "doc.docx");
    await app.waitFor(documentShows("Moved document"), 30000);
    await showTab(app, "pic.png");
    await app.waitFor(imageShown, 10000);
    await showTab(app, "notes.md");
    await app.waitFor(previewShows("Title"));
    assert.match(await footer(app), /UTF-16/);
  } finally {
    await app.kill();
    await removeProfile(profile);
  }
});
