// File handling robustness (issue #35): saves that cannot happen (a read-only file, a full disk, a file another
// program holds) say why, keep the file as it was and keep the edits; a change on disk is not overwritten without
// asking; a network share that does not answer does not hold back hot exit; names Windows treats specially are the
// files they name; and a missing WebView2 runtime is reported instead of a silent exit. The Rust side of each case
// is tested in files.rs. Needs a debug build:
//   npx tauri build --debug --no-bundle && node --test tests/e2e/robustness.test.mjs
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { DEBUG_EXE, launch, removeProfile, tempProfile, writeFixture } from "./kladde.mjs";

const profiles = [];
after(async () => {
  for (const dir of profiles) await removeProfile(dir);
});
function profile(name) {
  const dir = tempProfile(`kladde-robust-${name}`);
  profiles.push(dir);
  return dir;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const activeIs = (title) => `document.querySelector('.tab.active .title')?.textContent === ${JSON.stringify(title)}`;
const focusEditor = (app) => app.eval("document.querySelector('.cm-content').focus(), true");
const clickButton = (app, selector, label) =>
  app.eval(`[...document.querySelectorAll(${JSON.stringify(selector)})].find((b) => b.textContent.trim() === ${JSON.stringify(label)}).click(), true`);
const noticeMatches = (re) => `/${re.source}/.test(document.querySelector('.notice span')?.textContent ?? '')`;

async function until(condition, what, timeout = 8000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await condition()) return;
    await sleep(50);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

/** The current backup texts of a profile. */
function backups(dir) {
  const folder = join(dir, "data", "backup");
  if (!existsSync(folder)) return [];
  return readdirSync(folder)
    .filter((n) => /^[^.]+\.txt$/.test(n))
    .flatMap((n) => {
      try {
        return [readFileSync(join(folder, n), "utf8")];
      } catch {
        return [];
      }
    });
}

/** Types at the start of the active tab and waits until it shows as unsaved. */
async function edit(app, text) {
  await focusEditor(app);
  await app.key("Ctrl+Home");
  await app.type(text);
  await app.waitFor("document.querySelector('.tab.active.dirty')");
}

/** Ctrl+S, then waits for the error notice the save must show; the tab stays unsaved. */
async function failingSave(app, message) {
  await app.key("Ctrl+S");
  await app.waitFor(noticeMatches(message), 10000);
  assert.ok(await app.eval("!!document.querySelector('.tab.active.dirty')"), "the tab is still unsaved");
}

async function save(app) {
  await app.key("Ctrl+S");
  await app.waitFor("!document.querySelector('.tab.active.dirty')", 10000);
}

test("a read-only file is not saved: the notice says why, the file and the edits stay; saving works once it is writable", async () => {
  const dir = profile("read-only");
  const file = writeFixture(dir, "locked-down.txt", "original\n");
  chmodSync(file, 0o444);
  const app = await launch({ port: 9483, profile: dir, files: [file] });
  try {
    await app.waitFor(activeIs("locked-down.txt"));
    await edit(app, "edited ");
    await failingSave(app, /read-only/);
    assert.equal(readFileSync(file, "utf8"), "original\n");
    chmodSync(file, 0o666);
    await save(app);
    assert.equal(readFileSync(file, "utf8"), "edited original\n");
  } finally {
    await app.kill();
    chmodSync(file, 0o666);
  }
});

test("a full disk during a save keeps the original intact, and the edits survive a crash", async () => {
  const dir = profile("disk-full");
  const file = writeFixture(dir, "full.txt", "the original content\n");
  // Saving a user's file sees 4 bytes of free space (KLADDE_TEST_DISK_FREE, isolated profile only).
  let app = await launch({ port: 9484, profile: dir, files: [file], env: { KLADDE_TEST_DISK_FREE: "4" } });
  try {
    await app.waitFor(activeIs("full.txt"));
    await edit(app, "more text that does not fit ");
    await failingSave(app, /not enough space/);
    assert.equal(readFileSync(file, "utf8"), "the original content\n");
    assert.deepEqual(readdirSync(dir).filter((n) => n.includes("kladde")), [], "no temporary file is left");
    await until(() => backups(dir).some((t) => t.includes("does not fit")), "the backup");
  } finally {
    await app.kill();
  }
  app = await launch({ port: 9485, profile: dir });
  try {
    await app.waitFor(activeIs("full.txt"));
    const state = await app.state();
    assert.deepEqual(state.dirty, ["full.txt"]);
    assert.match(state.text, /more text that does not fit the original content/);
    await save(app);
    assert.equal(readFileSync(file, "utf8"), "more text that does not fit the original content\n");
  } finally {
    await app.kill();
  }
});

/** Holds a file open the way Word does (reading shared, writing denied) until the returned function is called. */
async function holdFile(path) {
  const script = "$f = [IO.File]::Open($env:HOLD_PATH, 'Open', 'Read', 'Read'); [Console]::Out.WriteLine('held'); [Console]::Out.Flush(); Start-Sleep -Seconds 120";
  const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
    env: { ...process.env, HOLD_PATH: path },
    stdio: ["ignore", "pipe", "inherit"],
    windowsHide: true,
  });
  await new Promise((resolve, reject) => {
    child.stdout.on("data", (d) => String(d).includes("held") && resolve());
    child.once("exit", (code) => reject(new Error(`the holder exited with ${code}`)));
  });
  return () =>
    new Promise((resolve) => {
      child.once("exit", resolve);
      child.kill();
    });
}

