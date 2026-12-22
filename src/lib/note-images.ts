// The images a Markdown note refers to, for packing them into an MDZip archive: where each address stands in the text,
// and the text with other addresses. Read from the syntax tree, so an example in a code block is left alone.
// Type imports only, so the unit tests can load it directly.

import type { Tree } from "@lezer/common";

export interface ImageReference {
  /** The range of the address in the text, with the `<…>` or quotes around it. */
  from: number;
  to: number;
  /** The address, escapes and character references undone. */
  src: string;
  /** It is shown as a picture (`![](…)`, `<img>`), not only linked to or defined. */
  shown: boolean;
}

function plain(text: string): string {
  return text
    .replace(/&#(?:(\d{1,7})|x([0-9a-f]{1,6}));/gi, (all, dec, hex) => {
      const code = dec ? parseInt(dec, 10) : parseInt(hex, 16);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all;
    })
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&");
}

const IMG_SRC = /<img\b(?:[^>"']|"[^"]*"|'[^']*')*?\ssrc\s*=\s*("[^"]*"|'[^']*'|[^\s"'>]+)/gi;

/** The addresses of images, links and link definitions, and of `<img>` tags, in the order of the text. */
export function imageReferences(text: string, tree: Tree): ImageReference[] {
  const found: ImageReference[] = [];
  tree.iterate({
    enter(ref) {
      if (ref.name === "HTMLBlock" || ref.name === "HTMLTag") {
        for (const m of text.slice(ref.from, ref.to).matchAll(IMG_SRC)) {
          const from = ref.from + m.index + m[0].length - m[1].length;
          found.push({ from, to: from + m[1].length, src: plain(m[1].replace(/^(["'])(.*)\1$/s, "$2")), shown: true });
        }
        return false;
      }
      if (ref.name !== "Image" && ref.name !== "Link" && ref.name !== "LinkReference") return;
      const url = ref.node.getChild("URL");
      if (!url) return;
      const src = text.slice(url.from, url.to).replace(/^<(.*)>$/s, "$1").replace(/\\([!-/:-@[-`{-~])/g, "$1");
      found.push({ from: url.from, to: url.to, src: plain(src), shown: ref.name === "Image" });
    },
  });
  return found.sort((a, b) => a.from - b.from);
}

/** A name in an archive as a link address that works unquoted in Markdown and in HTML. */
export function archiveHref(name: string): string {
  const encode = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return name.normalize("NFC").split("/").map(encode).join("/");
}

/** The text with some addresses replaced. */
export function replaceReferences(text: string, changes: { from: number; to: number; href: string }[]): string {
  let out = "";
  let at = 0;
  for (const { from, to, href } of [...changes].sort((a, b) => a.from - b.from)) {
    out += text.slice(at, from) + (/^["']/.test(text.slice(from, to)) ? `"${href}"` : href);
    at = to;
  }
  return out + text.slice(at);
}

/** A name in `folder` for a file: its own, with a number when another file has it (whatever the case). */
export function uniqueName(folder: string, file: string, taken: Set<string>): string {
  const dot = file.lastIndexOf(".");
  const [stem, ext] = dot > 0 ? [file.slice(0, dot), file.slice(dot)] : [file, ""];
  for (let n = 1; ; n++) {
    const name = `${folder}/${stem}${n === 1 ? "" : `-${n}`}${ext}`;
    const key = name.normalize("NFC").toLowerCase();
    if (taken.has(key)) continue;
    taken.add(key);
    return name;
  }
}
