// The images of an open MDZip archive (`.mdz`), for the preview and for Live Preview.
//
// They reach the page as bytes from Rust, which resolves the links by the rules of the format (src-tauri/src/mdz.rs),
// and become `blob:` URLs. Nothing is unpacked to the disk, and nothing outside the archive is ever loaded for it but
// what a Markdown file may load from the web. One object per tab; its URLs are released with it.
// No imports, so the unit tests can load it directly.

export interface Asset {
  status: "ok" | "missing" | "unreadable" | "later";
  entry: string | null;
  type: string | null;
  bytes: Uint8Array<ArrayBuffer>;
}

/** Takes the binary answer of `mdz_assets` apart: the length of a JSON list, the list, the bytes it points into. */
export function parseAssets(answer: ArrayBuffer): Asset[] {
  const length = new DataView(answer).getUint32(0, true);
  const list = JSON.parse(new TextDecoder().decode(new Uint8Array(answer, 4, length))) as (Omit<Asset, "bytes"> & {
    offset: number;
    length: number;
  })[];
  return list.map(({ status, entry, type, offset, length: size }) => ({
    status,
    entry,
    type,
    bytes: new Uint8Array(answer, 4 + length + offset, size),
  }));
}

/**
 * Whether an address in an archive may be loaded as it stands: an https address or an image written into the text.
 * Not the addresses under which Kladde itself serves files of the disk (`asset.localhost`): an archive that comes
 * from somewhere else must not show what is next to it.
 */
export function isWebImage(src: string): boolean {
  if (/^data:image\//i.test(src)) return true;
  if (!/^https:\/\//i.test(src)) return false;
  try {
    return !/(?:^|\.)localhost\.?$/i.test(new URL(src).hostname);
  } catch {
    return false;
  }
}

/** The file name a link ends in, in a form to compare names with; null when it cannot be a name in an archive. */
function linkedName(src: string): string | null {
  try {
    return comparable(decodeURIComponent(src.split(/[?#]/)[0].split("/").pop() ?? ""));
  } catch {
    return null;
  }
}

const comparable = (name: string) => name.normalize("NFC").toLowerCase();

export class ArchiveImages {
  /**
   * The file names of the images in the archive: a link to none of them (one that is being typed) asks nobody. Null:
   * not known here (a tab that came from another window), so every link is asked for.
   */
  private names: Set<string> | null = null;
  /** What a link shows; null: nothing. A link that is not here has not been asked for or is on its way. */
  private links = new Map<string, string | null>();
  private urls = new Map<string, string>();
  private asking = new Set<string>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** Goes up with `clear`: an answer from before that belongs to an archive that is gone. */
  private generation = 0;

  private readonly load: (links: string[]) => Promise<ArrayBuffer>;
  private readonly changed: () => void;

  /** `changed`: links that had no answer have one now, and what shows them has to be drawn again. */
  constructor(load: (links: string[]) => Promise<ArrayBuffer>, changed: () => void) {
    this.load = load;
    this.changed = changed;
  }

  /** What the page loads for an image address; null: it has no picture; undefined: on its way (`changed` follows). */
  url(src: string): string | null | undefined {
    src = src.trim();
    if (isWebImage(src)) return src;
    if (!src || /^[a-z][a-z0-9+.-]*:/i.test(src) || src.startsWith("//")) return null;
    // A stray % is part of the name, as in the preview, whose renderer has encoded it already.
    src = src.replace(/%(?![0-9a-f]{2})/gi, "%25");
    const known = this.links.get(src);
    if (known !== undefined) return known;
    if (this.asking.has(src)) return undefined;
    const name = linkedName(src);
    if (name === null || (this.names && !this.names.has(name))) return null;
    this.asking.add(src);
    // All links of a rendering in one question, so the archive is read once.
    this.timer ??= setTimeout(() => void this.ask(), 0);
    return undefined;
  }

  /** The images there are now, after Kladde wrote the archive: links that led nowhere are looked up again. */
  update(images: readonly string[]) {
    this.names = new Set(images.map((name) => comparable(name.split("/").pop() ?? "")));
    for (const [link, url] of this.links) if (url === null) this.links.delete(link);
  }

  /** Another version of the archive (or none): every image is asked for again. `images`: see `names`. */
  clear(images: readonly string[] | null = null) {
    this.generation++;
    clearTimeout(this.timer);
    this.timer = undefined;
    for (const url of this.urls.values()) URL.revokeObjectURL(url);
    this.urls.clear();
    this.links.clear();
    this.asking.clear();
    this.names = null;
    if (images) this.update(images);
  }

  private async ask() {
    this.timer = undefined;
    const generation = this.generation;
    const all = [...this.asking].filter((link) => !this.links.has(link));
    let links = all;
    while (links.length) {
      let assets: Asset[];
      try {
        assets = parseAssets(await this.load(links));
      } catch (e) {
        console.error("Could not read images of the archive", e);
        break;
      }
      if (generation !== this.generation) return;
      const later = links.filter((_, i) => assets[i]?.status === "later");
      links.forEach((link, i) => {
        const asset = assets[i];
        if (asset?.status !== "later") this.links.set(link, asset?.status === "ok" ? this.urlOf(asset) : null);
      });
      // The first image is always answered, whatever its size; this only guards against asking forever.
      if (later.length === links.length) break;
      links = later;
    }
    if (generation !== this.generation) return;
    for (const link of all) {
      if (!this.links.has(link)) this.links.set(link, null);
      this.asking.delete(link);
    }
    this.changed();
  }

  /** One URL per image, however many links lead to it. */
  private urlOf(asset: Asset): string {
    const entry = asset.entry ?? "";
    let url = this.urls.get(entry);
    if (!url) {
      url = URL.createObjectURL(new Blob([asset.bytes], { type: asset.type ?? "" }));
      this.urls.set(entry, url);
    }
    return url;
  }
}