test("a file another program holds is not saved: the notice says so, and saving works once it is released", async () => {
  const dir = profile("held");
  const file = writeFixture(dir, "held.txt", "original\n");
  const app = await launch({ port: 9486, profile: dir, files: [file] });
  let release;
  try {
    await app.waitFor(activeIs("held.txt"));
    release = await holdFile(file);
    await edit(app, "edited ");
    await failingSave(app, /Another program has the file open/);
    await release();
    release = null;
    assert.equal(readFileSync(file, "utf8"), "original\n");
    await save(app);
    assert.equal(readFileSync(file, "utf8"), "edited original\n");
  } finally {
    await release?.();
    await app.kill();
  }
});

test("a backup or session that cannot be written for a moment is written once it can be, without another edit", async () => {
  const dir = profile("backup-held");
  const app = await launch({ port: 9550, profile: dir });
  const data = join(dir, "data");
  const session = () => JSON.parse(readFileSync(join(data, "session.json"), "utf8"));
  const named = () => session().tabs.map((t) => t.title);
  let release;
  try {
    await edit(app, "first");
    await until(() => backups(dir).includes("first"), "the first backup");
    const [name] = readdirSync(join(data, "backup")).filter((n) => /^[^.]+\.txt$/.test(n));

    // A virus scanner that takes longer than the renames of `write_atomic` are tried again.
    release = await holdFile(join(data, "backup", name));
    await edit(app, "second ");
    await app.waitFor(noticeMatches(/Could not back up the unsaved changes/));
    assert.deepEqual(backups(dir), ["first"]);
    await release();
    release = null;
    await until(() => backups(dir).includes("second first"), "the backup after the file was released");
    await app.waitFor("!/Could not back up/.test(document.querySelector('.notice span')?.textContent ?? '')");

    release = await holdFile(join(data, "session.json"));
    const before = named().length;
    await app.eval("document.querySelector('.tabbar .new').click(), true");
    await sleep(100);
    await edit(app, "third");
    await until(() => backups(dir).includes("third"), "the backup of the new tab");
    await sleep(1000);
    assert.equal(named().length, before);
    await release();
    release = null;
    await until(() => named().length === before + 1 && session().tabs.every((t) => t.hasBackup), "the session after the file was released");
  } finally {
    await release?.();
    await app.kill();
  }
});

/** Rewrites a file as another program would, with a modification time that surely differs. */
function changeOnDisk(file, text, secondsAhead) {
  writeFileSync(file, text);
  const when = new Date(Date.now() + secondsAhead * 1000);
  utimesSync(file, when, when);
}

test("a save does not overwrite a change on disk without asking; Keep my version sticks", async () => {
  const dir = profile("external");
  const file = writeFixture(dir, "shared.txt", "one\n");
  const app = await launch({ port: 9487, profile: dir, files: [file] });
  try {
    await app.waitFor(activeIs("shared.txt"));
    await edit(app, "mine ");

    // Changed on disk, saved before anything was decided: Kladde asks, Cancel writes nothing. Two saves in a row
    // share one question (a second dialog used to replace the first, whose save then never finished).
    changeOnDisk(file, "theirs\n", 10);
    await app.key("Ctrl+S");
    await app.key("Ctrl+S");
    await app.waitFor("/changed by another program/.test(document.querySelector('.dialog .message')?.textContent ?? '')");
    await clickButton(app, ".dialog button", "Cancel");
    await app.waitFor("!document.querySelector('.dialog')");
    await sleep(500);
    assert.equal(await app.eval("document.querySelector('.dialog .message')?.textContent ?? null"), null, "a second question");
    assert.equal(readFileSync(file, "utf8"), "theirs\n");
    assert.deepEqual((await app.state()).dirty, ["shared.txt"]);

    // Keep my version: the banner stays away for that change, and the save does not ask again.
    await app.waitFor("document.querySelector('.banner')", 10000);
    await clickButton(app, ".banner button", "Keep my version");
    await sleep(4500);
    assert.equal(await app.eval("document.querySelector('.banner')?.textContent ?? null"), null, "the banner came back");
    await save(app);
    assert.equal(readFileSync(file, "utf8"), "mine one\n");

    // A newer change asks again; Save anyway writes.
    await edit(app, "again ");
    changeOnDisk(file, "theirs again\n", 20);
    await app.key("Ctrl+S");
    await app.waitFor("/changed by another program/.test(document.querySelector('.dialog .message')?.textContent ?? '')");
    await clickButton(app, ".dialog button", "Save anyway");
    await app.waitFor("!document.querySelector('.tab.active.dirty')", 10000);
    assert.equal(readFileSync(file, "utf8"), "again mine one\n");
  } finally {
    await app.kill();
  }
});

