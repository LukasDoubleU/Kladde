// MDZip archives (issue #46): a `.mdz` opens as the Markdown note in it, with its images in Live Preview and in the
// preview; a save replaces the note and nothing else; images are pasted into the archive; converting, Save As in every
// direction, extracting, removing unused images; and all the ways a tab reads or writes its file (hot exit, changes by
// other programs, rename, another window, a full disk, an interrupted save), none of which may write text over the ZIP.
// What the format allows and refuses is tested in Rust (src-tauri/src/mdz.rs). Needs a debug build:
//   npx tauri build --debug --no-bundle && node --test tests/e2e/mdz.test.mjs
//
// Pasting is a synthetic ClipboardEvent, so the user's clipboard is never touched, and the native file dialogs are
// answered in the page (see `stubDialogs`).
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { after, test } from "node:test";
import { deflateSync } from "node:zlib";
import { launch, removeProfile, tempProfile, writeFixture } from "./kladde.mjs";
import { makeZip, readZip } from "./zip.mjs";

const profile = tempProfile("kladde-mdz");
after(() => removeProfile(profile));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function until(condition, what, timeout = 8000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    // A file that is not there yet, or half there, is not an answer.
    if (await Promise.resolve().then(condition).catch(() => false)) return;
    await sleep(50);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

/** A PNG of one color; the width tells the images of a test apart. */
function png(width, height = 4) {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
    return n >>> 0;
  });
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    let c = 0xffffffff;
    for (const b of body) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE((c ^ 0xffffffff) >>> 0, body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 0, 0, 0, 0], 8);
  const rows = Buffer.alloc((width + 1) * height, 0x80);
  for (let y = 0; y < height; y++) rows[y * (width + 1)] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const MANIFEST = {
  spec: { name: "mdzip-spec", version: "1.2.0" },
  title: "Trip",
  entryPoint: "index.md",
  modified: "2020-01-01T00:00:00Z",
  "x-later": { zebra: 1.5, apple: [null, "ä"] },
};
const NOTE = "# Trip\n\nThe view:\n\n![view](images/view.png)\n\nlast line\n";

const zipOf = (note = NOTE, more = [], manifest = MANIFEST) =>
  makeZip([
    ["manifest.json", JSON.stringify(manifest)],
    ["index.md", note],
    ["images/view.png", png(31)],
    ["other/data.bin", Buffer.from([0, 1, 2, 255])],
    ...more,
  ]);

/** A folder of its own for the files of one test. */
function folder(name) {
  const dir = join(profile, "files", name);
  mkdirSync(dir, { recursive: true });
  return dir;
}

const entries = (path) => readZip(readFileSync(path));
const noteOf = (path, entry = "index.md") => entries(path).get(entry)?.data.toString("utf8");
const names = (path) => [...entries(path).keys()].sort();

/** Every entry but the note and the manifest is as it was, down to its stored bytes. */
function assertRestUntouched(path, before) {
  const now = entries(path);
  for (const [name, { method, raw }] of readZip(before)) {
    if (name === "index.md" || name === "manifest.json") continue;
    assert.equal(now.get(name)?.method, method, name);
    assert.ok(now.get(name).raw.equals(raw), `${name} is unchanged`);
  }
}

/** Runs a body with Kladde started on the given files, with a profile folder of its own. */
async function session({ port, paths = [], settings = { markdownPreview: "split" }, dir = tempProfile("kladde-mdz-run"), keep = false, env }, body) {
  if (settings) writeFixture(join(dir, "data"), "settings.json", JSON.stringify(settings));
  const app = await launch({ port, profile: dir, files: paths, env });
  try {
    await body(app, dir);
  } finally {
    await app.kill().catch(() => {});
    if (!keep) await removeProfile(dir);
  }
}

const activeIs = (title) => `document.querySelector('.tab.active .title')?.textContent === ${JSON.stringify(title)}`;
const focusEditor = (win) => win.eval("document.querySelector('.cm-content').focus(), true");
const notice = (win) => win.eval("document.querySelector('.notice span')?.textContent ?? null");
const waitNotice = (win, part) => win.waitFor(`document.querySelector('.notice span')?.textContent.includes(${JSON.stringify(part)})`, 8000);
const clean = (win) => win.waitFor("!document.querySelector('.tab.active.dirty')", 8000);
const dirty = (win) => win.waitFor("!!document.querySelector('.tab.active.dirty')");

/** The images shown in the preview and in the editor, by width (0: not loaded). */
const shown = (win) =>
  win.eval(`Object.fromEntries(['.markdown', '.cm-content'].map((root) => [root === '.markdown' ? 'preview' : 'editor',
    [...document.querySelectorAll(root + ' img')].map((i) => i.complete ? i.naturalWidth : 0)]))`);
