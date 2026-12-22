// The images of an MDZip archive in the page (src/lib/archive-images.ts): which addresses are asked for, that one
// rendering asks once, that every blob URL is released, and which web addresses may load. Runs with Node alone.
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const { ArchiveImages, isWebImage, parseAssets } = await import(pathToFileURL(join(root, "src/lib/archive-images.ts")).href);

/** The binary answer of `mdz_assets`: the length of the list, the list, the bytes. */
function answer(assets) {
  let offset = 0;
  const list = assets.map(({ bytes = "", ...a }) => {
    const item = { entry: null, type: null, ...a, offset, length: bytes.length };
    offset += bytes.length;
    return item;
  });
  const json = Buffer.from(JSON.stringify(list));
  const size = Buffer.alloc(4);
  size.writeUInt32LE(json.length);
  const all = Buffer.concat([size, json, Buffer.from(assets.map((a) => a.bytes ?? "").join(""))]);
  return all.buffer.slice(all.byteOffset, all.byteOffset + all.length);
}

const ok = (entry, bytes = "x") => ({ status: "ok", entry, type: "image/png", bytes });

/** Images whose questions are recorded and answered by `reply(links)`, and the blob URLs that are alive. */
function images(reply) {
  const asked = [];
  let drawn = 0;
  const it = new ArchiveImages(
    async (links) => {
      asked.push(links);
      return answer(reply(links));
    },
    () => drawn++,
  );
  return { it, asked, drawn: () => drawn };
}

const live = new Set();
let made = 0;
URL.createObjectURL = () => {
  const url = `blob:test/${++made}`;
  live.add(url);
  return url;
};
URL.revokeObjectURL = (url) => assert.ok(live.delete(url), "released once");

const settle = () => new Promise((r) => setTimeout(r, 10));

test("the binary answer is taken apart", () => {
  const [a, b, c] = parseAssets(answer([ok("ä.png", "one"), { status: "missing" }, ok("b.png", "two")]));
  assert.equal(a.entry, "ä.png");
  assert.equal(Buffer.from(a.bytes).toString(), "one");
  assert.equal(b.status, "missing");
  assert.equal(b.bytes.length, 0);
  assert.equal(Buffer.from(c.bytes).toString(), "two");
});

test("all links of a rendering are one question, and one image has one URL", async () => {
  const { it, asked, drawn } = images((links) => links.map(() => ok("images/a.png")));
  it.update(["images/a.png"]);
  assert.equal(it.url("images/a.png"), undefined, "on its way");
  assert.equal(it.url("./images/a.png"), undefined);
  assert.equal(it.url("images/a.png"), undefined, "asked for already");
  await settle();
  assert.deepEqual(asked, [["images/a.png", "./images/a.png"]]);
  assert.equal(drawn(), 1);
  const url = it.url("images/a.png");
  assert.match(url, /^blob:/);
  assert.equal(it.url("./images/a.png"), url);
  assert.equal(live.size, 1);
  it.clear();
  assert.equal(live.size, 0);
});

test("a name that is not in the archive is not asked for, until a write brings it", async () => {
  const { it, asked } = images((links) => links.map((l) => ok(l)));
  it.update(["images/a.png"]);
  assert.equal(it.url("images/new.png"), null);
  assert.equal(it.url("image"), null);
  assert.equal(it.url("%E0%A4%A.png"), null, "no valid encoding");
  await settle();
  assert.deepEqual(asked, []);
  it.update(["images/a.png", "images/new.png"]);
  assert.equal(it.url("images/new.png"), undefined);
  await settle();
  assert.match(it.url("images/new.png"), /^blob:/);
  it.clear();
});

test("names compare whatever their case and Unicode form; the rules of the format are Rust's", async () => {
  const { it, asked } = images((links) => links.map((l) => ok(l)));
  it.update(["images/Übung 1.PNG"]);
  assert.equal(it.url("images/U%CC%88bung%201.png?raw=1#x"), undefined);
  await settle();
  assert.equal(asked.length, 1);
  it.clear();
});

test("without a list of names every link is asked for (a tab from another window)", async () => {
  const { it, asked } = images((links) => links.map(() => ({ status: "missing" })));
  assert.equal(it.url("images/any.png"), undefined);
  await settle();
  assert.deepEqual(asked, [["images/any.png"]]);
  assert.equal(it.url("images/any.png"), null);
});

test("what did not fit into an answer is asked for again; a failure ends the question", async () => {
  let round = 0;
  const { it, asked } = images((links) => links.map((l, i) => (i === 0 || round++ > 5 ? ok(l) : { status: "later" })));
  it.url("a.png");
  it.url("b.png");
  it.url("c.png");
  await settle();
  assert.deepEqual(asked.map((l) => l.length), [3, 2, 1]);
  for (const l of ["a.png", "b.png", "c.png"]) assert.match(it.url(l), /^blob:/);
  it.clear();

  const error = console.error;
  console.error = () => {};
  try {
    const failing = new ArchiveImages(
      () => Promise.reject(new Error("gone")),
      () => {},
    );
    failing.url("a.png");
    await settle();
    assert.equal(failing.url("a.png"), null);
  } finally {
    console.error = error;
  }
});

test("an answer from before `clear` belongs to an archive that is gone", async () => {
  let release;
  const asked = [];
  const it = new ArchiveImages(
    (links) => {
      asked.push(links);
      return new Promise((r) => (release = () => r(answer(links.map((l) => ok(l))))));
    },
    () => assert.fail("nothing to draw"),
  );
  it.url("a.png");
  await settle();
  it.clear();
  release();
  await settle();
  assert.equal(live.size, 0, "no URL was made");
  assert.equal(it.url("a.png"), undefined, "asked for again");
  it.clear();
});

test("only https and images in the text itself load from outside, never Kladde's own addresses for files", () => {
  for (const src of ["https://example.com/a.png", "data:image/png;base64,AA=="]) assert.equal(isWebImage(src), true, src);
  for (const src of [
    "http://example.com/a.png",
    "https://asset.localhost/C%3A%5Ca.png",
    "https://ASSET.localhost./a.png",
    "http://asset.localhost/a.png",
    "asset://localhost/a.png",
    "data:text/html,x",
    "file:///C:/a.png",
    "https://",
  ]) {
    assert.equal(isWebImage(src), false, src);
  }
  const { it, asked } = images(() => []);
  for (const src of ["", "  ", "//server/share/a.png", "file:///C:/a.png", "C:/a.png", "http://asset.localhost/a.png"]) {
    assert.equal(it.url(src), null, src);
  }
  assert.deepEqual(asked, []);
});