test("change checks that hang (a network share that does not answer) do not hold back the backups", async () => {
  const dir = profile("slow-share");
  const file = writeFixture(dir, "remote.txt", "on a share\n");
  // Every change check waits a minute (KLADDE_STAT_DELAY_MS, isolated profile only), like a share whose server is gone.
  const app = await launch({ port: 9488, profile: dir, files: [file], env: { KLADDE_STAT_DELAY_MS: "60000" } });
  try {
    await app.waitFor(activeIs("remote.txt"));
    // More hanging checks than the async runtime has worker threads (one per core). They used to run on those
    // threads and starved every other command, the backup and session writes included.
    await app.eval(`(() => {
      for (let i = 0; i < 24; i++) window.__TAURI_INTERNALS__.invoke("stat_files", { paths: [${JSON.stringify(file)}] }).catch(() => {});
      return true;
    })()`);
    await sleep(500);
    await focusEditor(app);
    await app.key("Ctrl+T");
    await app.type("typed while the share hangs");
    await until(() => backups(dir).some((t) => t.includes("typed while the share hangs")), "the backup", 8000);
  } finally {
    await app.kill();
  }
});

/** A path in the `\\?\` form, which reaches names that Win32 path parsing changes. */
const verbatim = (path) => `\\\\?\\${path}`;

test("names with a trailing dot and device names open and save the file they name, not another one", async () => {
  const dir = profile("special-names");
  const folder = join(dir, "files");
  mkdirSync(folder);
  writeFileSync(join(folder, "notes"), "the other file\n");
  writeFileSync(verbatim(join(folder, "notes.")), "with a dot\n");
  writeFileSync(verbatim(join(folder, "nul")), "not a device\n");
  const app = await launch({ port: 9489, profile: dir, files: [join(folder, "notes."), join(folder, "nul")] });
  try {
    await app.waitFor("document.querySelectorAll('.tab').length === 2");
    assert.deepEqual((await app.state()).tabs, ["notes.", "nul"]);
    await app.waitFor(activeIs("nul"));
    assert.match((await app.state()).text, /not a device/);
    await edit(app, "saved ");
    await save(app);
    assert.equal(readFileSync(verbatim(join(folder, "nul")), "utf8"), "saved not a device\n");

    await app.eval(`[...document.querySelectorAll('.tab')].find((t) => t.querySelector('.title')?.textContent === 'notes.').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 })), true`);
    await app.waitFor(activeIs("notes."));
    assert.match((await app.state()).text, /with a dot/);
    await edit(app, "saved ");
    await save(app);
    assert.equal(readFileSync(verbatim(join(folder, "notes.")), "utf8"), "saved with a dot\n");
    assert.equal(readFileSync(join(folder, "notes"), "utf8"), "the other file\n");

    // The Recycle Bin is reached through the shell, which would take `notes.` for `notes`: refused.
    const refused = await app.eval(
      `window.__TAURI_INTERNALS__.invoke("recycle_file", { path: ${JSON.stringify(join(folder, "notes."))} }).then(() => "recycled", (e) => String(e))`,
    );
    assert.match(refused, /does not move it to the Recycle Bin/);
    assert.ok(existsSync(join(folder, "notes")) && existsSync(verbatim(join(folder, "notes."))));
  } finally {
    await app.kill();
    // Node's recursive delete goes through Win32 names, which cannot reach these two.
    for (const name of ["notes.", "nul"]) {
      try {
        unlinkSync(verbatim(join(folder, name)));
      } catch {
        /* already gone */
      }
    }
  }
});

test("without WebView2 Kladde exits with a message instead of silently", async () => {
  const dir = profile("no-webview2");
  const empty = join(dir, "no-runtime-here");
  mkdirSync(empty);
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^WEBVIEW2_/i.test(name)));
  // WebView2's loader looks for the runtime only in this folder, which has none: as on a machine without it. An
  // isolated profile reports on stderr instead of showing the dialog a user gets.
  const child = spawn(DEBUG_EXE, [], {
    env: { ...inherited, KLADDE_DATA_DIR: join(dir, "data"), WEBVIEW2_BROWSER_EXECUTABLE_FOLDER: empty },
    stdio: ["ignore", "ignore", "pipe"],
  });
  let stderr = "";
  child.stderr.on("data", (d) => (stderr += d));
  const code = await Promise.race([new Promise((resolve) => child.once("exit", resolve)), sleep(20000).then(() => "running")]);
  if (code === "running") child.kill();
  assert.equal(code, 1, `Kladde did not exit (stderr: ${stderr})`);
  assert.match(stderr, /needs the Microsoft Edge WebView2 Runtime/);
});