const imageOf = (root, width) =>
  `[...document.querySelectorAll('${root} img')].some((i) => i.complete && i.naturalWidth === ${width} && i.src.startsWith('blob:'))`;
/** Waits until an image of this width is there in both views (the cursor must not be on its line). */
async function waitImage(win, width) {
  await win.waitFor(imageOf(".markdown", width), 10000);
  await win.waitFor(imageOf(".cm-content", width), 10000);
}

/** Types at the very start or end of the note. */
async function typeAt(win, where, text) {
  await focusEditor(win);
  await win.key(where === "start" ? "Ctrl+Home" : "Ctrl+End");
  await win.type(text);
}

async function save(win) {
  await focusEditor(win);
  await win.key("Ctrl+S");
}

async function palette(win, command) {
  // The first key press after a launch is sometimes not delivered: once more then.
  await win.key("Ctrl+Shift+P").catch(() => win.key("Ctrl+Shift+P"));
  await win.type(command);
  await win.waitFor(`[...document.querySelectorAll('.picker .list *')].some((e) => e.textContent.includes(${JSON.stringify(command)}))`);
  await win.key("Enter");
}

/** Answers the open question with the button of this label and returns the question. */
async function answer(win, label) {
  await win.waitFor("!!document.querySelector('.dialog')", 8000);
  const text = await win.eval("document.querySelector('.dialog').innerText");
  await win.eval(`(() => {
    const b = [...document.querySelectorAll('.dialog button')].find((b) => b.textContent.trim() === ${JSON.stringify(label)});
    if (!b) throw new Error('no button ' + ${JSON.stringify(label)} + ' in ' + document.querySelector('.dialog').innerText);
    b.click();
  })()`);
  return text;
}

/**
 * Replaces the page's fetch, which carries Tauri's calls: the native file dialogs are answered with `window.__answer`
 * and recorded, everything else goes through. Checked with a harmless call, or a real dialog could open.
 */
async function stubDialogs(win, dir) {
  await win.eval(`(() => {
    const original = window.fetch.bind(window);
    window.__ipc = [];
    window.__dialogs = [];
    window.__answer = null;
    window.fetch = (input, init) => {
      const url = decodeURIComponent(String(input?.url ?? input));
      window.__ipc.push(url);
      if (/plugin:dialog\\|(save|open)$/.test(url)) {
        window.__dialogs.push(JSON.parse(init.body).options.defaultPath ?? null);
        return Promise.resolve(new Response(JSON.stringify(window.__answer), { headers: { "Content-Type": "application/json", "Tauri-Response": "ok" } }));
      }
      return original(input, init);
    };
  })()`);
  await win.eval(`window.__TAURI_INTERNALS__.invoke("stat_file", { path: ${JSON.stringify(dir)} })`);
  assert.equal(await win.eval('window.__ipc.some((u) => u.endsWith("stat_file"))'), true, "the IPC calls pass through the page's fetch");
}

const answerDialogs = (win, path) => win.eval(`window.__answer = ${JSON.stringify(path)}, true`);

async function saveAs(win, path) {
  await answerDialogs(win, path);
  await focusEditor(win);
  await win.key("Ctrl+Shift+S");
}

/** Pastes an image like Ctrl+V does, without the clipboard. */
const pasteImage = (win, bytes) =>
  win.eval(`(() => {
    const data = new DataTransfer();
    const bytes = Uint8Array.from(atob(${JSON.stringify(bytes.toString("base64"))}), (c) => c.charCodeAt(0));
    data.items.add(new File([bytes], 'image.png', { type: 'image/png' }));
    const event = new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true });
    document.querySelector('.cm-content').dispatchEvent(event);
    return event.defaultPrevented;
  })()`);

