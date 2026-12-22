// Markdown to sanitized HTML for the preview pane.
//
// - GitHub-flavoured: tables, strikethrough, task lists, autolinks, heading anchors (the slug rule is in links.ts,
//   which the editor uses to jump to the same headings).
// - Local images resolve relative to the Markdown file and load through Tauri's asset protocol; those of a note in an
//   MDZip archive come out of the archive (archive-images.ts), and nothing else of the disk is loaded for it.
// - Code blocks are highlighted with the same grammars as the editor.
// - Mermaid fences become placeholders that the preview draws (mermaid.ts); math is rendered by KaTeX (math.ts).
// - Block elements carry data-line attributes so the preview can follow the editor's scrolling.

import { LanguageDescription } from "@codemirror/language";
import { classHighlighter, highlightCode } from "@lezer/highlight";
import { convertFileSrc } from "@tauri-apps/api/core";
import DOMPurify from "dompurify";
import MarkdownIt, { type StateCore } from "markdown-it";
import { type ArchiveImages, isWebImage } from "./archive-images";
import { allLanguages } from "./languages";
import { createSlugger, localImagePath } from "./links";
import { mathPlugin, renderMathFence } from "./math";
import { singleTildePlugin } from "./strikethrough";

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

let onLanguageLoaded: (() => void) | null = null;

/** Called when a code block language finished loading, so the preview can re-render. */
export function setLanguageLoadedHandler(handler: () => void) {
  onLanguageLoaded = handler;
}

function highlight(code: string, lang: string): string {
  if (!lang) return "";
  const desc = LanguageDescription.matchLanguageName(allLanguages, lang.split(/\s/)[0], true);
  if (!desc) return "";
  if (!desc.support) {
    void desc.load().then(() => onLanguageLoaded?.());
    return "";
  }
  let html = "";
  const tree = desc.support.language.parser.parse(code);
  highlightCode(
    code,
    tree,
    classHighlighter,
    (text, classes) => {
      html += classes ? `<span class="${classes}">${escapeHtml(text)}</span>` : escapeHtml(text);
    },
    () => (html += "\n"),
  );
  return html;
}

/** Adds data-line to block tokens, ids to headings and checkboxes to task list items. */
function annotate(state: StateCore) {
  const tokens = state.tokens;
  const slug = createSlugger();
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token.map && token.nesting !== -1) token.attrSet("data-line", String(token.map[0]));

    if (token.type === "heading_open") {
      token.attrSet("id", slug(tokens[i + 1]?.content ?? ""));
    }

    // "- [ ] task" and "- [x] done"
    if (token.type === "inline" && tokens[i - 1]?.type === "paragraph_open" && tokens[i - 2]?.type === "list_item_open") {
      const match = /^\[([ xX])\]\s/.exec(token.content);
      const first = token.children?.[0];
      if (match && first?.type === "text") {
        first.content = first.content.slice(match[0].length);
        const box = new state.Token("html_inline", "", 0);
        // Not an <input>: the sanitizer drops every form control (see FORBID_TAGS), and a disabled checkbox
        // needs none. The span is drawn by the preview's CSS.
        box.content = `<span class="task-box" role="checkbox" aria-disabled="true" aria-checked="${match[1] === " " ? "false" : "true"}"></span> `;
        token.children!.unshift(box);
        tokens[i - 2].attrJoin("class", "task-list-item");
      }
    }
  }
}

const md = new MarkdownIt({ html: true, linkify: true, typographer: false, highlight });
md.use(mathPlugin, () => onLanguageLoaded?.());
// `~one~` strikes through like `~~two~~` (GFM), as in the editor.
md.use(singleTildePlugin);
md.core.ruler.push("kladde_annotate", annotate);

// Fenced code: keep the data-line attribute, which the default renderer drops.
md.renderer.rules.fence = (tokens, idx) => {
  const token = tokens[idx];
  const lang = token.info.trim().split(/\s+/)[0] ?? "";
  const line = token.attrGet("data-line");
  if (lang === "mermaid") {
    // The source stays readable in the placeholder until the diagram is drawn (or if drawing fails).
    return `<div class="mermaid-block" data-mermaid data-line="${line ?? ""}"><pre><code>${escapeHtml(token.content)}</code></pre></div>\n`;
  }
  if (lang === "math") return renderMathFence(token.content, String(line ?? ""), () => onLanguageLoaded?.());
  const body = highlight(token.content, lang) || escapeHtml(token.content);
  const cls = lang ? ` class="language-${escapeHtml(lang)}"` : "";
  return `<pre data-line="${line ?? ""}"><code${cls}>${body}</code></pre>\n`;
};

let currentBaseDir: string | null = null;
let currentArchive: ArchiveImages | null = null;

/** Every attribute but `<img src>` that makes the page load something on its own. */
const LOADING_ATTRS = ["src", "srcset", "poster", "background", "data", "xlink:href"];

