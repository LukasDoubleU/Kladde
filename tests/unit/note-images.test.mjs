// The image addresses of a Markdown note (src/lib/note-images.ts), as "Convert to MDZip" reads and rewrites them.
// Runs with Node alone.
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { markdownLanguage } from "@codemirror/lang-markdown";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const { archiveHref, imageReferences, replaceReferences, uniqueName } = await import(pathToFileURL(join(root, "src/lib/note-images.ts")).href);

const refs = (text) => imageReferences(text, markdownLanguage.parser.parse(text));
const sources = (text) => refs(text).map((r) => r.src);

test("images, links to images, definitions and <img> tags are found", () => {
  assert.deepEqual(sources('![a](a.png) and [b](b.png "title")'), ["a.png", "b.png"]);
  assert.deepEqual(sources("![a][ref]\n\n[ref]: <my pic.png>\n"), ["my pic.png"]);
  assert.deepEqual(sources('<img alt="x > y" src="a b.png" width=10>\n'), ["a b.png"]);
  assert.deepEqual(sources("text <img src='c.png'> text <img src=d.png>"), ["c.png", "d.png"]);
  assert.deepEqual(sources("[![in](small.png)](large.png)"), ["small.png", "large.png"]);
});

test("escapes and character references are undone", () => {
  assert.deepEqual(sources("![a](a\\_\\(1\\).png)"), ["a_(1).png"]);
  assert.deepEqual(sources("![a](a&amp;b.png)"), ["a&b.png"]);
  assert.deepEqual(sources("![a](a%20b.png)"), ["a%20b.png"], "percent-encoding is part of the address");
});

test("examples in code are left alone, and data-src is not src", () => {
  assert.deepEqual(sources("`![a](a.png)`\n\n```md\n![b](b.png)\n```\n\n    ![c](c.png)\n"), []);
  assert.deepEqual(sources('<img data-src="a.png">\n'), []);
});

test("only the addresses change", () => {
  const text = 'A ![a](<my pic.png> "t")\n\n<img src=\'b.png\' alt="b">\n\n[r]: c.png\n\n`![a](my pic.png)`\n';
  const changed = replaceReferences(
    text,
    refs(text)
      .map((r) => ({ from: r.from, to: r.to, href: archiveHref(`images/${r.src}`) }))
      .reverse(),
  );
  assert.equal(changed, 'A ![a](images/my%20pic.png "t")\n\n<img src="images/b.png" alt="b">\n\n[r]: images/c.png\n\n`![a](my pic.png)`\n');
  assert.deepEqual(sources(changed), ["images/my%20pic.png", "images/b.png", "images/c.png"]);
});

test("an address in an archive needs no quotes in Markdown or HTML", () => {
  assert.equal(archiveHref("images/a (1)'s #2 50%.png"), "images/a%20%281%29%27s%20%232%2050%25.png");
  assert.equal(archiveHref("images/U\u0308.png"), "images/%C3%9C.png", "in the Unicode form of the entry");
});

test("files with the same name both get one", () => {
  const taken = new Set(["index.md"]);
  assert.equal(uniqueName("images", "a.png", taken), "images/a.png");
  assert.equal(uniqueName("images", "A.PNG", taken), "images/A-2.PNG", "two names must also differ on Windows");
  assert.equal(uniqueName("images", "a-2.png", taken), "images/a-2-2.png");
  assert.equal(uniqueName("images", "none", taken), "images/none");
});