test("an archive opens as its note, with its images in both views and nothing from beside it", async () => {
  const dir = folder("open");
  // What lies next to the archive on the disk must not be shown, however a link spells it.
  writeFileSync(join(dir, "beside.png"), png(77));
  mkdirSync(join(dir, "images"));
  writeFileSync(join(dir, "images", "disk.png"), png(78));
  const disk = join(dir, "beside.png").replaceAll("\\", "/");
  const note = `${NOTE}
![out](../beside.png) ![up](images/../../beside.png) ![disk](images/disk.png) ![path](<${disk}>)
<img src="http://asset.localhost/${encodeURIComponent(join(dir, "beside.png"))}">
<img srcset="http://asset.localhost/${encodeURIComponent(join(dir, "beside.png"))} 1x">
<img src="file:///${disk}">

![drawing](images/dr%C3%A4wing%201.svg)

end
`;
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="41" height="10"><rect width="41" height="10"/></svg>';
  const file = writeFixture(dir, "trip.mdz", zipOf(note, [["images/dräwing 1.svg", svg]]));
  const before = readFileSync(file);
  await session({ port: 9530, paths: [file] }, async (app) => {
    await app.waitFor(activeIs("trip.mdz"));
    await waitImage(app, 31);
    await waitImage(app, 41);
    await app.waitFor("document.querySelector('footer').innerText.includes('MDZip')");
    const state = await app.state();
    assert.deepEqual(state.dirty, []);
    assert.equal(state.notice, null);
    assert.equal(await app.eval(`document.querySelector('footer button[title="Select language"]').textContent.trim()`), "Markdown");
    await sleep(500);
    const { preview, editor } = await shown(app);
    for (const width of [...preview, ...editor]) assert.ok([0, 31, 41].includes(width), `an image from the disk is shown (${width})`);
    assert.equal(await app.eval("document.querySelector('.markdown').innerHTML.includes('asset.localhost')"), false);
  });
  assert.ok(readFileSync(file).equals(before), "opening writes nothing");
  assert.deepEqual(readdirSync(dir).sort(), ["beside.png", "images", "trip.mdz"], "nothing is unpacked");
});

test("a save replaces the note and nothing else, again and again", async () => {
  const dir = folder("save");
  const before = zipOf(NOTE.replaceAll("\n", "\r\n"));
  const file = writeFixture(dir, "trip.mdz", before);
  await session({ port: 9531, paths: [file] }, async (app) => {
    await app.waitFor(activeIs("trip.mdz"));
    for (const word of ["one ", "two ", "three "]) {
      await typeAt(app, "end", word);
      await dirty(app);
      assert.equal(noteOf(file).includes(word), false, "not before the save");
      await save(app);
      await clean(app);
      await until(() => noteOf(file).includes(word), "the save");
      assertRestUntouched(file, before);
      const { modified, producer, ...rest } = JSON.parse(entries(file).get("manifest.json").data);
      const { modified: old, ...expected } = MANIFEST;
      assert.deepEqual(rest, expected, "the manifest keeps what Kladde does not know");
      assert.notEqual(modified, old);
      assert.equal(producer, undefined, "whoever made the archive stays its maker");
    }
    assert.equal(noteOf(file), `${NOTE.replaceAll("\n", "\r\n")}one two three `, "CRLF stays CRLF");
    // Kladde's own saves are not a change by another program (it checks every 2 s).
    await sleep(2500);
    assert.equal(await app.eval("!!document.querySelector('.tab .badge')"), false);
    await waitImage(app, 31);

    await palette(app, "Change encoding");
    await sleep(200);
    assert.match((await notice(app)) ?? "", /always UTF-8/);
  });
  assert.deepEqual(readdirSync(dir), ["trip.mdz"], "no temporary file is left");
});