/**
 * A note in an archive may come from anywhere, and its links may not leave the archive: its images are the archive's
 * or the web's (https, as for every Markdown file). All other ways to load something are cut off, because the page
 * may show files of the disk (the asset protocol) and the note could name one.
 */
function confineToArchive(node: Element, archive: ArchiveImages) {
  const src = node.tagName === "IMG" ? node.getAttribute("src") : null;
  for (const attr of LOADING_ATTRS) node.removeAttribute(attr);
  // In an SVG, `href` loads (image, use, …); in HTML it is a link that waits for a click.
  if (node.namespaceURI === "http://www.w3.org/2000/svg" && !node.getAttribute("href")?.startsWith("#")) node.removeAttribute("href");
  // A backslash can spell `url` in a way that the pattern does not see.
  if (/url|image|src|\\/i.test(node.getAttribute("style") ?? "")) node.removeAttribute("style");
  if (src === null) return;
  const url = archive.url(src);
  if (url) node.setAttribute("src", url);
  node.setAttribute("loading", "lazy");
}

DOMPurify.addHook("afterSanitizeAttributes", (node) => {
  if (currentArchive) {
    confineToArchive(node, currentArchive);
    return;
  }
  if (node.tagName === "IMG") {
    const src = node.getAttribute("src");
    const path = src ? localImagePath(src, currentBaseDir) : null;
    if (path) node.setAttribute("src", convertFileSrc(path));
    node.setAttribute("loading", "lazy");
  }
});

/**
 * What the sanitizer removes on top of DOMPurify's defaults. The preview is a document, not an application:
 * a <form> (or a button with formaction) navigates the whole window to its action when it is clicked, and the
 * CSP's form-action 'none' and the navigation guard in Rust are only the second and third line. The rest is
 * already outside DOMPurify's lists and is named so that a change of defaults cannot let it in.
 */
export const ACTIVE_TAGS = [
  "form", "input", "button", "select", "option", "optgroup", "datalist", "textarea", "fieldset",
  "meta", "link", "base", "iframe", "frame", "frameset", "object", "embed", "portal",
  // An image map's <area href> navigates the window like a link, past the click handler of the preview
  // (`closest("a")`): with href="" or "/" it even reloads Kladde.
  "map", "area",
];
/** `<style>` is forbidden in Markdown, but a Mermaid diagram carries its own inside the SVG. */
export const FORBID_TAGS = ["style", ...ACTIVE_TAGS];
export const FORBID_ATTR = ["formaction", "formmethod", "formtarget", "formenctype", "form", "usemap"];

/** The addresses under which the page can show a file of the disk. */
const DISK_ADDRESS = /asset(?:\.localhost|:\/\/)/i;

/**
 * Removes the elements of `ACTIVE_TAGS` and the attributes of `FORBID_ATTR` from markup that was not sanitized by
 * us (Mermaid's SVG, which only passes Mermaid's own DOMPurify call with its default settings). Returns the
 * parsed nodes, ready to be inserted; nothing was in the document yet while it was parsed.
 */
export function stripActive(markup: string): DocumentFragment {
  const template = document.createElement("template");
  template.innerHTML = markup;
  const { content } = template;
  for (const el of content.querySelectorAll(ACTIVE_TAGS.join(","))) el.remove();
  // A diagram can hold images; none may be a file of the disk (Kladde's own address for those).
  for (const el of content.querySelectorAll("*")) {
    for (const { name, value } of [...el.attributes]) {
      if (/^(?:xlink:)?href$|^src|^style$/i.test(name) && DISK_ADDRESS.test(value)) el.removeAttribute(name);
    }
    if (el.localName === "style" && DISK_ADDRESS.test(el.textContent ?? "")) el.textContent = "";
  }
  for (const el of content.querySelectorAll(FORBID_ATTR.map((a) => `[${a}]`).join(","))) {
    for (const a of FORBID_ATTR) el.removeAttribute(a);
  }
  return content;
}

/** Renders Markdown to sanitized HTML. `baseDir` resolves relative image paths, `archive` those of a note in an archive. */
export function renderMarkdown(source: string, baseDir: string | null, archive: ArchiveImages | null = null): string {
  const html = md.render(source);
  currentBaseDir = baseDir;
  currentArchive = archive;
  try {
    return DOMPurify.sanitize(html, { FORBID_TAGS, FORBID_ATTR, ADD_ATTR: ["target"] });
  } finally {
    // The hook also runs for other users of DOMPurify.
    currentBaseDir = null;
    currentArchive = null;
  }
}

export function renderSvg(source: string): string {
  return `<div class="svg-preview"><img alt="SVG preview" src="data:image/svg+xml;charset=utf-8,${encodeURIComponent(source)}"></div>`;
}