test("a pasted image is in the archive before its link is in the text; a foreign change before it is noticed", async () => {
  const dir = folder("paste");
  const before = zipOf();
  const file = writeFixture(dir, "trip.mdz", before);
  await session({ port: 9532, paths: [file] }, async (app) => {
    await app.waitFor(activeIs("trip.mdz"));
    await waitImage(app, 31);
    await typeAt(app, "start", "typed ");
    await app.key("Ctrl+End");
    assert.equal(await pasteImage(app, png(53)), true);
    await app.waitFor("document.querySelector('.cm-content').textContent.includes('images/image-')", 8000);
    const added = names(file).filter((n) => n.startsWith("images/image-"));
    assert.equal(added.length, 1);
    assert.ok(entries(file).get(added[0]).data.equals(png(53)));
    assertRestUntouched(file, before);
    assert.equal(noteOf(file), NOTE, "the text stays unsaved");
    await dirty(app);
    await app.key("Ctrl+Home");
    await waitImage(app, 53);
    await waitImage(app, 31);
    await sleep(2500);
    assert.equal(await app.eval("!!document.querySelector('.tab .badge')"), false, "its own write is no foreign change");

    // Another program changes the archive, and an image is pasted before Kladde has noticed: the paste keeps the
    // change and does not hide it.
    writeFileSync(file, zipOf("# Theirs\n", [["images/theirs.png", png(60)]]));
    await app.key("Ctrl+End");
    await pasteImage(app, png(54));
    await until(() => names(file).filter((n) => n.startsWith("images/image-")).length === 1 && names(file).includes("images/theirs.png"), "the second image");
    assert.equal(noteOf(file), "# Theirs\n");
    await app.waitFor("!!document.querySelector('.tab .badge')", 8000);
    // A save asks, and "Save anyway" replaces the note only.
    await save(app);
    assert.match(await answer(app, "Save anyway"), /changed by another program/);
    await clean(app);
    assert.match(noteOf(file), /^typed # Trip/);
    assert.ok(names(file).includes("images/theirs.png"), "what the other program added stays");
  });
});

test("a full disk: no link without its image, the archive stays, the text can still be copied out", async () => {
  const dir = folder("full");
  const file = writeFixture(dir, "trip.mdz", zipOf());
  const before = readFileSync(file);
  await session({ port: 9533, paths: [file], env: { KLADDE_TEST_DISK_FREE: "4" } }, async (app) => {
    await app.waitFor(activeIs("trip.mdz"));
    await focusEditor(app);
    await pasteImage(app, png(53));
    await waitNotice(app, "Could not save the pasted image");
    assert.equal(await app.eval("document.querySelector('.cm-content').textContent.includes('images/image-')"), false);
    assert.deepEqual((await app.state()).dirty, []);
    await typeAt(app, "end", "more");
    await save(app);
    await waitNotice(app, "Could not save trip.mdz");
    assert.deepEqual((await app.state()).dirty, ["trip.mdz"]);
  });
  assert.ok(readFileSync(file).equals(before));
  assert.deepEqual(readdirSync(dir), ["trip.mdz"]);
});

test("an archive with a damaged entry opens, cannot be saved, and its text gets out through Save As", async () => {
  const dir = folder("damaged");
  const bytes = zipOf();
  // One byte of the image, which its checksum notices.
  bytes[bytes.indexOf(png(31)) + 45] ^= 0xff;
  const file = writeFixture(dir, "trip.mdz", bytes);
  await session({ port: 9533, paths: [file] }, async (app) => {
    await app.waitFor(activeIs("trip.mdz"));
    await stubDialogs(app, dir);
    await typeAt(app, "end", "rescued");
    await save(app);
    await waitNotice(app, "Could not save trip.mdz");
    assert.deepEqual((await app.state()).dirty, ["trip.mdz"]);
    assert.ok(readFileSync(file).equals(bytes), "the original stays");
    await saveAs(app, join(dir, "copy.mdz"));
    await answer(app, "Save the text only");
    await app.waitFor(activeIs("copy.mdz"));
    assert.equal(noteOf(join(dir, "copy.mdz")), `${NOTE}rescued`);
    assert.ok(readFileSync(file).equals(bytes));
  });
});

test("pasting into an untitled note offers an archive; cancelling inserts nothing", async () => {
  const dir = folder("untitled");
  const target = join(dir, "fresh.mdz");
  await session({ port: 9534 }, async (app) => {
    await stubDialogs(app, dir);
    await focusEditor(app);
    await app.type("- a list");
    await app.key("Ctrl+Shift+V");
    await app.waitFor("!!document.querySelector('.markdown')");
    await focusEditor(app);
    await app.key("Ctrl+End");
    await pasteImage(app, png(53));
    await answer(app, "Cancel");
    await sleep(200);
    assert.equal(await app.eval("window.__dialogs.length"), 0);
    assert.equal((await app.state()).text.includes("!["), false);

    // Cancelled in the file dialog.
    await pasteImage(app, png(53));
    await answer(app, "Save as MDZip…");
    await app.waitFor("window.__dialogs.length === 1");
    assert.match(await app.eval("window.__dialogs[0]"), /^new \d+\.mdz$/);
    await sleep(200);
    assert.equal((await app.state()).text.includes("!["), false);
    assert.deepEqual(readdirSync(dir), []);

    await answerDialogs(app, target);
    await pasteImage(app, png(53));
    await answer(app, "Save as MDZip…");
    await app.waitFor(activeIs("fresh.mdz"), 8000);
    await app.waitFor(imageOf(".markdown", 53), 10000);
    const [image] = names(target).filter((n) => n.startsWith("images/"));
    assert.deepEqual(names(target), [image, "index.md", "manifest.json"]);
    assert.equal(noteOf(target), "- a list");
    await save(app);
    await clean(app);
    assert.equal(noteOf(target), `- a list![](${image})`);
    assert.equal(JSON.parse(entries(target).get("manifest.json").data).entryPoint ?? "index.md", "index.md");
  });
});

test("Convert to MDZip packs the local images and leaves the note alone", async () => {
  const dir = folder("convert");
  mkdirSync(join(dir, "assets"));
  mkdirSync(join(dir, "more"));
  writeFileSync(join(dir, "assets", "pic.png"), png(33));
  writeFileSync(join(dir, "more", "pic.png"), png(34));
  const note = '# Note\n\n![a](assets/pic.png)\n\n![b](more/pic.png "t")\n\n![a](./assets/pic.png)\n\n![gone](assets/gone.png)\n\n![web](https://example.invalid/x.png)\n\n`![a](assets/pic.png)`\n';
  const file = writeFixture(dir, "note.md", note);
  const target = join(dir, "note.mdz");
  await session({ port: 9535, paths: [file] }, async (app) => {
    await app.waitFor(activeIs("note.md"));
    await palette(app, "Convert to MDZip");
    await app.waitFor(activeIs("note.mdz"), 8000);
    await waitNotice(app, "with 2 images");
    assert.match(await notice(app), /assets\/gone\.png/);
    await app.waitFor(imageOf(".markdown", 33), 10000);
    await app.waitFor(imageOf(".markdown", 34), 10000);
    assert.equal(
      noteOf(target),
      '# Note\n\n![a](images/pic.png)\n\n![b](images/pic-2.png "t")\n\n![a](images/pic.png)\n\n![gone](assets/gone.png)\n\n![web](https://example.invalid/x.png)\n\n`![a](assets/pic.png)`\n',
    );
    assert.ok(entries(target).get("images/pic.png").data.equals(png(33)));
    assert.ok(entries(target).get("images/pic-2.png").data.equals(png(34)));

    // Not a second time over the archive that is there.
    const made = readFileSync(target);
    await showTab(app, "note.md");
    await palette(app, "Convert to MDZip");
    await waitNotice(app, "note.mdz already exists");
    assert.ok(readFileSync(target).equals(made));
  });
  assert.equal(readFileSync(file, "utf8"), note);
  assert.ok(readFileSync(join(dir, "assets", "pic.png")).equals(png(33)));
  assert.deepEqual(readdirSync(dir).sort(), ["assets", "more", "note.md", "note.mdz"]);
});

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
  await win.waitFor(activeIs(title));
}

test("Save As: from Markdown to an archive, to another archive, and out of it again", async () => {
  const dir = folder("save-as");
  mkdirSync(join(dir, "assets"));
  writeFileSync(join(dir, "assets", "pic.png"), png(33));
  writeFileSync(join(profile, "files", "outside.png"), png(35));
  const text = "# Note\n\n![a](assets/pic.png)\n\n![o](../outside.png)\n\nend\n";
  const file = writeFixture(dir, "note.md", text);
  const [one, two, plain] = ["one.mdz", "two.mdz", "plain.md"].map((n) => join(dir, n));
  await session({ port: 9536, paths: [file] }, async (app) => {
    await app.waitFor(activeIs("note.md"));
    await stubDialogs(app, dir);

    // The images below the folder of the note come along under their addresses, others are named.
    await saveAs(app, one);
    await app.waitFor(activeIs("one.mdz"), 8000);
    await waitNotice(app, "../outside.png");
    await waitImage(app, 33);
    assert.equal(noteOf(one), text);
    assert.deepEqual(names(one), ["assets/pic.png", "index.md", "manifest.json"]);
    assert.equal(readFileSync(file, "utf8"), text);

    // From one archive to another: everything comes along, and the first one stays as it was.
    const first = readFileSync(one);
    await typeAt(app, "end", "second");
    await saveAs(app, two);
    await app.waitFor(activeIs("two.mdz"), 8000);
    await clean(app);
    assert.ok(readFileSync(one).equals(first));
    assert.equal(noteOf(two), `${text}second`);
    assertRestUntouched(two, first);
    await waitImage(app, 33);

    // To a text file: the images stay behind, so it asks.
    await saveAs(app, plain);
    assert.match(await answer(app, "Cancel"), /images and other files stay/);
    await sleep(200);
    assert.equal(existsSync(plain), false);
    assert.equal((await app.state()).active, "two.mdz");
    const second = readFileSync(two);
    await typeAt(app, "end", " third");
    await saveAs(app, plain);
    await answer(app, "Save the text only");
    await app.waitFor(activeIs("plain.md"), 8000);
    await clean(app);
    assert.equal(readFileSync(plain, "utf8"), `${text}second third`);
    assert.ok(readFileSync(two).equals(second));
    // It is an ordinary file from here on: its images are those next to it.
    await app.waitFor("!document.querySelector('footer').innerText.includes('MDZip')");
    await app.waitFor("[...document.querySelectorAll('.markdown img')].some((i) => i.naturalWidth === 33 && i.src.includes('asset.localhost'))", 8000);
    await typeAt(app, "end", "!");
    await save(app);
    await clean(app);
    assert.equal(readFileSync(plain, "utf8"), `${text}second third!`);
    assert.ok(readFileSync(two).equals(second), "the archive is not written any more");
  });
});

/** The unsaved texts in the profile. */
function backups(dir) {
  const at = join(dir, "data", "backup");
  return existsSync(at) ? readdirSync(at).map((n) => readFileSync(join(at, n), "utf8")) : [];
}

test("unsaved text of an archive survives a kill, also when the archive is gone or cannot be read any more", async () => {
  const dir = folder("hot-exit");
  const file = writeFixture(dir, "trip.mdz", zipOf());
  const before = readFileSync(file);
  const run = tempProfile("kladde-mdz-run");
  try {
    await session({ port: 9537, paths: [file], dir: run, keep: true }, async (app) => {
      await app.waitFor(activeIs("trip.mdz"));
      await typeAt(app, "end", "unsaved words");
      await until(() => backups(run).some((t) => t.includes("unsaved words")), "the backup");
    });
    assert.ok(readFileSync(file).equals(before));
    await session({ port: 9537, dir: run, keep: true }, async (app) => {
      await app.waitFor(activeIs("trip.mdz"));
      assert.deepEqual((await app.state()).dirty, ["trip.mdz"]);
      await waitImage(app, 31);
      assert.match((await app.state()).text, /unsaved words/);
    });

    // The archive cannot be read any more: the text is there, and nothing goes over the file.
    writeFileSync(file, "not a zip at all");
    await session({ port: 9537, dir: run, keep: true }, async (app) => {
      await app.waitFor(activeIs("trip.mdz"));
      await waitNotice(app, "Your unsaved text is still in the tab");
      assert.match((await app.state()).text, /unsaved words/);
      await save(app);
      await answer(app, "Save anyway");
      await waitNotice(app, "Could not save trip.mdz");
      assert.equal(readFileSync(file, "utf8"), "not a zip at all");
    });

    // It is gone: a save says what is lost with it, and writes an archive again, never a text file.
    rmSync(file);
    await session({ port: 9537, dir: run, keep: true }, async (app) => {
      await app.waitFor(activeIs("trip.mdz"));
      assert.deepEqual((await app.state()).dirty, ["trip.mdz"]);
      await save(app);
      assert.match(await answer(app, "Cancel"), /images were in the file/);
      await sleep(200);
      assert.equal(existsSync(file), false);
      await save(app);
      await answer(app, "Save the text only");
      await clean(app);
      assert.equal(noteOf(file), `${NOTE}unsaved words`);
      assert.deepEqual(names(file), ["index.md", "manifest.json"]);
    });
  } finally {
    await removeProfile(run);
  }
});

test("a change by another program: an unchanged tab follows with its images, a changed one asks", async () => {
  const dir = folder("external");
  const file = writeFixture(dir, "trip.mdz", zipOf());
  await session({ port: 9538, paths: [file] }, async (app) => {
    await app.waitFor(activeIs("trip.mdz"));
    await waitImage(app, 31);
    writeFileSync(file, makeZip([["index.md", "# Theirs\n\n![view](images/view.png)\n\nend\n"], ["images/view.png", png(62)]]));
    await app.waitFor("document.querySelector('.cm-content').textContent.includes('Theirs')", 8000);
    await app.eval("document.querySelector('.cm-content').blur(), true");
    await app.waitFor(imageOf(".markdown", 62), 10000);
    assert.deepEqual((await app.state()).dirty, []);

    await typeAt(app, "end", "mine");
    const theirs = makeZip([["index.md", "# Again\n"], ["new.txt", "kept"]]);
    writeFileSync(file, theirs);
    await app.waitFor("!!document.querySelector('.tab .badge')", 8000);
    await save(app);
    await answer(app, "Cancel");
    assert.ok(readFileSync(file).equals(theirs));
    await save(app);
    await answer(app, "Compare");
    await app.waitFor("document.querySelectorAll('.tab').length === 2");
    await app.waitFor("document.body.innerText.includes('Again')");
    await showTab(app, "trip.mdz");
    await save(app);
    await answer(app, "Save anyway");
    await clean(app);
    assert.match(noteOf(file), /^# Theirs[\s\S]*mine$/);
    assert.equal(entries(file).get("new.txt").data.toString(), "kept");
  });
});

test("an image that another program replaced is shown again in Live Preview, though the text is the same", async () => {
  const file = writeFixture(folder("external-image"), "trip.mdz", zipOf());
  await session({ port: 9538, paths: [file], settings: { markdownPreview: "off" } }, async (app) => {
    await app.waitFor(activeIs("trip.mdz"));
    await app.waitFor(imageOf(".cm-content", 31), 10000);
    writeFileSync(file, makeZip([["manifest.json", JSON.stringify(MANIFEST)], ["index.md", NOTE], ["images/view.png", png(62)]]));
    await app.waitFor(imageOf(".cm-content", 62), 10000);
    assert.deepEqual((await app.state()).dirty, []);
  });
});

test("a renamed archive stays one, whatever it is called", async () => {
  const dir = folder("rename");
  const before = zipOf();
  const file = writeFixture(dir, "trip.mdz", before);
  const text = writeFixture(dir, "plain.md", "text\n");
  await session({ port: 9539, paths: [text, file] }, async (app) => {
    await app.waitFor(activeIs("trip.mdz"));
    await waitImage(app, 31);
    const rename = async (name) => {
      await focusEditor(app);
      await app.key("F2");
      await app.waitFor("document.activeElement?.matches('.tab input.rename')");
      await app.eval("document.activeElement.select()");
      await app.type(name);
      await app.key("Enter");
      await app.waitFor(activeIs(name), 8000);
    };
    await rename("trip.txt");
    await typeAt(app, "end", "after");
    await save(app);
    await clean(app);
    const renamed = join(dir, "trip.txt");
    assert.equal(noteOf(renamed), `${NOTE}after`);
    assertRestUntouched(renamed, before);
    await app.key("Ctrl+Home");
    await pasteImage(app, png(53));
    await until(() => names(renamed).some((n) => n.startsWith("images/image-")), "the pasted image");
    assert.equal(await app.eval("!!document.querySelector('.tab .badge')"), false);

    // The other way round it is still a text file, which is said.
    await showTab(app, "plain.md");
    await rename("plain.mdz");
    await waitNotice(app, "not an MDZip archive");
    await typeAt(app, "end", "more");
    await save(app);
    await clean(app);
    assert.equal(readFileSync(join(dir, "plain.mdz"), "utf8"), "text\nmore");
  });
});

test("an archive moves to another window with its unsaved text and its images", async () => {
  const dir = folder("move");
  const before = zipOf();
  const file = writeFixture(dir, "trip.mdz", before);
  const other = writeFixture(dir, "other.txt", "other\n");
  await session({ port: 9540, paths: [other, file] }, async (app) => {
    await app.waitFor(activeIs("trip.mdz"));
    await typeAt(app, "end", "moved");
    await palette(app, "Move tab to new window");
    const second = await app.window("w-1");
    await second.waitFor(activeIs("trip.mdz"));
    assert.deepEqual((await second.state()).dirty, ["trip.mdz"]);
    await second.waitFor("!!document.querySelector('.markdown')");
    await waitImage(second, 31);
    await save(second);
    await clean(second);
    assert.equal(noteOf(file), `${NOTE}moved`);
    assertRestUntouched(file, before);
    await second.key("Ctrl+End");
    await pasteImage(second, png(53));
    await second.waitFor("document.querySelector('.cm-content').textContent.includes('images/image-')", 8000);
    await save(second);
    await clean(second);
    assert.match(noteOf(file), /moved!\[\]\(images\/image-/);
  });
});

test("an archive that is refused is never written, not even when it is opened as text", async () => {
  const dir = folder("refused");
  const bad = zipOf(NOTE, [["../evil.txt", "x"]]);
  const file = writeFixture(dir, "bad.mdz", bad);
  const nowhere = writeFixture(dir, "nowhere.mdz", zipOf(NOTE, [], { ...MANIFEST, entryPoint: "missing.md" }));
  const good = writeFixture(dir, "good.mdz", zipOf());
  await session({ port: 9541, paths: [file] }, async (app) => {
    await waitNotice(app, "Could not open");
    assert.equal((await app.state()).tabs.includes("bad.mdz"), false);
    await app.click(".notice .action");
    await app.waitFor(activeIs("bad.mdz"));
    // The bytes of a ZIP are not text: read-only, like every binary file.
    await app.waitFor("document.querySelector('footer').innerText.includes('read-only')");
    await typeAt(app, "start", "x");
    await app.key("Ctrl+S");
    await sleep(500);
    assert.deepEqual((await app.state()).dirty, []);
    assert.ok(readFileSync(file).equals(bad));
    await assert.rejects(
      app.eval(`window.__TAURI_INTERNALS__.invoke("write_file", { path: ${JSON.stringify(good)}, text: "x", encoding: "UTF-8", bom: false, eol: "LF" })`),
      "plain text never goes over an archive",
    );
    assert.ok(readFileSync(good).equals(zipOf()));
  });
  await session({ port: 9541, paths: [nowhere] }, async (app) => {
    await waitNotice(app, "missing.md");
    assert.equal((await app.state()).tabs.includes("nowhere.mdz"), false);
  });
});

test("extracting makes a new folder; unused images go only after a question", async () => {
  const dir = folder("extract");
  const before = zipOf(NOTE, [["images/unused.png", png(70)]]);
  const file = writeFixture(dir, "trip.mdz", before);
  mkdirSync(join(dir, "trip"));
  writeFileSync(join(dir, "trip", "index.md"), "somebody else's");
  await session({ port: 9542, paths: [file] }, async (app) => {
    await app.waitFor(activeIs("trip.mdz"));
    await stubDialogs(app, dir);
    await answerDialogs(app, dir);
    await palette(app, "Extract MDZip to folder");
    await waitNotice(app, "Extracted 5 files");
    assert.equal(readFileSync(join(dir, "trip", "index.md"), "utf8"), "somebody else's");
    const made = readdirSync(dir).find((n) => n.startsWith("trip ("));
    assert.equal(readFileSync(join(dir, made, "index.md"), "utf8"), NOTE);
    assert.ok(readFileSync(join(dir, made, "images", "view.png")).equals(png(31)));

    // An image that only the unsaved text mentions is in use.
    await typeAt(app, "end", "![](images/unused.png)");
    await palette(app, "Remove unused images");
    await waitNotice(app, "are in use");
    await focusEditor(app);
    await app.key("Ctrl+Z");
    await clean(app);
    await palette(app, "Remove unused images");
    const question = await answer(app, "Cancel");
    assert.match(question, /images\/unused\.png/);
    assert.doesNotMatch(question, /view\.png/);
    assert.ok(readFileSync(file).equals(before));
    await palette(app, "Remove unused images");
    await answer(app, "Remove");
    await waitNotice(app, "Removed 1 image");
    assert.deepEqual(names(file), ["images/view.png", "index.md", "manifest.json", "other/data.bin"]);
    await sleep(2500);
    assert.equal(await app.eval("!!document.querySelector('.tab .badge')"), false);
    await app.waitFor(imageOf(".markdown", 31), 10000);
  });
});

test("a save that was killed in the middle is finished at the next start", async () => {
  const dir = folder("killed");
  const run = tempProfile("kladde-mdz-run");
  const file = writeFixture(dir, "trip.mdz", zipOf());
  try {
    await session({ port: 9543, paths: [file], dir: run, keep: true }, async (app) => {
      await app.waitFor(activeIs("trip.mdz"));
      await until(() => JSON.parse(readFileSync(join(run, "data", "session.json"), "utf8")).tabs.some((t) => t.archiveEntry === "index.md"), "the session");
    });
    // Killed between the two renames of the swap: the archive has its backup name, the new one is complete.
    renameSync(file, join(dir, ".trip.mdz.kladde-old"));
    writeFileSync(join(dir, ".trip.mdz.kladde-save"), zipOf("# New\n"));
    await session({ port: 9543, dir: run, keep: true }, async (app) => {
      await app.waitFor(activeIs("trip.mdz"));
      assert.equal(noteOf(file), "# New\n", "what was being saved");
      await app.waitFor("document.querySelector('.cm-content').textContent.includes('New')");
      assert.deepEqual((await app.state()).dirty, []);
      assert.deepEqual(readdirSync(dir), ["trip.mdz"]);
    });
  } finally {
    await removeProfile(run);
  }
});

test("a hostile note runs nothing and loads nothing but its own images", async () => {
  const requests = [];
  const server = createServer((req, res) => {
    requests.push(req.url);
    res.end();
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const at = `http://127.0.0.1:${server.address().port}`;
  const call = (id) => `new Image().src='${at}/${id}'`;
  const note = `# Hostile

![own](images/view.png)

<script>${call("script")}</script>

<img src="images/missing.png" onerror="${call("onerror")}">

<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10" onload="${call("svg")}"><image href="${at}/svg-image" width="5" height="5"/></svg>

![svg](images/script.svg)

[link](javascript:void(0))

<base href="${at}/base/">

![based](images/view.png)

<meta http-equiv="refresh" content="0; url=${at}/meta">
<link rel="stylesheet" href="${at}/css">
<p style="background-image: url('${at}/style')">styled</p>
<iframe src="${at}/iframe"></iframe>
<object data="${at}/object"></object>
<embed src="${at}/embed">
<video src="${at}/video" poster="${at}/poster" autoplay></video>
<table background="${at}/background"><tr><td>x</td></tr></table>

![http](${at}/image)

end
`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><script>${call("svg-file")}</script></svg>`;
  const file = writeFixture(folder("hostile"), "hostile.mdz", zipOf(note, [["images/script.svg", svg]]));
  try {
    await session({ port: 9544, paths: [file] }, async (app) => {
      await app.waitFor(activeIs("hostile.mdz"));
      await waitImage(app, 31);
      // Every line is drawn once, also the ones below the fold.
      await focusEditor(app);
      await app.key("Ctrl+End");
      await sleep(1500);
      const found = await app.eval(`[...document.querySelectorAll('.markdown *')].filter((e) =>
        /^(script|iframe|object|embed|base|meta|link)$/i.test(e.localName) || [...e.attributes].some((a) => /^on/i.test(a.name) || /^\\s*javascript:/i.test(a.value))).map((e) => e.outerHTML)`);
      assert.deepEqual(found, []);
    });
  } finally {
    server.close();
  }
  assert.deepEqual(requests, []);
});
