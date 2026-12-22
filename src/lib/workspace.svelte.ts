// The open tabs and everything that happens to them: open, save, close, reload,
// encodings, external changes, the Markdown preview and the session (hot exit).
//
// One CodeMirror view is shared by all text tabs. Inactive tabs keep their
// EditorState (including undo history) in `runtime`, outside Svelte's reactivity.

import { EditorSelection, EditorState, type StateEffect, Text } from "@codemirror/state";
import { EditorView, highlightActiveLine, type ViewUpdate } from "@codemirror/view";
import { invoke } from "@tauri-apps/api/core";
import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  api,
  type DropHint,
  type DropTarget,
  type Eol,
  type FileContent,
  type MdzDocument,
  type MdzFailure,
  type MdzOpened,
  type MdzWritten,
  type MoveTarget,
  type OpenPath,
  type Seen,
} from "./api";
import { ArchiveImages } from "./archive-images";
import {
  activeLine,
  createEditorState,
  gutterExtension,
  grammar,
  gutters,
  indentation,
  indentationExtension,
  language,
  liveView,
  readOnly,
  serializeEditorState,
  spellCheckExtension,
  spelling,
  wrap,
} from "./editor";
import { minifyJson } from "./format";
import type { GrammarHost } from "./grammar";
import { frontMatterLanguage, isPublicServer, LANGUAGES, normalizeLanguage } from "./grammar-text";
import { formatterFor, formattableLanguages, formatWith, mapCursor, type Formatter } from "./formatters";
import { localLanguageTool as localLt } from "./languagetool-local.svelte";
import { isDocumentPath } from "./documents";
import { allLanguages, detectLanguage, extensionOf, findLanguage, IMAGE_EXTENSIONS, isMarkdown, saveAsName } from "./languages";
import { linkAtPos, linkExtension } from "./editor-links";
import { imagesArrived, livePreview } from "./live-preview";
import { tildeStrikethrough } from "./strikethrough";
import { classifyHref, dirname, headingAnchors, localImagePath, resolvePath } from "./links";
import { looksLikeMarkdown, SNIFF_CHARS } from "./markdown-detect";
import { renderMarkdown, renderSvg, setLanguageLoadedHandler } from "./markdown";
import { archiveHref, imageReferences, replaceReferences, uniqueName } from "./note-images";
import { settings, updateSettingsFile } from "./settings.svelte";
import { isMainWindow, MAIN_WINDOW, windowLabel } from "./windows";

/**
 * What a tab shows. The kind is part of the session file (`session.json` stores it per tab, a public format):
 * `document` is a read-only view of a file by path, shown by `DocumentView.svelte` (Word documents now, PDF later).
 * Names are never renamed, and a new kind needs a restore path in `restoreTab`.
 */
export type TabKind = "text" | "large" | "image" | "document" | "compare" | "settings";
export type PreviewMode = "off" | "split" | "only";

export interface Tab {
  id: string;
  kind: TabKind;
  path: string | null;
  title: string;
  dirty: boolean;
  encoding: string;
  bom: boolean;
  eol: Eol;
  language: string | null;
  /**
   * The user picked this tab's language, Plain Text included (`chooseLanguage`). The Markdown detection of the first
   * paste into an empty untitled tab leaves such a tab alone. Saved with the session.
   */
  languageChosen: boolean;
  /**
   * A Markdown tab shown as plain source instead of Live Preview (the default for Markdown is Live Preview, so only
   * the exception is stored). Saved with the session; reset when the language stops being Markdown.
   */
  markdownSource: boolean;
  mtime: number;
  size: number;
  /** NUL bytes in the file: probably not text. */
  binary: boolean;
  /** Bytes that are not valid in the encoding were replaced when decoding. */
  lossy: boolean;
  /**
   * The user chose "Edit anyway" for a binary or lossy file (or the tab came back from a backup with edits).
   * Such a tab is read-only until then, see `isReadOnly`.
   */
  unlocked: boolean;
  preview: PreviewMode;
  largeId: number | null;
  /** The file changed or vanished on disk while the tab has unsaved changes. */
  external: "modified" | "deleted" | null;
  /**
   * Bumped when a large tab's document changes without the view doing it (restored edits), and when a document
   * tab has to be rendered again (the file changed on disk, F5).
   */
  revision: number;
  /**
   * A large tab's hot-exit journal: being applied, made for a file that has changed since, or kept for a file
   * that is missing (the tab has no `largeId` then; `retryMissing` opens the file when it is back).
   */
  journal: "restoring" | "conflict" | "missing" | null;
  /**
   * A text tab whose `path` is an MDZip archive: the name of the document in it that the tab shows (null: an ordinary
   * file). The one thing that decides how the tab is read and written: such a tab never goes through `readFile` and
   * `writeFile`, whatever the name of its file. Saved with the session (a public name).
   */
  archiveEntry: string | null;
}

interface Runtime {
  state: EditorState | null;
  /** The document as last loaded or saved, to tell whether the tab is dirty. */
  saved: Text;
  /** Encoding or line ending changed: needs saving although the text is unchanged. */
  metaDirty: boolean;
  /**
   * The file is gone from the disk: the tab counts as dirty (so hot exit keeps its text) but is not changed.
   * It clears when the file comes back unchanged; a save while it is gone writes the file again.
   */
  gone?: boolean;
  scrollTop: number;
  version: number;
  /** The version last written as a backup; -1 if never. */
  backedUp: number;
  /** The user agreed that saving may change the bytes of a binary or lossy file (asked once per tab). */
  bytesConfirmed?: boolean;
  /** The dialog asking for that, while it is open. */
  confirming?: Promise<boolean>;
  /** The question whether to overwrite a change on disk, while it is open (`confirmOverwrite`). */
  confirmingOverwrite?: Promise<boolean>;
  /** The last file state seen on disk, and the one the user chose to ignore ("Keep my version"). */
  diskSeen?: string;
  diskIgnored?: string;
  /** The error of the last automatic reload that failed, shown once (`reload`). */
  reloadError?: string;
  /** Goes up with every save: a change check that began before one compares with what the save has replaced. */
  saves?: number;
}

/** A button on a notice (`showNotice`), e.g. to take back what the app just did on its own. */
export interface NoticeAction {
  label: string;
  run: () => void;
}

export interface Notice {
  kind: "info" | "error";
  text: string;
  action?: NoticeAction;
}

/** One side of a compare tab: a snapshot, not a live view of the tab or file. */
export interface CompareSide {
  label: string;
  text: string;
}

export interface CompareHandleLike {
  next(): void;
  previous(): void;
}

export interface PickItem {
  id: string;
  label: string;
  detail?: string;
}

interface PickerRequest {
  placeholder: string;
  items: PickItem[];
  /** Accept typed text that matches no item (e.g. a line number). */
  freeText?: boolean;
  resolve: (value: PickItem | string | null) => void;
}

interface DialogRequest {
  message: string;
  detail?: string;
  buttons: { id: string; label: string; primary?: boolean }[];
  resolve: (id: string) => void;
}

interface SessionTab {
  id: string;
  kind: TabKind;
  path: string | null;
  title: string;
  encoding: string;
  bom: boolean;
  eol: Eol;
  language: string | null;
  languageChosen?: boolean;
  markdownSource?: boolean;
  /** What the file on disk was when the tab was saved: kept for a file that is gone when the session is restored. */
  binary?: boolean;
  lossy?: boolean;
  /** The document of an MDZip archive that the tab shows (`Tab.archiveEntry`). */
  archiveEntry?: string;
  preview: PreviewMode;
  /** A LanguageTool language chosen for this tab; absent means the setting (or the front matter). */
  grammarLanguage?: string;
  hasBackup: boolean;
  cursor: number;
  scrollTop: number;
}

/** Where a large file view is scrolled and its caret, for a tab that moves into another window. */
export interface LargeViewState {
  topLine: number;
  /** The line count known so far: the view starts with it, so the position is not cut back to the first line. */
  total: number;
  anchor: { line: number; col: number };
  head: { line: number; col: number };
}

/**
 * A tab on its way into another window (`moveTabs`): everything about it that is neither on disk nor in Rust.
 * Each window is a page of its own, so this travels as JSON. The tab keeps its id, and with it its backup and
 * a large tab's journal and open file (`largeId`), which belong to the process, not to a window.
 */
interface MovedTab {
  tab: Tab;
  grammarLanguage?: string;
  /** A text tab: document, selection and undo history (`serializeEditorState`). */
  editor?: unknown;
  /** A text tab: the text as last loaded or saved, when the document differs from it. */
  saved?: string;
  scrollTop: number;
  metaDirty: boolean;
  gone?: boolean;
  bytesConfirmed?: boolean;
  diskSeen?: string;
  diskIgnored?: string;
  largeView?: LargeViewState;
}

interface Transfer {
  version: 1;
  /** The label of the window the tabs come from. */
  from: string;
  /** Show the first of the tabs (a tab the user moved), or leave the shown tab alone (a closed window's tabs). */
  activate: boolean;
  tabs: MovedTab[];
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Test hook: where a dragged tab counts as dropped (`api.dropTarget`; Rust honors it in an isolated profile only). */
function dropHint(): DropHint | null {
  return (window as unknown as { __kladdeDropHint?: DropHint }).__kladdeDropHint ?? null;
}

interface Session {
  version: 1;
  activeId: string | null;
  wordWrap: boolean;
  spellCheck?: boolean;
  grammarCheck?: boolean;
  zoom: number;
  tabs: SessionTab[];
}

function ago(ms: number): string {
  const seconds = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (seconds < 90) return "a minute ago";
  const minutes = Math.round(seconds / 60);
  if (minutes < 90) return `${minutes} minutes ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 36) return `${hours} hour${hours === 1 ? "" : "s"} ago`;
  const days = Math.round(hours / 24);
  return `${days} days ago`;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} bytes`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export const ENCODINGS: PickItem[] = [
  { id: "UTF-8", label: "UTF-8" },
  { id: "UTF-8 BOM", label: "UTF-8 with BOM" },
  { id: "UTF-16LE", label: "UTF-16 LE", detail: "with BOM" },
  { id: "UTF-16BE", label: "UTF-16 BE", detail: "with BOM" },
  { id: "windows-1252", label: "Western (Windows 1252)", detail: "ANSI" },
  { id: "ISO-8859-15", label: "Western (ISO 8859-15)" },
  { id: "windows-1250", label: "Central European (Windows 1250)" },
  { id: "ISO-8859-2", label: "Central European (ISO 8859-2)" },
  { id: "windows-1251", label: "Cyrillic (Windows 1251)" },
  { id: "KOI8-R", label: "Cyrillic (KOI8-R)" },
  { id: "IBM866", label: "Cyrillic (DOS 866)" },
  { id: "windows-1253", label: "Greek (Windows 1253)" },
  { id: "windows-1254", label: "Turkish (Windows 1254)" },
  { id: "windows-1255", label: "Hebrew (Windows 1255)" },
  { id: "windows-1256", label: "Arabic (Windows 1256)" },
  { id: "windows-1257", label: "Baltic (Windows 1257)" },
  { id: "windows-1258", label: "Vietnamese (Windows 1258)" },
  { id: "windows-874", label: "Thai (Windows 874)" },
  { id: "Shift_JIS", label: "Japanese (Shift JIS)" },
  { id: "EUC-JP", label: "Japanese (EUC-JP)" },
  { id: "GBK", label: "Chinese Simplified (GBK)" },
  { id: "gb18030", label: "Chinese Simplified (GB18030)" },
  { id: "Big5", label: "Chinese Traditional (Big5)" },
  { id: "EUC-KR", label: "Korean (EUC-KR)" },
  { id: "macintosh", label: "Western (Mac Roman)" },
];

const sameState = (a: Seen, b: Seen) => a.mtime === b.mtime && a.size === b.size;
const stateKey = (s: Seen) => `${s.mtime}:${s.size}`;

/** What an archive command failed with (`MdzFailure`), or any other error in that form. */
function archiveFailure(e: unknown): MdzFailure {
  if (e && typeof e === "object" && "kind" in e && "message" in e) return e as MdzFailure;
  return { kind: "io", message: e instanceof Error ? e.message : String(e) };
}

/** The document of an archive like the content of a text file. */
function archiveContent(opened: MdzOpened): FileContent {
  const { text, bom, eol, mixedEol, mtime, size } = opened;
  return { text, bom, eol, mixedEol, mtime, size, encoding: "UTF-8", binary: false, lossy: false };
}

/** A few names for a message, one per line. */
function nameList(names: readonly string[], shown = 12): string {
  const lines = names.slice(0, shown).map((n) => `• ${n}`);
  if (names.length > shown) lines.push(`and ${names.length - shown} more`);
  return lines.join("\n");
}

/** The largest image that goes into an archive (`MAX_IMAGE_BYTES` in mdz.rs). */
const MAX_ARCHIVE_IMAGE = 64 * 1024 * 1024;

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

export function basename(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

function samePath(a: string, b: string): boolean {
  const norm = (p: string) => p.replace(/\//g, "\\").toLowerCase();
  return norm(a) === norm(b);
}

function newId(): string {
  return crypto.randomUUID();
}

/** The smallest change that turns `a` into `b`, so a reload keeps cursor and scroll position. */
function minimalChange(a: string, b: string) {
  let start = 0;
  const max = Math.min(a.length, b.length);
  while (start < max && a.charCodeAt(start) === b.charCodeAt(start)) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a.charCodeAt(endA - 1) === b.charCodeAt(endB - 1)) {
    endA--;
    endB--;
  }
  return { from: start, to: endA, insert: b.slice(start, endB) };
}

/** GitHub-flavoured Markdown with highlighted fenced code blocks. */
async function markdownSupport() {
  const { markdown, markdownLanguage } = await import("@codemirror/lang-markdown");
  // `~one~` strikes through like `~~two~~` (GFM), in the highlighting and in Live Preview.
  return markdown({ base: markdownLanguage, codeLanguages: allLanguages, extensions: [tildeStrikethrough] });
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",", 2)[1] ?? "");
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

/** localStorage key: the user agreed to send text to the public LanguageTool server. */
const PUBLIC_SERVER_CONSENT = "kladde.languageToolPublicServer";
const PUBLIC_SERVER = "https://api.languagetool.org";

/** How the notices about unsaved text that is not on disk begin: they go away once it is (`saveSucceeded`). */
const BACKUP_FAILED = "Could not back up the unsaved changes";
const SESSION_FAILED = "Could not save the list of open tabs";

class Workspace {
  tabs: Tab[] = $state([]);
  activeId: string | null = $state(null);
  cursor = $state({ line: 1, col: 1, selected: 0, selections: 1, lines: 1, empty: true });
  largeStatus = $state({ lines: 0, done: false, size: 0 });
  previewHtml = $state("");
  ui = $state({ wordWrap: false, spellCheck: false, grammarCheck: false, zoom: 0 });
  /** Grammar checking of the shown tab, for the status bar. "off": not running for this tab. */
  grammar = $state({ state: "off" as "off" | "checking" | "idle" | "limited" | "error", count: 0, message: "" });
  notice: Notice | null = $state(null);
  picker: PickerRequest | null = $state(null);
  dialog: DialogRequest | null = $state(null);
  /** The tab whose title is being edited in the tab bar (`startRename`), if any. */
  renamingId: string | null = $state(null);

  view: EditorView | null = null;
  /** The controls of the compare views (shared by all compare tabs, not persisted). */
  compareOptions = $state({ ignoreWhitespace: false, ignoreCase: false, unified: false });
  /** Number of changes per compare tab id. */
  compareChanges: Record<string, number> = $state({});
  /** Number of pages per document tab id, once the viewer knows it (for the status bar). */
  documentPages: Record<string, number> = $state({});
  /** Set by the large file view of the active tab. */
  largeApi: {
    gotoLine(line: number): void;
    focusSearch(): void;
    focus(): void;
    run(command: string): void;
    viewState(): LargeViewState;
  } | null = null;
  /** Tabs that are being handed to another window (`moveTabs`): still here until that window has them, but not to be touched. */
  movingIds: string[] = $state([]);
  onConfigSaved: (path: string) => void = () => {};

  private runtime = new Map<string, Runtime>();
  /** The LanguageTool language per tab id, where it differs from the setting. */
  private grammarLanguages = new Map<string, string>();
  private grammarModule: typeof import("./grammar") | null = null;
  private grammarKey = "";
  private grammarConsent: Promise<boolean> | null = null;
  /** The images of the archives that are open, per tab id. */
  private archiveImages = new Map<string, ArchiveImages>();
  private compareData = new Map<string, { left: CompareSide; right: CompareSide }>();
  private compareHandles = new Map<string, CompareHandleLike>();
  /** Gives the keyboard focus to the viewer of a document tab (registered by `DocumentView`). */
  private documentFocus = new Map<string, () => void>();
  private closedPaths: string[] = [];
  /** Recently activated tabs, for back/forward navigation like in a browser. */
  private history: string[] = [];
  private historyIndex = -1;
  private navigating = false;
  private previewTimer = 0;
  private sessionTimer = 0;
  /** Another try after a save that could not write everything, and how many of these tries failed in a row. */
  private retryTimer = 0;
  private failedRetries = 0;
  private noticeTimer = 0;
  private sessionChain: Promise<void> = Promise.resolve();
  /** The tabs `session.json` on disk lists with `hasBackup`: what a crash right now would restore backups for. */
  private backupListed = new Set<string>();
  /** Every tab `session.json` on disk lists: a crash right now restores these, and asks for a large tab's journal. */
  private sessionListed = new Set<string>();
  private restored = false;
  /** The hand-overs of tabs under way, to and from this window. */
  private moves = new Set<Promise<unknown>>();
  /** This window is being closed or Kladde quits: no hand-over starts any more. */
  private closing = false;
  /** This window gave its tabs away and is about to go: nothing of it is written any more. */
  private closed = false;
  /** Where the large file view of a tab that came from another window starts (`takeLargeView`). */
  private largeSeeds = new Map<string, LargeViewState>();
  /** The open files as last told to Rust (`reportPaths`). */
  private reportedPaths = "";

  constructor() {
    setLanguageLoadedHandler(() => this.renderPreview());
  }

  get active(): Tab | undefined {
    return this.tabs.find((t) => t.id === this.activeId);
  }

  // ---------------------------------------------------------------- editor

  attachView(parent: HTMLElement) {
    this.view = new EditorView({ parent, state: this.newState("") });
    this.view.scrollDOM.addEventListener("scroll", () => this.onEditorScroll(), { passive: true });
  }

  private editorExtras() {
    return [
      EditorView.updateListener.of((update) => this.onUpdate(update)),
      EditorView.domEventHandlers({ paste: (event) => this.onPaste(event) }),
      linkExtension({
        isMarkdown: () => isMarkdown(this.active?.language ?? null),
        open: (href) => this.openLinkOfEditor(href),
      }),
    ];
  }

  /** `json` (`serializeEditorState`, a tab from another window) replaces `doc` and brings selection and undo history. */
  private newState(doc: string, readOnlyDoc = false, json?: unknown): EditorState {
    return createEditorState(
      doc,
      {
        wordWrap: this.ui.wordWrap,
        tabSize: settings.tabSize,
        insertSpaces: settings.insertSpaces,
        lineNumbers: settings.lineNumbers,
        highlightActiveLine: settings.highlightActiveLine,
        readOnly: readOnlyDoc,
        spellCheck: this.ui.spellCheck,
      },
      this.editorExtras(),
      json,
    );
  }

  private stateOf(tab: Tab): EditorState | null {
    if (tab.id === this.activeId && this.view && tab.kind === "text") return this.view.state;
    return this.runtime.get(tab.id)?.state ?? null;
  }

  textOf(tab: Tab): string {
    return this.stateOf(tab)?.doc.toString() ?? "";
  }

  // ---------------------------------------------------------------- files that are not text

  /**
   * Binary or lossily decoded files open read-only. The editor shows decoded text, and saving encodes it
   * again, which cannot give back the original bytes (line breaks are normalized, invalid sequences were
   * replaced), so editing and saving them could silently corrupt a .docx or a .pdf. "Edit anyway" lifts it.
   */
  isReadOnly(tab: Tab): boolean {
    return (tab.kind === "text" || tab.kind === "large") && (tab.binary || tab.lossy) && !tab.unlocked;
  }

  /** Brings the CodeMirror state of a text tab in line with `isReadOnly`. */
  private applyReadOnly(tab: Tab) {
    if (tab.kind !== "text") return;
    this.reconfigure(tab, readOnly.reconfigure(EditorState.readOnly.of(this.isReadOnly(tab))));
    // Grammar checking skips read-only tabs (see grammarEligible).
    if (tab.id === this.activeId) void this.applyGrammar();
  }

  /** The "Edit anyway" button: makes a read-only binary or lossy tab editable. */
  editAnyway(tab: Tab) {
    if (!this.isReadOnly(tab)) return;
    tab.unlocked = true;
    this.applyReadOnly(tab);
    if (tab.kind === "text" && tab.id === this.activeId) requestAnimationFrame(() => !this.picker && !this.dialog && !this.renamingId && this.view?.focus());
  }

  /**
   * The first write of a binary or lossy tab asks whether that is really wanted, once per tab: the bytes of
   * such a file may change when the text is saved. Cancel leaves the tab as it is (dirty).
   */
  private confirmNonTextWrite(tab: Tab): Promise<boolean> {
    const rt = this.runtime.get(tab.id);
    if (!(tab.binary || tab.lossy) || !rt || rt.bytesConfirmed) return Promise.resolve(true);
    // A second save while the dialog is open waits for the same answer (a second dialog would replace the first).
    rt.confirming ??= (async () => {
      if (tab.id !== this.activeId) this.activate(tab.id);
      const choice = await this.ask(
        `Saving ${tab.title} may change bytes that are not text.`,
        [
          { id: "save", label: "Save anyway" },
          { id: "cancel", label: "Cancel", primary: true },
        ],
        "Kladde shows this file as text. When it is saved, bytes that are not text, such as line breaks inside " +
          "binary data, can change, and the file may stop working. Keep a copy of the original if it matters.",
      );
      rt.confirming = undefined;
      if (choice === "save") rt.bytesConfirmed = true;
      return choice === "save";
    })();
    return rt.confirming;
  }

  private onUpdate(update: ViewUpdate) {
    const tab = this.active;
    if (!tab || tab.kind !== "text") return;
    if (update.docChanged) {
      const rt = this.runtime.get(tab.id)!;
      rt.version++;
      const dirty = rt.metaDirty || !!rt.gone || !this.isSaved(rt, update.state.doc);
      if (tab.dirty !== dirty) tab.dirty = dirty;
      this.schedulePreview();
      this.scheduleSession();
    }
    if (update.docChanged || update.selectionSet) this.updateCursor(update.state);
    // CodeMirror marks pasted text as `input.paste` (a drop of text would be `input.drop`, but Tauri keeps HTML5
    // drag and drop out of the page, so only pasting reaches the editor).
    if (update.docChanged && update.startState.doc.length === 0 && update.transactions.some((tr) => tr.isUserEvent("input.paste"))) {
      this.maybeSwitchToMarkdown(tab, update.state);
    }
  }

  /**
   * The first paste into an empty untitled tab that looks like Markdown switches the tab to Markdown (highlighting and
   * the preview as the `markdownPreview` setting says) and says so, with a way back. Nothing else is ever switched: not
   * a file on disk, a tab that has a language or text, or one whose language the user picked. Later pastes find text in
   * the tab. Undo is untouched: the language is an effect, not a change, so Ctrl+Z removes the pasted text in one step.
   */
  private maybeSwitchToMarkdown(tab: Tab, state: EditorState) {
    const eligible = (t: Tab) => t.kind === "text" && t.path === null && t.language === null && !t.languageChosen;
    if (!eligible(tab) || !looksLikeMarkdown(state.sliceDoc(0, SNIFF_CHARS + 1))) return;
    const id = tab.id;
    // Not inside the update: changing the language reconfigures the view.
    queueMicrotask(() => {
      const current = this.tabs.find((t) => t.id === id);
      if (!current || !eligible(current)) return;
      this.setLanguage(current, "Markdown");
      this.showNotice("info", "Pasted text looks like Markdown: switched to Markdown.", {
        label: "Keep Plain Text",
        run: () => this.keepPlainText(id),
      });
    });
  }

  /** The "Keep Plain Text" button of the notice: only while the tab is still the Markdown that the paste made. */
  private keepPlainText(id: string) {
    const tab = this.tabs.find((t) => t.id === id);
    if (!tab || tab.kind !== "text" || !isMarkdown(tab.language) || tab.languageChosen) return;
    this.chooseLanguage(tab, null);
    // The button took the focus; the editor gets it back unless a palette or dialog opened meanwhile.
    requestAnimationFrame(() => tab.id === this.activeId && !this.picker && !this.dialog && !this.renamingId && this.view?.focus());
  }

  private isSaved(rt: Runtime, doc: Text): boolean {
    return rt.saved.length === doc.length && rt.saved.eq(doc);
  }

  private updateCursor(state: EditorState) {
    const main = state.selection.main;
    const line = state.doc.lineAt(main.head);
    this.cursor = {
      line: line.number,
      col: main.head - line.from + 1,
      selected: state.selection.ranges.reduce((n, r) => n + r.to - r.from, 0),
      selections: state.selection.ranges.length,
      lines: state.doc.lines,
      // For the hint over an empty untitled tab: a plain flag, so the view never needs reading in a template.
      empty: state.doc.length === 0,
    };
  }

  /** Applies view-wide options (wrap, indentation, gutters) to the active editor state. */
  applyViewOptions() {
    if (!this.view) return;
    this.view.dispatch({
      effects: [
        wrap.reconfigure(this.ui.wordWrap ? EditorView.lineWrapping : []),
        indentation.reconfigure(indentationExtension(settings.tabSize, settings.insertSpaces)),
        gutters.reconfigure(gutterExtension(settings.lineNumbers)),
        activeLine.reconfigure(settings.highlightActiveLine ? highlightActiveLine() : []),
        spelling.reconfigure(spellCheckExtension(this.ui.spellCheck)),
      ],
    });
    void this.applyGrammar();
  }

  // ---------------------------------------------------------------- grammar checking

  /** Markdown and plain text, or every text file with the languageToolAllFiles setting. */
  private grammarEligible(tab: Tab | undefined): boolean {
    // A read-only tab is neither checked nor sent to the server: its text is not text, and a quick fix would edit it.
    return !!tab && tab.kind === "text" && !this.isReadOnly(tab) && (settings.languageToolAllFiles || tab.language === null || isMarkdown(tab.language));
  }

  private grammarHost: GrammarHost = {
    options: (view) => {
      const tab = this.active;
      // An empty server is the local LanguageTool, once it is installed.
      const server = settings.languageToolServer.trim();
      if (!tab || view !== this.view || (!server && !localLt.installed) || !this.ui.grammarCheck || !this.grammarEligible(tab)) return null;
      // The public server only ever gets text after the user agreed (see confirmGrammarServer).
      if (isPublicServer(server) && localStorage.getItem(PUBLIC_SERVER_CONSENT) !== "1") return null;
      const markdown = isMarkdown(tab.language);
      const language =
        this.grammarLanguages.get(tab.id) ??
        (markdown ? frontMatterLanguage(view.state.sliceDoc(0, 4000)) : null) ??
        normalizeLanguage(settings.languageToolLanguage) ??
        "auto";
      return { markdown, language, server, variants: settings.languageToolVariants.trim() };
    },
    status: (status) => {
      this.grammar = { state: status.state, count: status.count, message: status.message ?? "" };
    },
    failed: (message) => this.showNotice("error", message),
  };

  /** The one-time warning before text goes to the public LanguageTool server. */
  private confirmGrammarServer(server: string): Promise<boolean> {
    if (!isPublicServer(server) || localStorage.getItem(PUBLIC_SERVER_CONSENT) === "1") return Promise.resolve(true);
    this.grammarConsent ??= this.ask(
      "Send your text to the public LanguageTool server?",
      [
        { id: "send", label: "Send text", primary: true },
        { id: "cancel", label: "Cancel" },
      ],
      "Grammar checking sends the paragraphs around the visible part of the document to " +
        "api.languagetool.org, a server run by a third party. Do not use it for confidential text. " +
        "The local LanguageTool, which Kladde can download for you, keeps everything on your machine.",
    ).then((choice) => {
      this.grammarConsent = null;
      if (choice === "send") localStorage.setItem(PUBLIC_SERVER_CONSENT, "1");
      return choice === "send";
    });
    return this.grammarConsent;
  }

  /** Brings the editor in line with the grammar settings and the shown tab; loads LanguageTool support on first use. */
  private async applyGrammar() {
    const view = this.view;
    const tab = this.active;
    if (!view) return;
    const server = settings.languageToolServer.trim();
    if (!this.ui.grammarCheck || !this.grammarEligible(tab)) {
      if (this.grammarModule) view.dispatch({ effects: grammar.reconfigure([]) });
      this.grammar = { state: "off", count: 0, message: "" };
      return;
    }
    if (!server) {
      // The local LanguageTool: this also covers a start with grammar checking on after it was removed. Nothing is
      // downloaded without asking, so checking stays off until the toggle command offers it again.
      if (!(localLt.info ?? (await localLt.refresh()))?.installed) {
        this.ui.grammarCheck = false;
        this.scheduleSession();
        void this.applyGrammar();
        this.showNotice("info", "Grammar checking is off: the local LanguageTool is not installed. Turn it on to download it.");
        return;
      }
    } else if (localLt.server !== "stopped") {
      // A server of the user's own now: the one Kladde ran is not needed any more.
      void localLt.stop();
    }
    if (!(await this.confirmGrammarServer(server))) {
      this.ui.grammarCheck = false;
      this.scheduleSession();
      void this.applyGrammar();
      return;
    }
    const module = (this.grammarModule ??= await import("./grammar"));
    if (this.view !== view || this.active !== tab || !this.ui.grammarCheck) return;
    module.configureGrammar(this.grammarHost);
    const key = [server, settings.languageToolLanguage, settings.languageToolVariants].join("\n");
    const changed = key !== this.grammarKey;
    if (changed) {
      this.grammarKey = key;
      module.resetGrammar();
    }
    view.dispatch({ effects: grammar.reconfigure(module.grammarExtension) });
    this.grammar = { state: "idle", count: module.grammarCount(view), message: "" };
    if (changed) module.requestRefresh(view);
  }

  async toggleGrammarCheck() {
    if (this.ui.grammarCheck) {
      this.ui.grammarCheck = false;
      this.applyViewOptions();
      void localLt.stop();
      this.showNotice("info", "Grammar checking off.");
      this.scheduleSession();
      return;
    }
    if (!settings.languageToolServer.trim() && !(await localLt.refresh())?.installed && !(await this.offerLanguageTool())) {
      return;
    }
    this.ui.grammarCheck = true;
    await this.applyGrammar();
    if (!this.ui.grammarCheck) return;
    this.scheduleSession();
    this.showNotice(
      "info",
      this.grammarEligible(this.active)
        ? "Grammar checking on."
        : "Grammar checking on. It checks Markdown and plain text; set languageToolAllFiles for other files.",
    );
  }

  /**
   * Grammar checking was asked for without a server and without the local LanguageTool: offer to download it, use
   * the public API (after its confirmation) or give up. True when checking can go on.
   */
  private async offerLanguageTool(): Promise<boolean> {
    const choice = await this.ask(
      "Grammar checking needs LanguageTool.",
      [
        { id: "download", label: "Download (about 300 MB)", primary: true },
        { id: "public", label: "Use the public API" },
        { id: "cancel", label: "Cancel" },
      ],
      "Kladde can download LanguageTool and a Java runtime once (about 300 MB, 570 MB on disk) and run them on " +
        "your computer: after the download nothing leaves your machine. The public API at api.languagetool.org is " +
        "run by a third party and receives your text. For a server of your own, set languageToolServer on the " +
        "settings page (Ctrl+Alt+S).",
    );
    if (choice === "download") return this.downloadLocalLanguageTool();
    if (choice !== "public" || !(await this.confirmGrammarServer(PUBLIC_SERVER))) return false;
    const error = await updateSettingsFile({ languageToolServer: PUBLIC_SERVER });
    if (error) this.showNotice("error", error);
    return !error;
  }

  /** Downloads and installs the local LanguageTool (progress in the status bar); true when it is installed. */
  async downloadLocalLanguageTool(): Promise<boolean> {
    if (localLt.busy) {
      this.showNotice("info", "LanguageTool is already being downloaded.");
      return false;
    }
    if ((await localLt.refresh())?.installed) {
      this.showNotice("info", "The local LanguageTool is already installed.");
      return true;
    }
    const result = await localLt.install();
    if (result.ok) this.showNotice("info", "LanguageTool is installed.");
    else if (result.cancelled) this.showNotice("info", "The download was cancelled. Nothing was installed.");
    else this.showNotice("error", `Could not download LanguageTool: ${result.message}`);
    return result.ok;
  }

  /** Deletes the local LanguageTool after asking; grammar checking that depended on it goes off. */
  async removeLocalLanguageTool() {
    const info = await localLt.refresh();
    if (!info?.installed) {
      this.showNotice("info", "The local LanguageTool is not installed.");
      return;
    }
    const mb = Math.round(info.size / 1_000_000);
    const choice = await this.ask(
      "Remove the local LanguageTool?",
      [
        { id: "remove", label: "Remove", primary: true },
        { id: "cancel", label: "Cancel" },
      ],
      `This deletes LanguageTool and its Java runtime (${mb} MB) from Kladde's data folder. You can download them again.`,
    );
    if (choice !== "remove") return;
    const error = await localLt.remove();
    if (error) {
      this.showNotice("error", `Could not remove LanguageTool: ${error}`);
      return;
    }
    if (this.ui.grammarCheck && !settings.languageToolServer.trim()) {
      this.ui.grammarCheck = false;
      this.applyViewOptions();
      this.scheduleSession();
    }
    this.showNotice("info", "The local LanguageTool was removed.");
  }

  /** Picks the LanguageTool language of the shown tab (otherwise: the setting, or the front matter of Markdown). */
  async setGrammarLanguage() {
    const tab = this.active;
    if (!tab || tab.kind !== "text") return;
    const current = this.grammarLanguages.get(tab.id) ?? "";
    const items = [
      { id: "", label: `Default (${settings.languageToolLanguage})`, detail: current === "" ? "current" : "" },
      ...LANGUAGES.map((l) => ({ id: l.id, label: l.label, detail: l.id === current ? "current" : l.id })),
    ];
    const picked = await this.pick({ placeholder: "Grammar checking language (or type a code such as de-DE)", items, freeText: true });
    if (picked === null || this.active !== tab) return;
    const id = typeof picked === "string" ? normalizeLanguage(picked) : picked.id;
    if (id === null) {
      this.showNotice("error", `"${picked}" is not a language code. Use a code such as en-US or de-DE.`);
      return;
    }
    if (id === "") this.grammarLanguages.delete(tab.id);
    else this.grammarLanguages.set(tab.id, id);
    this.scheduleSession();
    if (this.ui.grammarCheck && this.view) this.grammarModule?.requestRefresh(this.view);
    else this.showNotice("info", "Grammar checking is off; the language applies once you turn it on.");
  }

  private reconfigure(tab: Tab, effects: StateEffect<unknown> | StateEffect<unknown>[]) {
    if (tab.id === this.activeId && this.view) {
      this.view.dispatch({ effects });
    } else {
      const rt = this.runtime.get(tab.id);
      if (rt?.state) rt.state = rt.state.update({ effects }).state;
    }
  }

  /** The CodeMirror extension of a language; for the editor and the compare views. */
  private languageSupport(desc: NonNullable<ReturnType<typeof findLanguage>>) {
    return isMarkdown(desc.name) ? markdownSupport() : desc.load();
  }

  async languageExtension(name: string | null) {
    const desc = findLanguage(name);
    if (!desc) return [];
    try {
      return await this.languageSupport(desc);
    } catch {
      return [];
    }
  }

  private async loadLanguage(tab: Tab) {
    const desc = findLanguage(tab.language);
    if (!desc) {
      this.reconfigure(tab, [language.reconfigure([]), liveView.reconfigure([])]);
      return;
    }
    try {
      const support = await this.languageSupport(desc);
      if (this.tabs.some((t) => t.id === tab.id) && tab.language === desc.name) {
        // Together with the language: Live Preview reads the Markdown syntax tree.
        this.reconfigure(tab, [language.reconfigure(support), liveView.reconfigure(this.liveViewExtension(tab))]);
      }
    } catch (e) {
      this.showNotice("error", `Could not load highlighting for ${desc.name}: ${e}`);
    }
  }

  /** The user picks a language (status bar, command palette), Plain Text included: no detection overrides it later. */
  chooseLanguage(tab: Tab, name: string | null) {
    tab.languageChosen = true;
    this.setLanguage(tab, name);
  }

  /** Live Preview is on in a Markdown text tab unless the user switched that tab to Source. */
  livePreviewAvailable(tab: Tab | undefined): boolean {
    return !!tab && tab.kind === "text" && isMarkdown(tab.language);
  }

  private liveViewExtension(tab: Tab) {
    return this.livePreviewAvailable(tab) && !tab.markdownSource ? livePreview(this.imagesOf(tab) ?? (tab.path ? dirname(tab.path) : null)) : [];
  }

  /** Brings Live Preview of a tab in line with its language, mode and folder. */
  private applyLivePreview(tab: Tab) {
    if (tab.kind !== "text") return;
    this.reconfigure(tab, liveView.reconfigure(this.liveViewExtension(tab)));
    // The archive of a tab is the same object before and after another version of the file was read, so the view sees
    // no difference: without this it goes on showing the old images when the text is the same.
    if (tab.archiveEntry !== null && tab.id === this.activeId) this.view?.dispatch({ effects: imagesArrived() });
  }

  /** Switches the shown Markdown tab between Live Preview and Source. Only the view changes, never the text. */
  toggleLivePreview() {
    const tab = this.active;
    if (tab && this.plainText(tab)) {
      this.shortcutToMarkdown(tab);
      return;
    }
    if (!tab || !this.livePreviewAvailable(tab)) {
      this.showNotice("info", "Live Preview is available for Markdown files.");
      return;
    }
    tab.markdownSource = !tab.markdownSource;
    this.applyLivePreview(tab);
    requestAnimationFrame(() => !this.picker && !this.dialog && !this.renamingId && this.view?.focus());
    this.scheduleSession();
  }

  /** A text tab in Plain Text, where the shortcut of a Markdown view means "this is Markdown" (`shortcutToMarkdown`). */
  private plainText(tab: Tab): boolean {
    return tab.kind === "text" && tab.language === null;
  }

  /**
   * Ctrl+E or Ctrl+Shift+V in a Plain Text tab: Markdown typed by hand is never detected (only a paste is, see
   * `maybeSwitchToMarkdown`), and the shortcut of the view the user wants is the clearest sign. The tab switches to
   * Markdown as if it was picked in the status bar, with Live Preview on, the preview as the `markdownPreview` setting
   * says (`withPreview`: at least side by side), and a notice with the way back.
   */
  private shortcutToMarkdown(tab: Tab, withPreview = false) {
    this.chooseLanguage(tab, "Markdown");
    if (withPreview && tab.preview === "off") {
      tab.preview = "split";
      this.renderPreview();
    }
    const id = tab.id;
    this.showNotice("info", "Switched to Markdown.", { label: "Back to Plain Text", run: () => this.backToPlainText(id) });
    requestAnimationFrame(() => !this.picker && !this.dialog && !this.renamingId && this.view?.focus());
  }

  /** The "Back to Plain Text" button of `shortcutToMarkdown`'s notice: only while the tab is still Markdown. */
  private backToPlainText(id: string) {
    const tab = this.tabs.find((t) => t.id === id);
    if (!tab || tab.kind !== "text" || !isMarkdown(tab.language)) return;
    this.chooseLanguage(tab, null);
    requestAnimationFrame(() => tab.id === this.activeId && !this.picker && !this.dialog && !this.renamingId && this.view?.focus());
  }

  setLanguage(tab: Tab, name: string | null) {
    tab.language = name;
    if (!isMarkdown(name)) tab.markdownSource = false;
    if (isMarkdown(name) && tab.preview === "off") tab.preview = settings.markdownPreview;
    if (!this.previewAvailable(tab)) tab.preview = "off";
    void this.loadLanguage(tab);
    void this.applyGrammar();
    this.renderPreview();
    this.scheduleSession();
  }

  // ---------------------------------------------------------------- tabs

  activate(id: string) {
    // A tab on its way into another window is not shown (and so not edited) any more.
    if (this.isMoving(id)) return;
    const prev = this.active;
    if (prev && prev.id !== id && prev.kind === "text" && this.view) {
      const rt = this.runtime.get(prev.id);
      if (rt) {
        rt.state = this.view.state;
        rt.scrollTop = this.view.scrollDOM.scrollTop;
      }
    }
    this.activeId = id;
    const tab = this.active;
    if (!tab) return;
    if (!this.navigating && this.history[this.historyIndex] !== id) {
      this.history.splice(this.historyIndex + 1, Infinity, id);
      if (this.history.length > 100) this.history.shift();
      this.historyIndex = this.history.length - 1;
    }
    if (tab.kind === "text" && this.view) {
      const rt = this.runtime.get(id)!;
      if (this.view.state !== rt.state) {
        this.view.setState(rt.state!);
        this.applyViewOptions();
        const top = rt.scrollTop;
        requestAnimationFrame(() => {
          if (this.view && this.activeId === id) this.view.scrollDOM.scrollTop = top;
        });
      }
      this.updateCursor(this.view.state);
      // Not when a palette or dialog opened meanwhile: it holds the focus now.
      requestAnimationFrame(() => {
        if (this.activeId === id && tab.preview !== "only" && !this.picker && !this.dialog && !this.renamingId) this.view?.focus();
      });
    }
    this.renderPreview();
    this.scheduleSession();
  }

  private addTab(tab: Tab, rt?: Runtime) {
    if (rt) this.runtime.set(tab.id, rt);
    else this.runtime.set(tab.id, { state: null, saved: Text.empty, metaDirty: false, scrollTop: 0, version: 0, backedUp: -1 });
    // Like Notepad++: an untouched empty "new" tab gets replaced by the opened file.
    const current = this.active;
    const replace =
      current && current.kind === "text" && !current.path && !current.dirty && this.textOf(current) === "";
    this.tabs.push(tab);
    this.activate(tab.id);
    if (replace) this.removeTab(current.id);
  }

  private untitledTitle(): string {
    const used = new Set(this.tabs.filter((t) => !t.path).map((t) => t.title));
    let n = 1;
    while (used.has(`new ${n}`)) n++;
    return `new ${n}`;
  }

  private textTab(fields: Partial<Tab> & { id?: string }): Tab {
    return {
      kind: "text",
      path: null,
      title: "",
      dirty: false,
      encoding: "UTF-8",
      bom: false,
      eol: "CRLF",
      language: null,
      languageChosen: false,
      markdownSource: false,
      mtime: 0,
      size: 0,
      binary: false,
      lossy: false,
      unlocked: false,
      preview: "off",
      largeId: null,
      external: null,
      revision: 0,
      journal: null,
      archiveEntry: null,
      ...fields,
      // After the spread: callers may pass `id: undefined`.
      id: fields.id ?? newId(),
    };
  }

  newUntitled() {
    const tab = this.textTab({ title: this.untitledTitle() });
    const state = this.newState("");
    this.runtime.set(tab.id, { state, saved: state.doc, metaDirty: false, scrollTop: 0, version: 0, backedUp: -1 });
    this.tabs.push(tab);
    this.activate(tab.id);
  }

  private createText(path: string, content: FileContent, id?: string): Tab {
    const firstLine = content.text.slice(0, 300).split("\n")[0];
    const lang = detectLanguage(path, firstLine)?.name ?? null;
    return this.textTab({
      id,
      path,
      title: basename(path),
      encoding: content.encoding,
      bom: content.bom,
      eol: content.eol,
      language: lang,
      mtime: content.mtime,
      size: content.size,
      binary: content.binary,
      lossy: content.lossy,
      preview: isMarkdown(lang) ? settings.markdownPreview : "off",
    });
  }

  /**
   * Opens a file in a tab, or activates the tab that already has it. Which kind of tab depends on the file
   * (an image tab for images, the document viewer for Word documents, a text tab with the main document for MDZip
   * archives, the large file viewer above `largeFileThresholdMB`, otherwise a text tab).
   *
   * `asText` forces the text route for a file whose type would normally send it somewhere else (images,
   * documents), so a viewer can offer "Open as text". It opens a text tab even when a viewer tab already shows
   * the path; only a text or large tab of that path counts as "already open". Size still decides between the
   * editor and the large file viewer, and binary files still open read-only.
   */
  async openPath(path: string, options: { asText?: boolean } = {}) {
    const asText = options.asText === true;
    const existing = this.tabs.find(
      (t) => t.path && samePath(t.path, path) && (!asText || (t.kind === "text" && t.archiveEntry === null) || t.kind === "large"),
    );
    if (existing) {
      this.activate(existing.id);
      return;
    }
    // A file is open in one window only: the window that has it shows it and comes to the front.
    if (await this.openElsewhere(path, asText, true)) return;
    try {
      const stat = await api.statFile(path);
      if (!stat.exists) throw new Error("The file does not exist.");
      if (!stat.isFile) throw new Error("This is a folder, not a file.");
      const ext = extensionOf(path);
      if (!asText && isDocumentPath(path)) {
        // Before the large file check: the viewer has its own size limit and message.
        this.addTab(this.textTab({ kind: "document", path, title: basename(path), mtime: stat.mtime, size: stat.size }));
      } else if (!asText && IMAGE_EXTENSIONS.has(ext)) {
        this.addTab(this.textTab({ kind: "image", path, title: basename(path), mtime: stat.mtime, size: stat.size }));
      } else if (!asText && extensionOf(path) === "mdz") {
        // Before the large file check: only the size of the document in it matters, which Rust looks at.
        await this.openArchive(path);
      } else if (stat.size > settings.largeFileThresholdMB * 1024 * 1024) {
        await this.openLarge(path);
      } else {
        const content = await api.readFile(path);
        const tab = this.createText(path, content);
        const state = this.newState(content.text, this.isReadOnly(tab));
        this.addTab(tab, { state, saved: state.doc, metaDirty: false, scrollTop: 0, version: 0, backedUp: -1 });
        void this.loadLanguage(tab);
        if (content.lossy) this.showNotice("info", `${tab.title}: some bytes are not valid ${content.encoding}, or would not be saved the same. It opens read-only.`);
        // Nothing changes until the tab is edited and saved (saving an unchanged tab writes nothing).
        else if (content.mixedEol && !content.binary)
          this.showNotice("info", `${tab.title} has mixed line endings. Saving your edits writes ${content.eol} for every line.`);
      }
    } catch (e) {
      this.showNotice("error", `Could not open ${path}: ${e instanceof Error ? e.message : e}`);
    }
  }

  private async openLarge(path: string, id?: string) {
    const opened = await api.largeOpen(path);
    const tab = this.textTab({
      id,
      kind: "large",
      path,
      title: basename(path),
      encoding: opened.encoding,
      bom: opened.bom,
      eol: opened.eol,
      mtime: opened.mtime,
      size: opened.size,
      binary: opened.binary,
      lossy: opened.lossy,
      largeId: opened.id,
    });
    this.addTab(tab);
  }

  /** Opens the file again in the same tab, e.g. after it was truncated, replaced or rotated. Unsaved edits are dropped. */
  private async reopenLarge(tab: Tab) {
    if (!tab.path) return;
    try {
      const opened = await api.largeOpen(tab.path);
      const old = tab.largeId;
      Object.assign(tab, {
        largeId: opened.id,
        encoding: opened.encoding,
        bom: opened.bom,
        eol: opened.eol,
        mtime: opened.mtime,
        size: opened.size,
        binary: opened.binary,
        lossy: opened.lossy,
        // "Edit anyway" holds while the file stays binary or lossy; a file that became text needs no unlocking.
        unlocked: tab.unlocked && (opened.binary || opened.lossy),
        external: null,
        dirty: false,
        journal: null,
      });
      const rt = this.runtime.get(tab.id);
      if (rt) rt.diskIgnored = undefined;
      if (old !== null) void api.largeClose(old);
      this.scheduleSession();
    } catch (e) {
      this.showNotice("error", `Could not reload ${tab.title}: ${e}`);
    }
  }

  private refreshingLarge = new Set<string>();

  /**
   * A large file's size or time changed on disk. Appended data extends the viewer's index in place (the
   * view follows the end like `tail -f`); a shorter or rewritten file is reopened.
   */
  private async refreshLarge(tab: Tab, stat: { size: number; mtime: number }) {
    if (tab.largeId === null || this.refreshingLarge.has(tab.id)) return;
    this.refreshingLarge.add(tab.id);
    try {
      const result = await api.largeRefresh(tab.largeId);
      // The open handle sees growth and truncation of its own file. A file that was renamed away and
      // replaced shows up as a path that no longer matches the handle: it is bigger than the handle's
      // file (the stat came first, so the handle can only be ahead when the same file grew), or equally
      // big with another time.
      const replaced = result.size < stat.size || (result.size === stat.size && result.mtime !== stat.mtime);
      // Edits made while this was running are not dropped; the next check warns about the file instead.
      if (tab.dirty || tab.journal) return;
      if (result.changed || replaced) await this.reopenLarge(tab);
      else if (this.tabs.includes(tab)) {
        tab.mtime = result.mtime;
        tab.size = result.size;
      }
    } catch {
      /* closed meanwhile */
    } finally {
      this.refreshingLarge.delete(tab.id);
    }
  }

  /** Largest file that "Open in editor" accepts: the editor holds the text several times in memory. */
  readonly largeEditLimit = 256 * 1024 * 1024;

  /** Opens a large file in a normal editor tab, in place of the viewer. */
  async openLargeInEditor(tab: Tab | undefined = this.active) {
    if (!tab || tab.kind !== "large" || !tab.path) return;
    const mb = Math.round(tab.size / (1024 * 1024));
    if (tab.size > this.largeEditLimit) {
      this.showNotice("error", `${tab.title} is too large for the editor (${mb} MB, limit ${this.largeEditLimit / 1048576} MB).`);
      return;
    }
    if (tab.dirty || tab.journal) {
      this.showNotice("info", `Save or undo your changes to ${tab.title} first; the editor loads the file from disk.`);
      return;
    }
    const choice = await this.ask(
      `Open ${tab.title} (${mb} MB) in the editor?`,
      [
        { id: "open", label: "Open in editor", primary: true },
        { id: "cancel", label: "Cancel" },
      ],
      "The editor loads the whole file and needs several times its size in memory; it can be slow and may run out of memory. The viewer is the safe way to read very large files.",
    );
    if (choice !== "open") return;
    try {
      const content = await api.readFile(tab.path);
      const index = this.tabs.indexOf(tab);
      if (index < 0) return;
      const next = this.createText(tab.path, content, tab.id);
      const state = this.newState(content.text, this.isReadOnly(next));
      this.runtime.set(next.id, { state, saved: state.doc, metaDirty: false, scrollTop: 0, version: 0, backedUp: -1 });
      this.tabs.splice(index, 1, next);
      if (tab.largeId !== null) void api.largeClose(tab.largeId);
      this.activate(next.id);
      void this.loadLanguage(next);
      if (content.lossy) this.showNotice("info", `${next.title}: some bytes are not valid ${content.encoding}, or would not be saved the same. It opens read-only.`);
    } catch (e) {
      this.showNotice("error", `Could not open ${tab.title} in the editor: ${e instanceof Error ? e.message : e}`);
    }
  }

  /** The large file view changed the document of a tab. */
  largeEdited(tab: Tab, dirty: boolean) {
    const rt = this.runtime.get(tab.id);
    if (rt) rt.version++;
    if (tab.dirty !== dirty) tab.dirty = dirty;
    this.scheduleSession();
  }

  /** Applies a large tab's hot-exit journal (forced: even though the file changed since). */
  async restoreLargeJournal(tab: Tab, force = false) {
    if (tab.largeId === null) return;
    tab.journal = "restoring";
    try {
      const result = await api.largeRestore(tab.largeId, tab.id, force);
      if (!this.tabs.includes(tab)) return;
      if (result.status === "conflict") {
        tab.journal = "conflict";
        return;
      }
      if (result.status === "missing" && tab.dirty) {
        this.showNotice("error", `The unsaved changes of ${tab.title} from the last session could not be found.`);
      }
      tab.journal = null;
      tab.dirty = result.dirty;
      // Restored edits must stay editable (and saveable); a journal that is gone leaves the tab as freshly opened.
      tab.unlocked = result.dirty && (tab.binary || tab.lossy);
      tab.revision++;
      // The journal on disk is this state already.
      const rt = this.runtime.get(tab.id);
      if (rt) rt.backedUp = rt.version;
    } catch (e) {
      // Keep the journal: the user can still discard it, nothing is lost by waiting.
      if (this.tabs.includes(tab)) tab.journal = "conflict";
      this.showNotice("error", `Could not restore the unsaved changes of ${tab.title}: ${e}`);
    }
  }

  private retryingMissing = new Set<string>();

  /**
   * Opens the file of a large tab that was restored without it (`journal === "missing"`) once it is there, in this
   * tab, and applies the journal like at a restore (a file that changed meanwhile gets the conflict banner). Nothing
   * happens while the file is missing; `manual` (the button, F5) says so, the check on focus stays quiet.
   */
  async retryMissing(tab: Tab, manual = true) {
    if (tab.journal !== "missing" || !tab.path || this.retryingMissing.has(tab.id)) return;
    this.retryingMissing.add(tab.id);
    try {
      const stat = await api.statFile(tab.path);
      if (!stat.exists || !stat.isFile) {
        if (manual) this.showNotice("info", `${tab.title} is still missing. Your unsaved changes are kept.`);
        return;
      }
      const opened = await api.largeOpen(tab.path);
      if (!this.tabs.includes(tab)) {
        void api.largeClose(opened.id);
        return;
      }
      Object.assign(tab, {
        largeId: opened.id,
        encoding: opened.encoding,
        bom: opened.bom,
        eol: opened.eol,
        mtime: opened.mtime,
        size: opened.size,
        binary: opened.binary,
        lossy: opened.lossy,
        journal: "restoring",
      });
      await this.restoreLargeJournal(tab);
    } catch (e) {
      // The check on focus runs every 2 s for the active tab: only the button and F5 report a failure.
      if (manual) this.showNotice("error", `Could not open ${tab.title}: ${e instanceof Error ? e.message : e}`);
    } finally {
      this.retryingMissing.delete(tab.id);
    }
  }

  /** Drops a large tab's journal that could not be applied; the next session save deletes it. */
  discardLargeJournal(tab: Tab) {
    tab.journal = null;
    tab.dirty = false;
    // Nothing is left to save: a binary or lossy file is read-only again, as when opened.
    tab.unlocked = false;
    this.scheduleSession();
  }

  async openPaths(paths: string[]) {
    for (const path of paths) await this.openPath(path);
  }

  /**
   * Opens the file of a document tab as text, in place of the document (when the viewer cannot show it). For an MDZip
   * archive that is the bytes of the ZIP file, read-only like every file that is not text.
   */
  async openAsText(tab: Tab | undefined = this.active) {
    if (!tab?.path || !this.canOpenAsText(tab)) return;
    if (tab.dirty) {
      this.showNotice("info", `Save or undo your changes to ${tab.title} first.`);
      return;
    }
    const { id, path } = tab;
    await this.openPath(path, { asText: true });
    if (this.tabs.some((t) => t.path === path && t.id !== id && !this.canOpenAsText(t))) this.removeTab(id);
  }

  canOpenAsText(tab: Tab | undefined = this.active): boolean {
    return tab?.kind === "document" || (tab?.kind === "text" && tab.archiveEntry !== null);
  }

  async openWithDialog() {
    const dir = this.active?.path ? dirname(this.active.path) : undefined;
    const picked = await openDialog({ multiple: true, directory: false, defaultPath: dir });
    if (!picked) return;
    await this.openPaths(Array.isArray(picked) ? picked : [picked]);
  }

  /**
   * `moved`: the tab went to another window, which now owns its open large file. `keepWindow`: a window that is not
   * the main one stays open with an empty tab instead of closing with its last tab.
   */
  private removeTab(id: string, options: { moved?: boolean; keepWindow?: boolean } = {}) {
    const index = this.tabs.findIndex((t) => t.id === id);
    if (index < 0) return;
    const [tab] = this.tabs.splice(index, 1);
    if (tab.largeId !== null && !options.moved) void api.largeClose(tab.largeId);
    this.runtime.delete(id);
    this.archiveImages.get(id)?.clear();
    this.archiveImages.delete(id);
    this.grammarLanguages.delete(id);
    this.largeSeeds.delete(id);
    this.compareData.delete(id);
    this.compareHandles.delete(id);
    delete this.compareChanges[id];
    this.documentFocus.delete(id);
    delete this.documentPages[id];
    if (this.activeId === id) {
      this.activeId = null;
      const next = this.tabs[index] ?? this.tabs[index - 1];
      if (next) this.activate(next.id);
    }
    if (this.tabs.length === 0) {
      // The main window always has a tab. Any other window closes with its last one (`moveTabs` does that itself).
      if (isMainWindow || options.keepWindow) this.newUntitled();
      else if (!options.moved) void this.closeWindow();
    }
    this.scheduleSession();
  }

  /** Closes a tab, asking to save unsaved changes. Returns false if cancelled. */
  async close(id: string): Promise<boolean> {
    const tab = this.tabs.find((t) => t.id === id);
    if (!tab) return true;
    if (this.isMoving(id)) return false;
    if (tab.kind === "large" && tab.journal) {
      this.activate(id);
      const choice = await this.ask(`Discard the unsaved changes to ${tab.title} from the last session?`, [
        { id: "discard", label: "Discard" },
        { id: "cancel", label: "Cancel", primary: true },
      ]);
      if (choice !== "discard") return false;
    } else if ((tab.kind === "text" || tab.kind === "large") && tab.dirty) {
      this.activate(id);
      const choice = await this.ask(`Save changes to ${tab.title}?`, [
        { id: "save", label: "Save", primary: true },
        { id: "discard", label: "Don't save" },
        { id: "cancel", label: "Cancel" },
      ]);
      if (choice === "cancel") return false;
      if (choice === "save" && !(await this.save(tab))) return false;
    }
    if (tab.path) this.closedPaths.push(tab.path);
    this.removeTab(id);
    return true;
  }

  async closeMany(ids: string[]) {
    for (const id of ids) if (!(await this.close(id))) return;
  }

  closeOthers(id: string) {
    return this.closeMany(this.tabs.filter((t) => t.id !== id).map((t) => t.id));
  }

  closeToTheRight(id: string) {
    const index = this.tabs.findIndex((t) => t.id === id);
    return this.closeMany(this.tabs.slice(index + 1).map((t) => t.id));
  }

  async reopenClosed() {
    const path = this.closedPaths.pop();
    if (path) await this.openPath(path);
  }

  cycle(delta: number) {
    if (this.tabs.length < 2) return;
    const index = this.tabs.findIndex((t) => t.id === this.activeId);
    const next = this.tabs[(index + delta + this.tabs.length) % this.tabs.length];
    this.activate(next.id);
  }

  /** Goes back (-1) or forward (+1) through the recently activated tabs, skipping closed ones. */
  navigate(delta: -1 | 1) {
    let i = this.historyIndex + delta;
    const usable = (id: string) => id !== this.activeId && this.tabs.some((t) => t.id === id);
    while (i >= 0 && i < this.history.length && !usable(this.history[i])) i += delta;
    if (i < 0 || i >= this.history.length) return;
    this.historyIndex = i;
    this.navigating = true;
    try {
      this.activate(this.history[i]);
    } finally {
      this.navigating = false;
    }
  }

  // ---------------------------------------------------------------- Recycle Bin

  private recycling = false;

  /** Whether the tab's file can be moved to the Recycle Bin: a tab of a file that is still there. */
  canRecycle(tab: Tab | undefined = this.active): boolean {
    return this.hasFileOnDisk(tab);
  }

  /** A tab of a file that is still there: text, large, image or document. */
  private hasFileOnDisk(tab: Tab | undefined): boolean {
    if (!tab?.path || !(tab.kind === "text" || tab.kind === "large" || tab.kind === "image" || tab.kind === "document")) return false;
    // A file that is gone (the "deleted or moved" banner, a large tab restored without its file) has nothing to move.
    return tab.external !== "deleted" && tab.journal !== "missing" && !this.runtime.get(tab.id)?.gone;
  }

  /**
   * Moves the tab's file to the Recycle Bin and closes the tab, with a notice that offers Restore. It only ever
   * recycles: when Windows cannot (a network share, a drive without a bin, a file too big for it) Rust refuses,
   * nothing is deleted and the tab stays. Unsaved changes are asked about first, with Cancel as the default.
   */
  async recycleTab(tab: Tab | undefined = this.active) {
    if (!tab || !this.canRecycle(tab) || this.recycling) return;
    const path = tab.path!;
    const title = tab.title;
    // The same file can be open twice (a document and its text): all of them go.
    const same = this.tabs.filter((t) => t.path && samePath(t.path, path));
    if (same.some((t) => this.isMoving(t.id))) return;
    if (same.some((t) => this.savingTabs.has(t.id))) {
      // The save would put the file back.
      this.showNotice("info", `${title} is being saved. Move it to the Recycle Bin when that is done.`);
      return;
    }
    const unsaved = same.find((t) => t.dirty || t.journal);
    this.recycling = true;
    try {
      if (unsaved) {
        this.activate(unsaved.id);
        const choice = await this.ask(
          `${unsaved.title} has unsaved changes. Move the file to the Recycle Bin anyway?`,
          [
            { id: "recycle", label: "Move to Recycle Bin" },
            { id: "cancel", label: "Cancel", primary: true },
          ],
          "The unsaved changes are lost.",
        );
        if (choice !== "recycle" || !this.tabs.includes(tab)) return;
      }
      let id: number;
      try {
        id = await api.recycleFile(path);
      } catch (e) {
        this.showNotice("error", `Could not move ${title} to the Recycle Bin: ${e instanceof Error ? e.message : e} Nothing was deleted.`);
        return;
      }
      // Not "Reopen closed tab": the file is not at its path any more.
      const at = this.tabs.indexOf(tab);
      const index = at < 0 ? this.tabs.length : this.tabs.filter((t, i) => i < at && !same.includes(t)).length;
      // The window stays, also when this was its last tab: the notice with Restore is in it.
      for (const t of same) this.removeTab(t.id, { keepWindow: true });
      // Not the throttle: the session must not name the file (and an edited tab's backup) when Kladde ends now.
      void this.saveSession();
      this.showNotice(
        "info",
        `Moved ${title} to the Recycle Bin.`,
        { label: "Restore", run: () => void this.restoreRecycled(id, path, title, index) },
        10_000,
      );
    } finally {
      this.recycling = false;
    }
  }

  /** Puts the file back and reopens it at its old place in the tab strip. Whatever is at the path is never replaced. */
  private async restoreRecycled(id: number, path: string, title: string, index: number) {
    try {
      await api.recycleRestore(id);
    } catch (e) {
      this.showNotice("error", `Could not restore ${title}: ${e instanceof Error ? e.message : e}`);
      return;
    }
    await this.openPath(path);
    const tab = this.tabs.find((t) => t.path && samePath(t.path, path));
    if (!tab) return;
    this.moveTab(this.tabs.indexOf(tab), Math.min(index, this.tabs.length - 1));
    this.activate(tab.id);
  }

  // ---------------------------------------------------------------- rename

  /** Tabs whose file is being renamed; a save of such a tab waits for the answer, so it never writes the old name again. */
  private renameBusy = new Map<string, Promise<void>>();
  /** Tabs that are being saved, with the number of saves under way: their file is not renamed meanwhile. */
  private savingTabs = new Map<string, number>();

  /** Whether the tab's file can be renamed: the same tabs as the Recycle Bin takes (a file that is still there). */
  canRename(tab: Tab | undefined = this.active): boolean {
    return this.hasFileOnDisk(tab);
  }

  /** Turns the title of a tab into a text field (`TabBar`): Enter renames (`commitRename`), Esc or leaving cancels. */
  startRename(tab: Tab | undefined = this.active) {
    if (!tab || !this.canRename(tab) || this.renameBusy.has(tab.id) || this.isMoving(tab.id)) return;
    if (tab.id !== this.activeId) this.activate(tab.id);
    this.renamingId = tab.id;
  }

  cancelRename(id: string) {
    if (this.renamingId !== id) return;
    this.renamingId = null;
    this.focusContent();
  }

  /** The editor (or the viewer) of the shown tab takes the keyboard, unless a palette, dialog or rename field has it. */
  focusContent() {
    requestAnimationFrame(() => {
      if (this.picker || this.dialog || this.renamingId) return;
      const tab = this.active;
      if (tab?.kind === "text" && tab.preview !== "only") this.view?.focus();
      else if (tab?.kind === "large") this.largeApi?.focus();
      else if (tab?.kind === "document") this.documentFocus.get(tab.id)?.();
    });
  }

  /**
   * Renames the file of the tab being edited to `name`, inside its own folder. Rust does the rename and refuses
   * what would replace a file or is not a name; the tab then stays exactly as it was and an error says why. The same
   * name is nothing to do. On success the tab keeps everything (text, undo history, selection, scroll, place) and
   * only what follows from the path changes: title, language by the new extension as Save As does, a large file's
   * handle, and the session, which is written at once so that a restart right after finds the unsaved text under
   * the new path. The file's time and size do not change by a rename, so the change check sees nothing.
   */
  async commitRename(id: string, name: string) {
    if (this.renamingId !== id) return;
    this.renamingId = null;
    this.focusContent();
    const tab = this.tabs.find((t) => t.id === id);
    if (!tab?.path || !this.canRename(tab)) return;
    const old = tab.path;
    // Spaces around the name are a slip of the hand, as in Explorer (a trailing one is not a name in Windows anyway).
    name = name.trim();
    if (name === basename(old)) return;
    // The same file can be open twice (a document and its text): all of them follow.
    const same = this.tabs.filter((t) => t.path && samePath(t.path, old));
    if (same.some((t) => this.savingTabs.has(t.id))) {
      this.showNotice("info", `${tab.title} is being saved. Rename it when that is done.`);
      return;
    }
    if (same.some((t) => this.isMoving(t.id))) return;
    // Rust refuses a name that is taken on disk. A tab of another window can hold a file that is gone, though.
    if (await this.openElsewhere(old.slice(0, old.length - basename(old).length) + name, true, false)) {
      this.showNotice("error", `Could not rename ${tab.title}: ${name} is open in another window. Nothing was changed.`);
      return;
    }
    let release = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    for (const t of same) this.renameBusy.set(t.id, gate);
    try {
      let path: string;
      try {
        const largeIds = same.flatMap((t) => (t.kind === "large" && t.largeId !== null ? [t.largeId] : []));
        path = await api.renameFile(old, name, largeIds);
      } catch (e) {
        this.showNotice("error", `Could not rename ${tab.title}: ${e instanceof Error ? e.message : e} Nothing was changed.`);
        return;
      }
      for (const t of same) {
        if (!this.tabs.includes(t)) continue;
        t.path = path;
        t.title = basename(path);
        if (t.kind === "text") this.followPath(t);
      }
      if (extensionOf(path) === "mdz" && extensionOf(old) !== "mdz") {
        this.showNotice("info", `${name} is still the same file, not an MDZip archive. Save As with the extension .mdz makes one.`);
      }
      this.closedPaths = this.closedPaths.map((p) => (samePath(p, old) ? path : p));
    } finally {
      for (const t of same) this.renameBusy.delete(t.id);
      release();
    }
    // Not the throttle: the session names the path, and a crash right after must not restore the old one. After the
    // gate is open: the file has its new name, so a save or the next rename need not wait for the session.
    await this.saveSession();
  }

  /** The language (and the folder that Live Preview's relative images start from) after a tab's path changed. */
  private followPath(tab: Tab) {
    // The document in an archive is Markdown whatever the archive is called.
    if (tab.archiveEntry !== null) return this.applyLivePreview(tab);
    const detected = detectLanguage(tab.path!, this.textOf(tab).slice(0, 300).split("\n")[0])?.name ?? null;
    if (detected && detected !== tab.language) this.setLanguage(tab, detected);
    // The folder that relative image addresses of Live Preview start from may have changed.
    else this.applyLivePreview(tab);
  }

  moveTab(from: number, to: number) {
    if (from === to || from < 0 || to < 0 || from >= this.tabs.length || to >= this.tabs.length) return;
    const [tab] = this.tabs.splice(from, 1);
    this.tabs.splice(to, 0, tab);
    this.scheduleSession();
  }

  // ---------------------------------------------------------------- saving

  /**
   * Saves a tab to its file (Save, Save all, the close prompt). A tab with nothing to save writes nothing and
   * succeeds: the text equals the saved text and neither encoding, BOM nor line ending changed. Writing it
   * anyway would re-encode the text, which is not the identity for files that are not really text (the
   * editor normalizes line breaks), and it would touch the file for no reason. The one exception is a file
   * that is gone from the disk: saving writes it again.
   */
  async save(tab: Tab | undefined = this.active): Promise<boolean> {
    if (tab && this.isMoving(tab.id)) return false;
    if (tab?.kind === "large") return this.saveLarge(tab);
    if (!tab || tab.kind !== "text") return false;
    if (!tab.path) return this.saveAs(tab);
    return this.writeText(tab, false);
  }

  /** The text of a tab is what was last loaded or saved, and so are its encoding, BOM and line ending. */
  private unchanged(tab: Tab): boolean {
    const rt = this.runtime.get(tab.id);
    const state = this.stateOf(tab);
    // A file that vanished (`gone`) is not unchanged: saving puts it back, even if the poll has not noticed yet.
    return !!rt && !!state && !rt.metaDirty && !rt.gone && this.isSaved(rt, state.doc);
  }

  /** Writes a text tab to `tab.path`; `force` (Save As) writes even if nothing changed. */
  private async writeText(tab: Tab, force: boolean): Promise<boolean> {
    return this.whileSaving(tab, () => this.writeTextNow(tab, force));
  }

  /**
   * Runs a save of the tab. It waits for a rename of the tab's file that is under way (the path would be the old one),
   * and while it runs the file is not renamed.
   */
  private async whileSaving<T>(tab: Tab, save: () => Promise<T>): Promise<T> {
    await this.renameBusy.get(tab.id);
    const { id } = tab;
    this.savingTabs.set(id, (this.savingTabs.get(id) ?? 0) + 1);
    const rt = this.runtime.get(id);
    if (rt) rt.saves = (rt.saves ?? 0) + 1;
    try {
      return await save();
    } finally {
      const others = (this.savingTabs.get(id) ?? 1) - 1;
      if (others) this.savingTabs.set(id, others);
      else this.savingTabs.delete(id);
    }
  }

  private async writeTextNow(tab: Tab, force: boolean): Promise<boolean> {
    if (!tab.path) return false;
    // From here on for ordinary files only: the text of a document in an archive is never written to the path itself.
    if (tab.archiveEntry !== null) return this.writeArchiveNow(tab, force);
    try {
      if (!force && this.unchanged(tab)) {
        // Edits made while the disk was asked are not lost: the tab is not unchanged any more and gets written.
        if ((await api.statFile(tab.path)).exists && this.unchanged(tab)) {
          // Saving a settings, keybindings or theme file is also how it is applied (it may have changed on disk
          // and been reloaded into the tab): nothing is written, the config is read again.
          this.onConfigSaved(tab.path);
          return true;
        }
      }
      if (!force && !(await this.confirmOverwrite(tab))) return false;
      if (!(await this.confirmNonTextWrite(tab))) return false;
      const state = this.stateOf(tab);
      if (!state) return false;
      const doc = state.doc;
      const mtime = await api.writeFile(tab.path, doc.toString(), tab.encoding, tab.bom, tab.eol);
      const rt = this.runtime.get(tab.id)!;
      rt.saved = doc;
      rt.metaDirty = false;
      rt.gone = false;
      tab.mtime = mtime;
      tab.external = null;
      tab.dirty = !this.isSaved(rt, this.stateOf(tab)!.doc);
      this.onConfigSaved(tab.path);
      this.scheduleSession();
      return true;
    } catch (e) {
      this.showNotice("error", `Could not save ${tab.title}: ${e}`);
      return false;
    }
  }

  /**
   * Asks before a save replaces a file that another program changed since the tab last read or wrote it, unless
   * the user already chose "Keep my version" for that change. The banner says so only for the active tab and only
   * after the next check, so without this Save all (tabs in the background) or a quick Ctrl+S would silently
   * replace what the other program wrote. A file that is gone is simply written again.
   */
  private confirmOverwrite(tab: Tab): Promise<boolean> {
    const rt = this.runtime.get(tab.id);
    if (!tab.path || !rt) return Promise.resolve(true);
    // A second save of the tab while the question is open waits for the same answer.
    rt.confirmingOverwrite ??= this.askOverwrite(tab, rt).finally(() => (rt.confirmingOverwrite = undefined));
    return rt.confirmingOverwrite;
  }

  private async askOverwrite(tab: Tab, rt: Runtime): Promise<boolean> {
    const stat = await api.statFile(tab.path!);
    const seen = `${stat.mtime}:${stat.size}`;
    if (!stat.exists || this.sameOnDisk(tab, stat) || seen === rt.diskIgnored) return true;
    if (tab.id !== this.activeId) this.activate(tab.id);
    const choice = await this.ask(
      `${tab.title} was changed by another program.`,
      [
        { id: "save", label: "Save anyway" },
        { id: "compare", label: "Compare" },
        { id: "cancel", label: "Cancel", primary: true },
      ],
      "Saving replaces the changes on disk with the text in the editor. Compare shows both side by side first.",
    );
    if (choice === "compare") void this.compareWithDisk(tab);
    if (choice !== "save") return false;
    rt.diskIgnored = seen;
    return true;
  }

  /**
   * Saves a large tab: Rust streams the document into a temporary file that replaces the original (or
   * becomes `path`), and the tab continues on the written file.
   */
  private async saveLarge(tab: Tab, path?: string): Promise<boolean> {
    return this.whileSaving(tab, () => this.saveLargeNow(tab, path));
  }

  private async saveLargeNow(tab: Tab, path?: string): Promise<boolean> {
    if (tab.largeId === null || !tab.path) return false;
    if (tab.journal) {
      this.showNotice("info", `First decide what happens to the unsaved changes of ${tab.title} from the last session.`);
      return false;
    }
    try {
      if (!tab.dirty && !path) {
        // Nothing to write, unless the file was deleted meanwhile: then saving puts it back.
        if ((await api.statFile(tab.path)).exists) return true;
      }
      if (tab.dirty && !(await this.confirmNonTextWrite(tab))) return false;
      if (tab.size > 256 * 1024 * 1024) this.showNotice("info", `Saving ${tab.title}…`);
      const opened = await api.largeSave(tab.largeId, path ?? null, tab.id);
      if (!this.tabs.includes(tab)) return true;
      Object.assign(tab, {
        largeId: opened.id,
        path: path ?? tab.path,
        title: basename(path ?? tab.path),
        mtime: opened.mtime,
        size: opened.size,
        dirty: false,
        external: null,
      });
      const rt = this.runtime.get(tab.id);
      if (rt) rt.diskIgnored = undefined;
      if (this.notice?.text.startsWith("Saving ")) this.notice = null;
      this.scheduleSession();
      return true;
    } catch (e) {
      this.showNotice("error", `Could not save ${tab.title}: ${e}`);
      return false;
    }
  }

  /** `asArchive`: the dialog proposes an MDZip archive for an untitled tab. What is written follows the name chosen. */
  async saveAs(tab: Tab | undefined = this.active, asArchive = false): Promise<boolean> {
    if (!tab || (tab.kind !== "text" && tab.kind !== "large") || this.isMoving(tab.id)) return false;
    // A text tab is written from its decoded text, even when unchanged: ask before the file dialog.
    if (tab.kind === "text" && !(await this.confirmNonTextWrite(tab))) return false;
    const defaultPath = tab.path ?? (asArchive ? `${tab.title.replace(/\.(?:md|markdown)$/i, "")}.mdz` : saveAsName(tab.title, tab.language));
    const path = await saveDialog({ defaultPath });
    if (!path) return false;
    // Two windows must never write the same file: a tab of this window that has the path is replaced below, one of
    // another window is not ours to close.
    if (!(tab.path && samePath(tab.path, path)) && (await this.openElsewhere(path, true, false))) {
      this.showNotice("error", `${basename(path)} is open in another window. Close it there first, or save under another name.`);
      return false;
    }
    const other = this.tabs.find((t) => t.id !== tab.id && t.path && samePath(t.path, path));
    const toArchive = extensionOf(path) === "mdz";
    if (toArchive && (tab.kind === "large" || tab.binary || tab.lossy)) {
      this.showNotice("error", `${tab.title} cannot be saved as MDZip: ${tab.kind === "large" ? "it is too large" : "it is not text"}.`);
      return false;
    }
    if (tab.archiveEntry !== null || toArchive) {
      // The archive itself under its own name is a save.
      if (tab.archiveEntry !== null && samePath(tab.path!, path)) return this.writeText(tab, true);
      return this.whileSaving(tab, () => this.saveAsArchive(tab, path, toArchive, other));
    }
    if (tab.kind === "large") {
      if (tab.path && samePath(tab.path, path)) return this.saveLarge(tab);
      const saved = await this.saveLarge(tab, path);
      if (saved && other) this.removeTab(other.id);
      return saved;
    }
    if (other) this.removeTab(other.id);
    tab.path = path;
    tab.title = basename(path);
    this.followPath(tab);
    return this.writeText(tab, true);
  }

  async saveAll() {
    for (const tab of this.tabs.filter((t) => (t.kind === "text" || t.kind === "large") && t.dirty && !t.journal && !this.isMoving(t.id))) {
      if (!tab.path) this.activate(tab.id);
      if (!(await this.save(tab))) return;
    }
  }

  // ---------------------------------------------------------------- reload, encodings, line endings

  /**
   * Reloads a file from disk; as an undoable edit, keeping the cursor where possible. `auto` is the reload of the
   * change check, which tries again every 2 s while the file cannot be read (another program holds it): its error
   * is shown once, not with every try.
   */
  async reload(tab: Tab | undefined = this.active, encoding?: string, auto = false) {
    if (!tab?.path) return;
    if (tab.kind === "large") {
      if (tab.journal === "missing") await this.retryMissing(tab);
      else await this.reopenLarge(tab);
      return;
    }
    if (tab.kind === "image" || tab.kind === "document") {
      const stat = await api.statFile(tab.path);
      tab.mtime = stat.mtime;
      tab.size = stat.size;
      tab.external = null;
      // The viewer renders again when this changes (also for F5, where the file may be the same).
      tab.revision++;
      return;
    }
    try {
      const before = this.stateOf(tab)?.doc;
      // After a write that is under way (a pasted image), so the tab does not end with what was there before it.
      const opened =
        tab.archiveEntry !== null ? await this.archiveWrite(tab, () => api.mdzOpen(tab.path!, tab.archiveEntry, this.archiveLimit)) : null;
      const content = opened ? archiveContent(opened) : await api.readFile(tab.path, encoding);
      if (!this.tabs.includes(tab)) return;
      if (auto && before && !this.stateOf(tab)!.doc.eq(before)) {
        // Typed while the file was being read: what to do is the user's decision now, not the check's.
        tab.external = "modified";
        return;
      }
      if (opened) this.archiveReloaded(tab, opened);
      const state = this.stateOf(tab)!;
      const change = minimalChange(state.doc.toString(), content.text);
      const rt = this.runtime.get(tab.id)!;
      if (tab.id === this.activeId && this.view) this.view.dispatch({ changes: change });
      else rt.state = state.update({ changes: change }).state;
      rt.saved = this.stateOf(tab)!.doc;
      rt.metaDirty = false;
      rt.gone = false;
      rt.reloadError = undefined;
      Object.assign(tab, {
        encoding: content.encoding,
        bom: content.bom,
        eol: content.eol,
        mtime: content.mtime,
        size: content.size,
        binary: content.binary,
        lossy: content.lossy,
        // "Edit anyway" holds while the file stays binary or lossy; a file that became text needs no unlocking.
        unlocked: tab.unlocked && (content.binary || content.lossy),
        dirty: false,
        external: null,
      });
      this.applyReadOnly(tab);
      this.renderPreview();
    } catch (e) {
      const rt = this.runtime.get(tab.id);
      const message = `Could not reload ${tab.title}: ${archiveFailure(e).message}`;
      if (!auto || rt?.reloadError !== message) this.showNotice("error", message);
      if (rt) rt.reloadError = message;
    }
  }

  async reopenWithEncoding(tab: Tab, encoding: string) {
    if (this.refuseEncoding(tab)) return;
    if (tab.dirty) {
      const choice = await this.ask(`Reopening ${tab.title} discards your unsaved changes.`, [
        { id: "reopen", label: "Reopen", primary: true },
        { id: "cancel", label: "Cancel" },
      ]);
      if (choice !== "reopen") return;
    }
    await this.reload(tab, encoding === "UTF-8 BOM" ? "UTF-8" : encoding);
  }

  /** Changes the encoding the file is saved with. */
  convertEncoding(tab: Tab, encoding: string) {
    if (this.refuseEncoding(tab) || this.refuseWhileReadOnly(tab)) return;
    tab.bom = encoding === "UTF-8 BOM" || encoding.startsWith("UTF-16");
    tab.encoding = encoding === "UTF-8 BOM" ? "UTF-8" : encoding;
    this.markMetaDirty(tab);
  }

  setEol(tab: Tab, eol: Eol) {
    if (tab.eol === eol || this.refuseWhileReadOnly(tab)) return;
    if (tab.archiveEntry !== null && eol === "CR") {
      this.showNotice("info", "Documents in an MDZip archive have LF or CRLF line endings.");
      return;
    }
    tab.eol = eol;
    this.markMetaDirty(tab);
  }

  /** The format fixes the encoding of a document in an archive: it says so and returns true. */
  refuseEncoding(tab: Tab): boolean {
    if (tab.archiveEntry === null) return false;
    this.showNotice("info", "Documents in an MDZip archive are always UTF-8.");
    return true;
  }

  /** Changing how a read-only tab is saved would be an edit: it says so and returns true. */
  private refuseWhileReadOnly(tab: Tab): boolean {
    if (!this.isReadOnly(tab)) return false;
    this.showNotice("info", `${tab.title} is read-only because it is not text. Choose Edit anyway first.`);
    return true;
  }

  private markMetaDirty(tab: Tab) {
    const rt = this.runtime.get(tab.id);
    if (!rt || tab.kind !== "text") return;
    rt.metaDirty = true;
    tab.dirty = true;
    this.scheduleSession();
  }

  /** The file vanished: the tab is dirty until it is saved (which writes the file again) or the file comes back. */
  private markGone(tab: Tab) {
    const rt = this.runtime.get(tab.id);
    if (!rt) return;
    rt.gone = true;
    tab.dirty = true;
    this.scheduleSession();
  }

  /** The file is back as it was (same modification time): the tab is as dirty as its text says, not more. */
  private clearGone(tab: Tab) {
    const rt = this.runtime.get(tab.id);
    const state = this.stateOf(tab);
    if (!rt?.gone || !state) return;
    rt.gone = false;
    tab.dirty = rt.metaDirty || !this.isSaved(rt, state.doc);
    this.scheduleSession();
  }

  /** A change check is running; a full check asked for meanwhile runs after it (`checkExternalChanges`). */
  private checking = false;
  private checkAllAgain = false;

  /**
   * Detects files changed or deleted by other programs. One check at a time: on a network share that does not
   * answer, a stat takes 20 s or more, and the 2 s timer would otherwise pile up calls that never return in time.
   */
  async checkExternalChanges(only?: Tab) {
    if (this.checking) {
      if (!only) this.checkAllAgain = true;
      return;
    }
    this.checking = true;
    try {
      await this.checkExternalChangesNow(only);
    } finally {
      this.checking = false;
    }
    if (this.checkAllAgain) {
      this.checkAllAgain = false;
      void this.checkExternalChanges();
    }
  }

  private async checkExternalChangesNow(only?: Tab) {
    // A tab on its way into another window is that window's to check.
    // One that is being saved compares with what the save is about to replace.
    const tabs = (only ? [only] : this.tabs).filter((t) => t.path && !this.isMoving(t.id) && !this.savingTabs.has(t.id));
    if (!tabs.length) return;
    const paths = tabs.map((t) => t.path!);
    const saves = tabs.map((t) => this.runtime.get(t.id)?.saves);
    const stats = await api.statFiles(paths);
    tabs.forEach((tab, i) => {
      const stat = stats[i];
      if (!this.tabs.includes(tab)) return;
      // A rename is not a change on disk: the path asked about is the old one while it runs, or was by the time it ended.
      if (this.renameBusy.has(tab.id) || tab.path !== paths[i]) return;
      // Nor is Kladde's own save, which may have come between the question and the answer.
      if (this.savingTabs.has(tab.id) || this.runtime.get(tab.id)?.saves !== saves[i]) return;
      if (tab.journal === "missing") {
        // A large tab kept for its journal: open it as soon as its file is back.
        if (stat.exists && stat.isFile) void this.retryMissing(tab, false);
        return;
      }
      if (tab.kind === "large" && (tab.dirty || tab.journal)) {
        // Unsaved edits refer to the file as it was: never follow or reopen it, only warn (once per
        // state of the file, so "Keep my version" sticks).
        const rt = this.runtime.get(tab.id);
        const seen = stat.exists ? `${stat.mtime}:${stat.size}` : "deleted";
        if (rt) rt.diskSeen = seen;
        const changed = !stat.exists || stat.mtime !== tab.mtime || stat.size !== tab.size;
        if (changed && seen !== rt?.diskIgnored && tab.external === null) tab.external = stat.exists ? "modified" : "deleted";
        return;
      }
      if (!stat.exists) {
        if (tab.external !== "deleted") {
          tab.external = "deleted";
          if (tab.kind === "text") this.markGone(tab);
        }
      } else if (tab.kind === "large") {
        if (stat.mtime !== tab.mtime || stat.size !== tab.size) void this.refreshLarge(tab, stat);
        else if (tab.external === "deleted") tab.external = null;
      } else if (!this.sameOnDisk(tab, stat)) {
        const rt = this.runtime.get(tab.id);
        const seen = `${stat.mtime}:${stat.size}`;
        if (rt) rt.diskSeen = seen;
        if (tab.kind === "text" && !tab.dirty) void this.reload(tab, tab.encoding, true);
        else if (tab.kind === "image" || tab.kind === "document") void this.reload(tab);
        // "Keep my version" holds for the change it was chosen for; a newer one shows the banner again.
        else if (tab.external === null && seen !== rt?.diskIgnored) tab.external = "modified";
      } else if (tab.external === "deleted") {
        tab.external = null;
        if (tab.kind === "text") this.clearGone(tab);
      }
    });
  }

  /**
   * Whether the file is the one the tab knows. The time decides; for an archive the size as well, which every read and
   * write of it keeps up to date (a text save only returns the time).
   */
  private sameOnDisk(tab: Tab, stat: Seen): boolean {
    return stat.mtime === tab.mtime && (tab.archiveEntry === null || stat.size === tab.size);
  }

  keepMine(tab: Tab) {
    tab.external = null;
    if (tab.kind === "text") this.markMetaDirty(tab);
    const rt = this.runtime.get(tab.id);
    if (rt) rt.diskIgnored = rt.diskSeen;
  }

  // ---------------------------------------------------------------- compare

  compareOf(id: string) {
    return this.compareData.get(id);
  }

  registerCompare(id: string, handle: CompareHandleLike | null) {
    if (handle) this.compareHandles.set(id, handle);
    else this.compareHandles.delete(id);
  }

  /** Jumps to the next (1) or previous (-1) change of the active compare tab. */
  compareStep(delta: 1 | -1) {
    const handle = this.activeId ? this.compareHandles.get(this.activeId) : undefined;
    if (delta > 0) handle?.next();
    else handle?.previous();
  }

  // ---------------------------------------------------------------- settings page

  /** Shows the settings page: one tab for all, next to the tab it was started from. */
  showSettings() {
    const open = this.tabs.find((t) => t.kind === "settings");
    if (open) return this.activate(open.id);
    const tab = this.textTab({ kind: "settings", title: "Settings" });
    const index = this.tabs.findIndex((t) => t.id === this.activeId);
    this.tabs.splice(index + 1, 0, tab);
    this.activate(tab.id);
  }

  /** Escape on the settings page: back to the tab it was opened from (the page stays open as a tab). */
  leaveSettings() {
    const id = this.activeId;
    this.navigate(-1);
    if (this.activeId === id) this.cycle(1);
  }

  private openCompare(left: CompareSide, right: CompareSide, language: string | null) {
    const tab = this.textTab({ kind: "compare", title: `${left.label} ↔ ${right.label}`, language });
    this.compareData.set(tab.id, { left, right });
    // Right next to the tab it was started from.
    const index = this.tabs.findIndex((t) => t.id === this.activeId);
    this.tabs.splice(index + 1, 0, tab);
    this.activate(tab.id);
  }

  /** Same file name in two folders: the folder name tells them apart. */
  private compareLabel(tab: Tab, other: Tab): string {
    if (tab.title !== other.title || !tab.path || !other.path) return tab.title;
    return `${tab.title} (${basename(dirname(tab.path))})`;
  }

  /** Compares the file on disk (left) with the text in the editor (right). */
  async compareWithDisk(tab: Tab | undefined = this.active) {
    if (!tab || tab.kind !== "text" || !tab.path) return;
    try {
      const disk = tab.archiveEntry !== null ? await api.mdzOpen(tab.path, tab.archiveEntry, this.archiveLimit) : await api.readFile(tab.path, tab.encoding);
      this.openCompare(
        { label: `${tab.title} (on disk)`, text: disk.text },
        { label: tab.title, text: this.textOf(tab) },
        tab.language,
      );
    } catch (e) {
      this.showNotice("error", `Could not read ${tab.title} from disk: ${archiveFailure(e).message}`);
    }
  }

  /** Asks what to compare the active tab with: another open tab, its file on disk or the clipboard. */
  async compareWith() {
    const tab = this.active;
    if (!tab || tab.kind !== "text") return;
    const items: PickItem[] = this.tabs
      .filter((t) => t.kind === "text" && t.id !== tab.id)
      .map((t) => ({ id: t.id, label: t.title, detail: t.path ?? "" }));
    if (tab.path) items.unshift({ id: "@disk", label: "File on disk", detail: tab.path });
    items.push({ id: "@clipboard", label: "Clipboard" });
    const picked = await this.pick({ placeholder: `Compare ${tab.title} with…`, items });
    if (!picked || typeof picked === "string") return;
    if (picked.id === "@disk") return this.compareWithDisk(tab);
    if (picked.id === "@clipboard") {
      try {
        const text = (await navigator.clipboard.readText()).replace(/\r\n?/g, "\n");
        this.openCompare({ label: tab.title, text: this.textOf(tab) }, { label: "Clipboard", text }, tab.language);
      } catch (e) {
        this.showNotice("error", `Could not read the clipboard: ${e instanceof Error ? e.message : e}`);
      }
      return;
    }
    const other = this.tabs.find((t) => t.id === picked.id);
    if (!other) return;
    this.openCompare(
      { label: this.compareLabel(tab, other), text: this.textOf(tab) },
      { label: this.compareLabel(other, tab), text: this.textOf(other) },
      tab.language ?? other.language,
    );
  }

  // ---------------------------------------------------------------- navigation & view

  async gotoLine() {
    const tab = this.active;
    if (!tab || tab.kind === "image" || tab.kind === "document" || tab.kind === "compare" || tab.kind === "settings") return;
    if (tab.kind === "large" && tab.largeId === null) return;
    const max = tab.kind === "large" ? this.largeStatus.lines : this.cursor.lines;
    const answer = await this.pick({ placeholder: `Go to line (1 – ${max})`, items: [], freeText: true });
    const line = typeof answer === "string" ? parseInt(answer, 10) : NaN;
    if (!Number.isFinite(line)) return;
    if (tab.kind === "large") {
      this.largeApi?.gotoLine(line);
      return;
    }
    const view = this.view!;
    const target = view.state.doc.line(Math.max(1, Math.min(line, view.state.doc.lines)));
    view.dispatch({
      selection: EditorSelection.cursor(target.from),
      effects: EditorView.scrollIntoView(target.from, { y: "center" }),
    });
    view.focus();
  }

  toggleWrap() {
    this.ui.wordWrap = !this.ui.wordWrap;
    this.applyViewOptions();
    this.scheduleSession();
  }

  toggleSpellCheck() {
    this.ui.spellCheck = !this.ui.spellCheck;
    this.applyViewOptions();
    this.showNotice("info", `Spell checking ${this.ui.spellCheck ? "on" : "off"}.`);
    this.scheduleSession();
  }

  /**
   * The settings page changed wordWrap, spellCheck or grammarCheck: the settings are the start-up values and the session
   * keeps the current ones, so the current state follows at once. Turning grammar checking on may offer to download LanguageTool.
   */
  followSetting(name: "wordWrap" | "spellCheck" | "grammarCheck") {
    const want = settings[name];
    if (this.ui[name] === want) return;
    if (name === "wordWrap") this.toggleWrap();
    else if (name === "spellCheck") this.toggleSpellCheck();
    else void this.toggleGrammarCheck();
  }

  /**
   * The settings page of another window changed wordWrap, spellCheck or grammarCheck: this window follows like that
   * one did, but without a word. Grammar checking is only turned on where that needs no question (a download, the
   * consent for the public server): those are asked in the window the user is in.
   */
  followFromOtherWindow(name: string, value: boolean) {
    if (name !== "wordWrap" && name !== "spellCheck" && name !== "grammarCheck") return;
    if (this.ui[name] === value) return;
    if (name === "grammarCheck" && value) {
      const server = settings.languageToolServer.trim();
      const ready = server ? !isPublicServer(server) || localStorage.getItem(PUBLIC_SERVER_CONSENT) === "1" : localLt.installed;
      if (!ready) return;
    }
    this.ui[name] = value;
    this.applyViewOptions();
    this.scheduleSession();
  }

  /** Pretty-prints (or minifies) the JSON in the active tab. */
  formatJson(minify = false) {
    return this.format(minify ? "minify" : "json");
  }

  /**
   * Formats the selected lines, or the whole document, as one undoable edit. "auto" picks the formatter
   * from the tab's language; "json" and "minify" are the JSON commands, whatever the language.
   */
  async format(mode: "auto" | "json" | "minify" = "auto") {
    const tab = this.active;
    const view = this.view;
    if (!tab || tab.kind !== "text" || !view) return;
    if (view.state.readOnly) {
      this.showNotice("info", "This tab is read-only. Choose Edit anyway first to format it.");
      return;
    }
    const formatter: Formatter | null = mode === "auto" ? formatterFor(tab.language) : { kind: "json" };
    if (!formatter) {
      this.showNotice(
        "info",
        `No formatter for ${tab.language ?? "plain text"}. Formatting works for ${formattableLanguages().join(", ")}.`,
      );
      return;
    }

    const before = view.state;
    const doc = before.doc;
    const sel = before.selection.main;
    let from = 0;
    let to = doc.length;
    if (!sel.empty) {
      // Whole lines; a selection that ends at the start of a line does not include that line.
      const last = doc.lineAt(sel.to);
      from = doc.lineAt(sel.from).from;
      to = sel.to === last.from && last.number > doc.lineAt(sel.from).number ? doc.line(last.number - 1).to : last.to;
    }
    const partial = !sel.empty;
    const text = doc.sliceString(from, to);
    if (text.trim() === "") {
      this.showNotice("info", "Nothing to format.");
      return;
    }

    // A selection is formatted without its own indentation, which is put back afterwards.
    const base = partial ? (/^[ \t]*/.exec(text)?.[0] ?? "") : "";
    const input = base
      ? text.split("\n").map((l) => (l.startsWith(base) ? l.slice(base.length) : l)).join("\n")
      : text;
    const label = mode === "auto" ? tab.language : "JSON";
    const what = partial ? `the selection as ${label}` : label;
    const options = { tabSize: settings.tabSize, insertSpaces: settings.insertSpaces };
    let result;
    try {
      result =
        mode === "minify" ? minifyJson(input) : await formatWith(formatter, input, options, doc.lineAt(from).number);
    } catch (e) {
      result = { error: e instanceof Error ? e.message : String(e) };
    }
    if ("error" in result) {
      this.showNotice("error", `Cannot format ${what}: ${result.error}`);
      return;
    }
    if (view !== this.view || view.state.doc !== doc || this.active?.id !== tab.id || view.state.readOnly) {
      this.showNotice("info", "The text changed while formatting, so nothing was applied. Run it again.");
      return;
    }

    let formatted = result.text.replace(/\n+$/, "");
    if (base) formatted = formatted.split("\n").map((l) => (l ? base + l : l)).join("\n");
    // Prettier always ends with a newline; the others keep what the document had.
    const newline = formatter.kind === "prettier" || text.endsWith("\n");
    if (!partial && mode !== "minify" && formatted && newline) formatted += "\n";
    if (formatted === text) {
      this.showNotice("info", "Already formatted.");
      return;
    }
    const change = minimalChange(text, formatted);
    const selection = partial
      ? EditorSelection.single(from, from + formatted.length)
      : EditorSelection.cursor(from + mapCursor(text, formatted, sel.head - from));
    view.dispatch({
      changes: { from: from + change.from, to: from + change.to, insert: change.insert },
      selection,
      scrollIntoView: true,
    });
  }

  zoom(delta: number | null) {
    this.ui.zoom = delta === null ? 0 : Math.max(-8, Math.min(30, this.ui.zoom + delta));
    this.scheduleSession();
  }

  previewAvailable(tab: Tab | undefined): boolean {
    return !!tab && tab.kind === "text" && (isMarkdown(tab.language) || (!!tab.path && extensionOf(tab.path) === "svg"));
  }

  togglePreview() {
    const tab = this.active;
    if (tab && this.plainText(tab)) {
      this.shortcutToMarkdown(tab, true);
      return;
    }
    if (!tab || !this.previewAvailable(tab)) {
      this.showNotice("info", "The preview is available for Markdown and SVG files.");
      return;
    }
    tab.preview = tab.preview === "off" ? "split" : tab.preview === "split" ? "only" : "off";
    this.renderPreview();
    if (tab.preview !== "only") requestAnimationFrame(() => !this.picker && !this.dialog && !this.renamingId && this.view?.focus());
    this.scheduleSession();
  }

  // ---------------------------------------------------------------- preview

  private schedulePreview() {
    clearTimeout(this.previewTimer);
    const delay = (this.view?.state.doc.length ?? 0) > 200_000 ? 400 : 120;
    this.previewTimer = window.setTimeout(() => this.renderPreview(), delay);
  }

  renderPreview() {
    const tab = this.active;
    if (!tab || tab.preview === "off" || !this.previewAvailable(tab)) {
      this.previewHtml = "";
      return;
    }
    const text = this.textOf(tab);
    this.previewHtml = isMarkdown(tab.language)
      ? renderMarkdown(text, tab.path ? dirname(tab.path) : null, this.imagesOf(tab))
      : renderSvg(text);
  }

  /** Called by the preview pane so it can follow the editor's scroll position. */
  onEditorScroll: () => void = () => {};

  /** The first visible line in the editor (1-based) and how far it is scrolled past. */
  topVisibleLine(): { line: number; fraction: number } {
    const view = this.view;
    if (!view) return { line: 1, fraction: 0 };
    const top = view.scrollDOM.scrollTop;
    const block = view.lineBlockAtHeight(top);
    return {
      line: view.state.doc.lineAt(block.from).number,
      fraction: block.height ? (top - block.top) / block.height : 0,
    };
  }

  /**
   * Pasting an image into a Markdown file saves it next to the file and inserts a link; in an MDZip archive the image
   * goes into the archive. An untitled note has neither place, so it is offered to become an archive.
   */
  private onPaste(event: ClipboardEvent): boolean {
    const tab = this.active;
    if (!tab || !isMarkdown(tab.language)) return false;
    const item = [...(event.clipboardData?.items ?? [])].find((i) => i.kind === "file" && i.type.startsWith("image/"));
    const file = item?.getAsFile();
    if (!file) return false;
    event.preventDefault();
    // Nothing is inserted into a read-only tab (the link would only be dropped on the floor).
    if (this.view?.state.readOnly) return true;
    if (!tab.path || tab.archiveEntry !== null) {
      void (tab.path ? this.pasteIntoArchive(tab, file) : this.pasteIntoUntitled(tab, file));
      return true;
    }
    this.pasteNextTo(tab, file);
    return true;
  }

  /** The file name of a pasted image. */
  private pastedName(file: File): string {
    const ext = file.type.split("/")[1]?.replace("jpeg", "jpg").replace("svg+xml", "svg") || "png";
    const stamp = new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
    return `image-${stamp}.${ext}`;
  }

  private pasteNextTo(tab: Tab, file: File) {
    const folder = settings.pasteImageFolder.replace(/^[\\/]+|[\\/]+$/g, "");
    const name = this.pastedName(file);
    const relative = folder ? `${folder}/${name}` : name;
    const target = resolvePath(dirname(tab.path!), relative);
    const view = this.view!;
    void blobToBase64(file)
      .then((data) => api.writeBinary(target, data))
      .then(() => {
        view.dispatch(view.state.replaceSelection(`![](${encodeURI(relative)})`));
        this.renderPreview();
      })
      .catch((e) => this.showNotice("error", `Could not save the pasted image: ${e}`));
  }

  // ---------------------------------------------------------------- MDZip archives (.mdz)
  //
  // A tab with `archiveEntry` is a text tab like any other; only reading and writing differ. Rust re-reads the archive
  // for every write and replaces nothing but what the write is about (src-tauri/src/mdz.rs). Here is what the tab has
  // to do with it: one write after the other, and `mtime` and `size` that follow Kladde's own writes but never hide
  // somebody else's (docs/architecture.md, "MDZip archives").

  /** The largest document opened from an archive: beyond the large-file limit only the viewer works, and not in a ZIP. */
  private get archiveLimit(): number {
    return settings.largeFileThresholdMB * 1024 * 1024;
  }

  /** The images of the archive a tab shows; null for every other tab. */
  private imagesOf(tab: Tab): ArchiveImages | null {
    return tab.archiveEntry === null ? null : this.imagesFor(tab.id);
  }

  private imagesFor(id: string): ArchiveImages {
    let images = this.archiveImages.get(id);
    if (!images) {
      images = new ArchiveImages(
        async (links) => {
          await this.renameBusy.get(id);
          const tab = this.tabs.find((t) => t.id === id);
          if (!tab?.path || tab.archiveEntry === null) throw new Error("The tab is closed.");
          return api.mdzAssets(tab.path, tab.archiveEntry, links);
        },
        () => {
          if (this.activeId !== id || !this.view) return;
          this.renderPreview();
          this.view.dispatch({ effects: imagesArrived() });
        },
      );
      this.archiveImages.set(id, images);
    }
    return images;
  }

  private async openArchive(path: string) {
    let opened: MdzOpened;
    try {
      opened = await api.mdzOpen(path, null, this.archiveLimit);
    } catch (e) {
      this.showNotice("error", `Could not open ${path}: ${archiveFailure(e).message}`, {
        label: "Open as text",
        run: () => void this.openPath(path, { asText: true }),
      });
      return;
    }
    const tab = this.textTab({
      path,
      title: basename(path),
      bom: opened.bom,
      eol: opened.eol,
      language: "Markdown",
      mtime: opened.mtime,
      size: opened.size,
      preview: settings.markdownPreview,
      archiveEntry: opened.entry,
    });
    this.imagesFor(tab.id).clear(opened.images);
    const state = this.newState(opened.text);
    this.addTab(tab, { state, saved: state.doc, metaDirty: false, scrollTop: 0, version: 0, backedUp: -1 });
    void this.loadLanguage(tab);
    const notes = [...opened.warnings];
    if (opened.project) notes.push(`It is a project with several documents. Kladde shows and edits its main document, ${opened.entry}, and keeps the rest as it is.`);
    if (opened.mixedEol) notes.push(`It has mixed line endings. Saving your edits writes ${opened.eol} for every line.`);
    if (notes.length) this.showNotice("info", `${tab.title}: ${notes.join(" ")}`, undefined, 12_000);
  }

  /** The archive was read again: its images may be other ones, and so may its document when the old one is gone. */
  private archiveReloaded(tab: Tab, opened: MdzOpened) {
    if (opened.entry !== tab.archiveEntry) this.showNotice("info", `${tab.title} has no ${tab.archiveEntry} any more. This is its main document, ${opened.entry}.`);
    tab.archiveEntry = opened.entry;
    this.imagesFor(tab.id).clear(opened.images);
    this.applyLivePreview(tab);
    const rt = this.runtime.get(tab.id);
    if (rt) rt.diskIgnored = undefined;
  }

  private archiveWrites = new Map<string, Promise<unknown>>();

  /**
   * Runs one write of the tab's archive after the ones before it. Rust does them in order anyway, but each answer says
   * which archive it started from, and that only compares with what the tab knows when the answers come in order too.
   */
  private archiveWrite<T>(tab: Tab, write: () => Promise<T>): Promise<T> {
    const { id } = tab;
    const run = (this.archiveWrites.get(id) ?? Promise.resolve()).then(write);
    const settled = run.then(
      () => {},
      () => {},
    );
    this.archiveWrites.set(id, settled);
    void settled.then(() => this.archiveWrites.get(id) === settled && this.archiveWrites.delete(id));
    return run;
  }

  /**
   * After a write that did not ask about changes by other programs (a pasted image, removed images). The tab knows the
   * new archive when the write started from the one it knew. When it did not, somebody changed the archive before, and
   * what the tab knows stays: the next check finds that change.
   */
  private followWrite(tab: Tab, written: MdzWritten) {
    const rt = this.runtime.get(tab.id);
    if (!rt || !written.before) return;
    if (sameState(written.before, tab)) {
      tab.mtime = written.after.mtime;
      tab.size = written.after.size;
    } else if (stateKey(written.before) === rt.diskIgnored) {
      // "Keep my version" was said about that change, and holds for it with the image on top.
      rt.diskIgnored = stateKey(written.after);
    }
  }

  private documentOf(tab: Tab, doc: Text): MdzDocument {
    return { entry: tab.archiveEntry!, text: doc.toString(), bom: tab.bom, eol: tab.eol };
  }

  /** The tab's text is in the archive at its path now. */
  private archiveSaved(tab: Tab, doc: Text, written: MdzWritten) {
    const rt = this.runtime.get(tab.id);
    const state = this.stateOf(tab);
    if (!rt || !state) return;
    rt.saved = doc;
    rt.metaDirty = false;
    rt.gone = false;
    rt.diskIgnored = undefined;
    tab.mtime = written.after.mtime;
    tab.size = written.after.size;
    tab.external = null;
    tab.dirty = !this.isSaved(rt, state.doc);
    this.imagesFor(tab.id).update(written.images);
    if (written.entryPoint !== tab.archiveEntry) {
      this.showNotice("info", `Saved as ${tab.archiveEntry} in ${tab.title}. The main document of the archive is ${written.entryPoint}.`, undefined, 10_000);
    }
    this.scheduleSession();
  }

  /** `writeTextNow` for a document in an archive. */
  private async writeArchiveNow(tab: Tab, force: boolean): Promise<boolean> {
    try {
      if (!force && this.unchanged(tab) && (await api.statFile(tab.path!)).exists && this.unchanged(tab)) return true;
      for (let attempt = 0; attempt < 3; attempt++) {
        if (!force && !(await this.confirmOverwrite(tab))) return false;
        const state = this.stateOf(tab);
        if (!state) return false;
        const doc = state.doc;
        try {
          const written = await this.archiveWrite(tab, () => {
            // Read here, after the writes before this one: they may have moved what the tab knows.
            const ignored = this.runtime.get(tab.id)?.diskIgnored?.split(":").map(Number);
            const expected = force ? [] : [{ mtime: tab.mtime, size: tab.size }, ...(ignored ? [{ mtime: ignored[0], size: ignored[1] }] : [])];
            return api.mdzSave(tab.path!, this.documentOf(tab, doc), expected);
          });
          this.archiveSaved(tab, doc, written);
          return true;
        } catch (e) {
          const { kind } = archiveFailure(e);
          if (kind === "missing") return await this.recreateArchive(tab);
          // Changed between the question and the write: ask again.
          if (kind !== "changed") throw e;
        }
      }
      throw new Error("Another program keeps changing the archive.");
    } catch (e) {
      this.showNotice("error", `Could not save ${tab.title}: ${archiveFailure(e).message} Your text is still in the tab; Save As can store it somewhere else.`, undefined, 15_000);
      return false;
    }
  }

  /** The archive is gone, and its images with it. Saving puts a text file back without a word; here something is lost. */
  private async recreateArchive(tab: Tab): Promise<boolean> {
    if (tab.id !== this.activeId) this.activate(tab.id);
    const choice = await this.ask(
      `${tab.title} was deleted or moved.`,
      [
        { id: "create", label: "Save the text only" },
        { id: "cancel", label: "Cancel", primary: true },
      ],
      "Its images were in the file and are gone with it. Kladde can create the archive again with the text alone. If the file was moved, move it back first.",
    );
    const state = this.stateOf(tab);
    if (choice !== "create" || !state) return false;
    const doc = state.doc;
    const written = await this.archiveWrite(tab, () => api.mdzCreate(tab.path!, this.documentOf(tab, doc), [], false));
    this.imagesFor(tab.id).clear();
    this.archiveSaved(tab, doc, written);
    this.applyLivePreview(tab);
    this.renderPreview();
    return true;
  }

  /**
   * Save As from or to an archive under another name. The new file is written first; only then is the tab the tab of
   * that file. `other`: a tab that has the path, replaced as in every Save As.
   */
  private async saveAsArchive(tab: Tab, path: string, toArchive: boolean, other: Tab | undefined): Promise<boolean> {
    try {
      const source = tab.archiveEntry !== null ? tab.path! : null;
      if (source !== null && !toArchive && !(await this.confirmTextOnly(tab, path))) return false;
      const state = this.stateOf(tab);
      if (!state) return false;
      const doc = state.doc;
      let written: MdzWritten | null = null;
      let mtime = 0;
      let left: string[] = [];
      if (source !== null && toArchive) {
        try {
          written = await this.archiveWrite(tab, () => api.mdzSaveAs(source, path, this.documentOf(tab, doc)));
        } catch (e) {
          const { kind, message } = archiveFailure(e);
          if (kind === "io") throw e;
          // The way out when the archive is gone or cannot be written any more: the text at least.
          const choice = await this.ask(
            `The images of ${tab.title} cannot be copied.`,
            [
              { id: "text", label: "Save the text only" },
              { id: "cancel", label: "Cancel", primary: true },
            ],
            message,
          );
          if (choice !== "text") return false;
          written = await api.mdzCreate(path, this.documentOf(tab, doc), [], true);
        }
      } else if (toArchive) {
        const packed = await this.packImages(tab, doc.toString(), true);
        left = packed.left;
        written = await api.mdzCreate(path, { entry: "index.md", text: doc.toString(), bom: false, eol: "LF" }, packed.images, true);
      } else {
        mtime = await api.writeFile(path, doc.toString(), tab.encoding, tab.bom, tab.eol);
      }
      if (other) this.removeTab(other.id);
      tab.path = path;
      tab.title = basename(path);
      if (written) {
        if (source === null) Object.assign(tab, { archiveEntry: "index.md", encoding: "UTF-8", bom: false, eol: "LF", unlocked: false });
        this.imagesFor(tab.id).clear(written.images);
        this.archiveSaved(tab, doc, written);
        if (!isMarkdown(tab.language)) this.setLanguage(tab, "Markdown");
      } else {
        const rt = this.runtime.get(tab.id)!;
        this.archiveImages.get(tab.id)?.clear();
        this.archiveImages.delete(tab.id);
        rt.saved = doc;
        rt.metaDirty = false;
        rt.gone = false;
        rt.diskIgnored = undefined;
        Object.assign(tab, { archiveEntry: null, mtime, external: null });
        tab.dirty = !this.isSaved(rt, this.stateOf(tab)!.doc);
        this.scheduleSession();
      }
      this.followPath(tab);
      this.renderPreview();
      if (left.length) this.showNotice("info", `Saved ${tab.title}. Not in the archive, because they are missing or not in the folder of the note: ${left.join(", ")}`, undefined, 12_000);
      return true;
    } catch (e) {
      this.showNotice("error", `Could not save ${basename(path)}: ${archiveFailure(e).message}`);
      return false;
    }
  }

  /** Out of an archive into a text file: the images stay behind, which must not come as a surprise. */
  private async confirmTextOnly(tab: Tab, path: string): Promise<boolean> {
    const others = await api.mdzOpen(tab.path!, tab.archiveEntry, this.archiveLimit).then(
      (o) => o.others,
      () => 1,
    );
    if (!others) return true;
    const choice = await this.ask(
      `Save only the text to ${basename(path)}?`,
      [
        { id: "text", label: "Save the text only" },
        { id: "extract", label: "Extract to folder instead…" },
        { id: "cancel", label: "Cancel", primary: true },
      ],
      `The images and other files stay in ${tab.title}, so the text will not show them. Extracting writes everything into a folder.`,
    );
    if (choice === "extract") void this.extractArchive(tab);
    return choice === "text";
  }

  /**
   * The local images that a note refers to, for a new archive. `inPlace` keeps the addresses as they are, so the text
   * need not change (Save As): that works for images in the folder of the note or below. Otherwise every image goes to
   * `images/` and `text` gets the new addresses (the convert command). `left`: addresses that stay as they are,
   * because the file is missing, too large, or (`inPlace`) somewhere else. The files are only read.
   */
  private async packImages(tab: Tab, text: string, inPlace: boolean): Promise<{ text: string; images: { name: string; file: string }[]; left: string[] }> {
    const { markdownLanguage } = await import("@codemirror/lang-markdown");
    const folder = tab.path ? dirname(tab.path) : null;
    const isImage = (path: string) => IMAGE_EXTENSIONS.has(extensionOf(path)) || extensionOf(path) === "svg";
    const left = new Set<string>();
    const local: { from: number; to: number; src: string; file: string }[] = [];
    for (const ref of imageReferences(text, markdownLanguage.parser.parse(text))) {
      // Not a path: an address with a scheme (but a drive letter is one), an anchor, or a share, which would be asked for.
      if (!ref.src || /^(?:[a-z][a-z0-9+.-]+:|#|\/\/|\\\\)/i.test(ref.src)) continue;
      const file = localImagePath(ref.src, folder);
      if (file && isImage(file)) local.push({ ...ref, file });
      else if (ref.shown) left.add(ref.src);
    }
    const files = [...new Map(local.map((l) => [l.file.toLowerCase(), l.file])).values()];
    const stats = files.length ? await api.statFiles(files) : [];
    const there = new Set(files.filter((_, i) => stats[i].exists && stats[i].isFile && stats[i].size > 0 && stats[i].size <= MAX_ARCHIVE_IMAGE).map((f) => f.toLowerCase()));
    const names = new Map<string, string>();
    const taken = new Set<string>(["index.md", "manifest.json"]);
    const images: { name: string; file: string }[] = [];
    const changes: { from: number; to: number; href: string }[] = [];
    for (const { from, to, src, file } of local) {
      const key = file.toLowerCase();
      let name = names.get(key);
      if (inPlace) {
        const inside = folder && key.startsWith(`${folder.toLowerCase()}\\`) && !/^[a-z]:/i.test(src);
        const own = inside ? file.slice(folder.length + 1).replace(/\\/g, "/") : null;
        // The same file under two spellings: names in an archive are case-sensitive, so only the first one works.
        if (!there.has(key) || !own || (name !== undefined && name !== own)) {
          left.add(src);
          continue;
        }
        if (name === undefined) images.push({ name: own, file });
        names.set(key, own);
        continue;
      }
      if (!there.has(key)) {
        left.add(src);
        continue;
      }
      if (name === undefined) {
        name = uniqueName("images", basename(file), taken);
        names.set(key, name);
        images.push({ name, file });
      }
      changes.push({ from, to, href: archiveHref(name) });
    }
    return { text: replaceReferences(text, changes), images, left: [...left] };
  }

  /** "Convert to MDZip": the note with its local images as `<name>.mdz` next to it. The note and the images are only read. */
  async convertToArchive(tab: Tab | undefined = this.active) {
    if (!tab?.path || !this.canConvert(tab)) {
      this.showNotice("info", "Only a saved Markdown file can be converted to MDZip.");
      return;
    }
    const target = `${tab.path.replace(/\.[^.\\/]+$/, "")}.mdz`;
    const unsaved = tab.dirty;
    try {
      const packed = await this.packImages(tab, this.textOf(tab), false);
      await api.mdzCreate(target, { entry: "index.md", text: packed.text, bom: false, eol: "LF" }, packed.images, false);
      await this.openPath(target);
      const parts = [`Created ${basename(target)} with ${count(packed.images.length, "image")}. ${tab.title} and its images were not changed.`];
      if (unsaved) parts.push("The archive has your unsaved changes.");
      if (packed.left.length) parts.push(`Not found, so these links stayed as they are: ${packed.left.join(", ")}`);
      this.showNotice("info", parts.join(" "), undefined, 12_000);
    } catch (e) {
      const { kind, message } = archiveFailure(e);
      const why = kind === "exists" ? `${basename(target)} already exists. Rename or move it first.` : message;
      this.showNotice("error", `Could not convert ${tab.title}: ${why} Nothing was changed.`);
    }
  }

  canConvert(tab: Tab | undefined = this.active): boolean {
    return tab?.kind === "text" && !!tab.path && tab.archiveEntry === null && isMarkdown(tab.language) && !tab.binary && !tab.lossy && extensionOf(tab.path) !== "mdz";
  }

  isArchive(tab: Tab | undefined = this.active): boolean {
    return tab?.kind === "text" && tab.archiveEntry !== null;
  }

  /** "Extract MDZip to folder": into a new folder inside the one the user picks, so nothing can be overwritten. */
  async extractArchive(tab: Tab | undefined = this.active) {
    if (!tab?.path || !this.isArchive(tab)) return;
    const folder = await openDialog({ directory: true, multiple: false, defaultPath: dirname(tab.path) });
    if (typeof folder !== "string") return;
    try {
      const done = await api.mdzExtract(tab.path, folder);
      const parts = [`Extracted ${count(done.files, "file")} to ${done.folder}.`];
      if (tab.dirty) parts.push("Your unsaved changes are not in them.");
      if (done.skipped.length) parts.push(`Symbolic links were left out: ${done.skipped.join(", ")}`);
      this.showNotice("info", parts.join(" "), undefined, 12_000);
    } catch (e) {
      this.showNotice("error", `Could not extract ${tab.title}: ${archiveFailure(e).message}`, undefined, 15_000);
    }
  }

  /** "Remove unused images from archive": lists what no text in the archive and no unsaved text mentions, and asks. */
  async removeUnusedImages(tab: Tab | undefined = this.active) {
    if (!tab?.path || !this.isArchive(tab)) return;
    try {
      const unused = await api.mdzUnusedImages(tab.path, [this.textOf(tab)]);
      if (!unused.length) {
        this.showNotice("info", `All images in ${tab.title} are in use.`);
        return;
      }
      const choice = await this.ask(
        `Remove ${count(unused.length, "unused image")} from ${tab.title}?`,
        [
          { id: "remove", label: "Remove" },
          { id: "cancel", label: "Cancel", primary: true },
        ],
        `No document in the archive mentions ${unused.length === 1 ? "it" : "them"}. The archive is changed at once, and Undo does not bring images back.\n\n${nameList(unused)}`,
      );
      if (choice !== "remove" || !this.tabs.includes(tab)) return;
      const removed = await this.whileSaving(tab, () =>
        this.archiveWrite(tab, async () => {
          const [written, names] = await api.mdzRemoveUnused(tab.path!, unused, [this.textOf(tab)]);
          this.followWrite(tab, written);
          this.imagesFor(tab.id).clear(written.images);
          return names;
        }),
      );
      this.applyLivePreview(tab);
      this.renderPreview();
      this.showNotice("info", `Removed ${count(removed.length, "image")} from ${tab.title}.`);
    } catch (e) {
      this.showNotice("error", `Could not remove images from ${tab.title}: ${archiveFailure(e).message}`);
    }
  }

  /** Puts text at the cursor of a tab, whether it is shown or not. */
  private insertText(tab: Tab, text: string) {
    if (tab.id === this.activeId && this.view) {
      this.view.dispatch(this.view.state.replaceSelection(text), { userEvent: "input" });
      this.renderPreview();
      return;
    }
    const rt = this.runtime.get(tab.id);
    if (!rt?.state) return;
    rt.state = rt.state.update(rt.state.replaceSelection(text), { userEvent: "input" }).state;
    rt.version++;
    tab.dirty = rt.metaDirty || !!rt.gone || !this.isSaved(rt, rt.state.doc);
    this.scheduleSession();
  }

  /**
   * The image goes into the archive on the disk first, and only then its link into the text (which stays unsaved): a
   * link never leads to an image that is not there. When the tab went away meanwhile, the image stays unused.
   */
  private async pasteIntoArchive(tab: Tab, file: File) {
    try {
      const data = await blobToBase64(file);
      const link = await this.whileSaving(tab, () =>
        this.archiveWrite(tab, async () => {
          const added = await api.mdzAddImage(tab.path!, tab.archiveEntry!, this.pastedName(file), data);
          this.followWrite(tab, added);
          this.imagesFor(tab.id).update(added.images);
          return added.link;
        }),
      );
      if (this.tabs.includes(tab) && !this.isMoving(tab.id)) this.insertText(tab, `![](${link})`);
    } catch (e) {
      const { kind, message } = archiveFailure(e);
      this.showNotice("error", `Could not save the pasted image: ${kind === "missing" ? `${tab.title} was deleted or moved.` : message}`);
    }
  }

  private async pasteIntoUntitled(tab: Tab, file: File) {
    const choice = await this.ask(
      "Save the note as MDZip to paste an image?",
      [
        { id: "save", label: "Save as MDZip…", primary: true },
        { id: "cancel", label: "Cancel" },
      ],
      "A pasted image needs a file to go to. An MDZip file (.mdz) holds the note and its images together. To keep images in a folder next to the note instead, save it as .md first and paste again.",
    );
    if (choice !== "save" || !this.tabs.includes(tab) || !(await this.saveAs(tab, true))) return;
    if (tab.archiveEntry !== null) await this.pasteIntoArchive(tab, file);
    // The user chose another kind of file in the dialog.
    else if (tab.id === this.activeId) this.pasteNextTo(tab, file);
  }

  // ---------------------------------------------------------------- links

  /**
   * Opens the target of a link: the one place that decides what a link in the editor or the preview does.
   * `baseDir` is the folder of the document the link is in (null: untitled, so relative paths lead nowhere) and
   * `anchor` brings a heading of that document into view. `archive`: the document is in an MDZip archive, whose links
   * do not lead to files next to it. Unsupported targets do nothing (see `classifyHref`).
   */
  async openHref(href: string, from: { baseDir: string | null; archive?: boolean; anchor: (id: string) => void }) {
    const target = classifyHref(href);
    if (!target) return;
    if (target.kind === "anchor") {
      from.anchor(target.id);
    } else if (target.kind === "external") {
      try {
        // A test hook can take the URL instead of the browser (isolated profile only).
        if (!(await api.openUrlHook(target.url))) await openUrl(target.url);
      } catch (e) {
        this.showNotice("error", `Could not open ${target.url}: ${e instanceof Error ? e.message : e}`);
      }
    } else if (from.archive) {
      this.showNotice("info", "Kladde does not follow links to other files from inside an MDZip archive.");
    } else if (from.baseDir || /^[a-zA-Z]:[\\/]/.test(target.path)) {
      await this.openPath(resolvePath(from.baseDir ?? "", target.path));
    }
  }

  private openLinkOfEditor(href: string) {
    const path = this.active?.path;
    const archive = !!this.active && this.active.archiveEntry !== null;
    void this.openHref(href, { baseDir: path ? dirname(path) : null, archive, anchor: (id) => this.gotoHeading(id) });
  }

  /** The "Open link at cursor" command. */
  openLinkAtCursor() {
    const tab = this.active;
    const view = this.view;
    if (!tab || tab.kind !== "text" || !view) return;
    const link = linkAtPos(view.state, view.state.selection.main.head, isMarkdown(tab.language));
    if (link) this.openLinkOfEditor(link.href);
    else this.showNotice("info", "There is no link at the cursor.");
  }

  /** Moves the cursor to the heading that the preview gives this anchor id. */
  private gotoHeading(id: string) {
    const view = this.view;
    if (!view) return;
    const index = headingAnchors(view.state.doc.iterLines()).get(id);
    if (index === undefined) {
      this.showNotice("info", `There is no heading for #${id} in this document.`);
      return;
    }
    const pos = view.state.doc.line(index + 1).from;
    view.dispatch({
      selection: EditorSelection.cursor(pos),
      effects: EditorView.scrollIntoView(pos, { y: "start", yMargin: 8 }),
      userEvent: "select",
    });
    view.focus();
  }

  // ---------------------------------------------------------------- dialogs

  /**
   * An optional action adds a button and keeps the notice longer: there is something to decide, and no focus is
   * moved for it. `ms` overrides how long it stays (Restore after a move to the Recycle Bin: 10 s).
   */
  showNotice(kind: "info" | "error", text: string, action?: NoticeAction, ms?: number) {
    if (kind === "error") void invoke("frontend_log", { message: text });
    this.notice = { kind, text, action };
    clearTimeout(this.noticeTimer);
    this.noticeTimer = window.setTimeout(() => (this.notice = null), ms ?? (action ? 8_000 : kind === "error" ? 10_000 : 5_000));
  }

  /** The button of the notice: closes it, then runs its action. */
  runNoticeAction() {
    const action = this.notice?.action;
    this.notice = null;
    clearTimeout(this.noticeTimer);
    action?.run();
  }

  /** The dialogs asked for so far, settled in order (`ask`). */
  private dialogs: Promise<unknown> = Promise.resolve();

  /**
   * Shows a dialog and resolves with the id of the button chosen. Dialogs are shown one after the other: a second
   * one replacing the first would leave the first caller waiting forever (two saves asking at once, and Save all
   * or the close prompt behind them hanging).
   */
  ask(message: string, buttons: DialogRequest["buttons"], detail?: string): Promise<string> {
    const answer = this.dialogs.then(
      () =>
        new Promise<string>((resolve) => {
          this.dialog = {
            message,
            detail,
            buttons,
            resolve: (id) => {
              this.dialog = null;
              resolve(id);
              this.refocusDocument();
            },
          };
        }),
    );
    this.dialogs = answer;
    return answer;
  }

  pick(request: Omit<PickerRequest, "resolve">): Promise<PickItem | string | null> {
    this.picker?.resolve(null);
    return new Promise((resolve) => {
      this.picker = {
        ...request,
        resolve: (value) => {
          this.picker = null;
          resolve(value);
          // Not when the answer opened the next picker (command palette -> "Compare with…"), which wants the focus.
          if (this.active?.kind === "text") requestAnimationFrame(() => !this.picker && !this.dialog && !this.renamingId && this.view?.focus());
          else this.refocusDocument();
        },
      };
    });
  }

  // ---------------------------------------------------------------- documents

  registerDocument(id: string, focus: (() => void) | null) {
    if (focus) this.documentFocus.set(id, focus);
    else this.documentFocus.delete(id);
  }

  /** After a palette or dialog closed: the viewer of the active document tab takes the keyboard back. */
  refocusDocument() {
    const tab = this.active;
    if (tab?.kind !== "document") return;
    requestAnimationFrame(() => {
      if (this.activeId === tab.id && !this.picker && !this.dialog && !this.renamingId) this.documentFocus.get(tab.id)?.();
    });
  }

  /** The viewer reports where a document is scrolled (kept for tab switches and the session). */
  setDocumentScroll(id: string, top: number) {
    const rt = this.runtime.get(id);
    if (rt) rt.scrollTop = top;
  }

  documentScroll(id: string): number {
    return this.runtime.get(id)?.scrollTop ?? 0;
  }

  // ---------------------------------------------------------------- session (hot exit)

  /**
   * Throttle, not debounce: the first change arms a timer and later changes leave it alone, so
   * continuous typing is backed up every few hundred ms instead of never. The whole text of a tab is
   * written each time, so large documents wait longer (at most 3 s).
   */
  scheduleSession() {
    if (!this.restored || this.closed) return;
    // Nearly everything that changes which files are open ends up here.
    this.reportPaths();
    if (this.sessionTimer) return;
    const size = this.view?.state.doc.length ?? 0;
    const delay = Math.min(3000, 300 + size / 500);
    this.sessionTimer = window.setTimeout(() => void this.saveSession(), delay);
  }

  /** Persists open tabs and backs up unsaved text, so closing never loses anything. */
  saveSession(): Promise<void> {
    return this.saveSessionChecked().then(() => {});
  }

  /** `saveSession` that tells whether the session reached the disk (a window that takes over tabs must know). */
  private saveSessionChecked(): Promise<boolean> {
    clearTimeout(this.sessionTimer);
    this.sessionTimer = 0;
    clearTimeout(this.retryTimer);
    // A window that is closing has given its tabs away: its session file is gone and must stay gone.
    if (this.closed) return Promise.resolve(false);
    const run = this.sessionChain
      .then(() => this.writeSession())
      .then(
        (complete) => {
          if (complete) this.saveSucceeded();
          else this.retrySession();
          return true;
        },
        (e) => {
          console.error(e);
          this.retrySession();
          return false;
        },
      );
    this.sessionChain = run.then(() => {});
    return run;
  }

  /**
   * A backup or the session could not be written, e.g. because a virus scanner or a sync client holds the file:
   * tried again after 2 s, then less and less often (at most every 30 s), so the text is safe without another
   * edit. An edit still saves as before (this timer is not the one of `scheduleSession`), and only a failed
   * retry makes the wait longer: typing during a short hold must not.
   */
  private retrySession() {
    clearTimeout(this.retryTimer);
    if (this.closed) return;
    const delay = Math.min(30_000, 2000 * 2 ** this.failedRetries);
    this.retryTimer = window.setTimeout(() => {
      this.failedRetries++;
      void this.saveSession();
    }, delay);
  }

  /** Everything is on disk (again): a notice that says otherwise is no longer true. */
  private saveSucceeded() {
    this.failedRetries = 0;
    if (this.notice?.text.startsWith(BACKUP_FAILED) || this.notice?.text.startsWith(SESSION_FAILED)) this.notice = null;
  }

  /** Whether a tab has unsaved content that hot exit keeps as a backup (a large tab: as a journal). */
  private needsBackup(tab: Tab, state: EditorState | null | undefined): boolean {
    // Large tabs back up a journal of their edits (large.rs); one that is still being restored or
    // waits for a decision is kept as it is.
    if (tab.kind === "large") return tab.dirty || tab.journal !== null;
    return tab.kind === "text" && !!state && (tab.dirty || (!tab.path && state.doc.length > 0));
  }

  /**
   * Tells Rust which files this window has open (only when that changed), so another window that is asked to open
   * one of them brings this window to the front instead: a file is open in one window only.
   */
  private reportPaths() {
    const open: OpenPath[] = this.tabs.flatMap((t) => (t.path ? [{ path: t.path, text: t.kind === "text" || t.kind === "large" }] : []));
    const key = JSON.stringify(open);
    if (key === this.reportedPaths) return;
    this.reportedPaths = key;
    void api.windowPaths(open).catch((e) => console.error(e));
  }

  /** Whether another window has the file open (`textOnly`: in a tab that can write it); `focus` shows it there. */
  private async openElsewhere(path: string, textOnly: boolean, focus: boolean): Promise<boolean> {
    try {
      return await api.pathElsewhere(path, textOnly, focus);
    } catch (e) {
      console.error(e);
      return false;
    }
  }

  /** Another window was asked to open a file that is open here: show it (`api.takeActivation`). */
  async showRequestedPath() {
    if (!this.restored) return;
    const asked = await api.takeActivation();
    if (!asked) return;
    const tab = this.tabs.find((t) => t.path && samePath(t.path, asked.path) && (!asked.textOnly || t.kind === "text" || t.kind === "large"));
    if (tab) this.activate(tab.id);
  }

  /**
   * Order matters: a crash between two writes must never leave a backup that the session does not name,
   * because the restore only looks for the backups of the tabs it lists and the next save prunes the rest.
   * So `session.json` goes first, naming every tab whose backup is about to be written (a large tab's journal:
   * its tab), then the backups, then the pruning. A crash in between leaves a session that names a backup
   * which is missing (the restore opens the file as it is on disk, or skips an untitled tab) or older
   * (restored as it is).
   *
   * Resolves with false when a backup could not be written, and throws when the session could not.
   */
  private async writeSession(): Promise<boolean> {
    if (this.active?.kind === "text" && this.view) {
      const rt = this.runtime.get(this.active.id);
      if (rt) {
        rt.state = this.view.state;
        rt.scrollTop = this.view.scrollDOM.scrollTop;
      }
    }
    // Snapshot of state and version together: edits during the awaits below must not be marked as
    // backed up when an older text was written. Compare tabs are snapshots and the settings tab
    // is only a view: nothing to restore.
    const snapshot = this.tabs.filter((tab) => tab.kind !== "compare" && tab.kind !== "settings").map((tab) => {
      const rt = this.runtime.get(tab.id);
      const state = rt?.state;
      const version = rt?.version ?? 0;
      const needsBackup = this.needsBackup(tab, state);
      const journal = tab.kind === "large" && needsBackup;
      const write = needsBackup && !!rt && rt.backedUp !== version && (!journal || (tab.largeId !== null && !tab.journal));
      return { tab, rt, state, version, journal, needsBackup, write, cursor: state?.selection.main.head ?? 0, scrollTop: rt?.scrollTop ?? 0 };
    });
    const keep = snapshot.filter((s) => s.needsBackup && s.rt).map((s) => s.tab.id);
    // The backup folder is shared by all windows, and each of them prunes it. So before anything is written,
    // Rust learns which backups this window needs from now on: a pruning that another window starts in the
    // middle of this save can then never delete a backup that was just written here (windows.rs).
    this.reportPaths();
    await api.backupKeep(keep);
    const describe = (hasBackup: (s: (typeof snapshot)[number]) => boolean) => {
      const tabs: SessionTab[] = [];
      for (const s of snapshot) {
        if (!s.tab.path && !s.needsBackup) continue;
        tabs.push({
          id: s.tab.id,
          kind: s.tab.kind,
          path: s.tab.path,
          title: s.tab.title,
          encoding: s.tab.encoding,
          bom: s.tab.bom,
          eol: s.tab.eol,
          language: s.tab.language,
          languageChosen: s.tab.languageChosen || undefined,
          markdownSource: s.tab.markdownSource || undefined,
          binary: s.tab.binary || undefined,
          lossy: s.tab.lossy || undefined,
          archiveEntry: s.tab.archiveEntry ?? undefined,
          preview: s.tab.preview,
          grammarLanguage: this.grammarLanguages.get(s.tab.id),
          hasBackup: hasBackup(s),
          cursor: s.cursor,
          scrollTop: s.scrollTop,
        });
      }
      const session: Session = {
        version: 1,
        activeId: this.activeId,
        wordWrap: this.ui.wordWrap,
        spellCheck: this.ui.spellCheck,
        grammarCheck: this.ui.grammarCheck,
        zoom: this.ui.zoom,
        tabs,
      };
      return {
        json: JSON.stringify(session),
        tabs: new Set(tabs.map((t) => t.id)),
        listed: new Set(tabs.filter((t) => t.hasBackup).map((t) => t.id)),
      };
    };
    const put = async (written: ReturnType<typeof describe>) => {
      await api.sessionSave(written.json);
      this.sessionListed = written.tabs;
      this.backupListed = written.listed;
    };

    // Only a backup that the session on disk does not name yet needs the session first; typing in a tab that
    // is already listed writes the backup and one session, as before. A text backup is only read for a tab
    // listed with `hasBackup`. A large tab's journal is asked for whatever `hasBackup` says, so it keeps its
    // order (journal, then session) once the session lists the tab at all; but a large tab that is not listed
    // yet (opened and edited before the throttle wrote a session) would leave a journal that no restore asks
    // for and the next save prunes. Its first session names it without claiming the journal, which is not
    // written yet (the restore would report the changes as lost).
    const first = snapshot.some((s) => s.write && !(s.journal ? this.sessionListed : this.backupListed).has(s.tab.id));
    const before = first ? describe((s) => s.needsBackup && !(s.journal && s.write && !this.backupListed.has(s.tab.id))) : null;
    let listedFirst = false;
    if (before) {
      try {
        await put(before);
        listedFirst = true;
      } catch (e) {
        // The backups are still worth writing: the next save names them.
        console.error(e);
      }
    }
    let complete = true;
    for (const { tab, rt, state, version, journal, write } of snapshot) {
      if (!write || !rt) continue;
      // A backup that cannot be written (disk full, …) must not stop the session from being saved; it is
      // tried again with the next change or after a while (`retrySession`), and the user is told. The version only
      // counts as backed up once it is on disk; until then the session names a backup that is missing or older,
      // which the restore handles.
      try {
        if (journal) await api.largeBackup(tab.largeId!, tab.id);
        else await api.backupWrite(tab.id, state!.doc.toString());
        rt.backedUp = version;
      } catch (e) {
        complete = false;
        this.showNotice("error", `${BACKUP_FAILED} of ${tab.title}: ${e}`);
      }
    }
    // The same session again is only skipped when the first one reached the disk.
    const after = describe((s) => s.needsBackup);
    if (!listedFirst || after.json !== before!.json) {
      try {
        await put(after);
      } catch (e) {
        // Usually over in a moment: the user is only told when the retry fails as well.
        if (this.failedRetries > 0) this.showNotice("error", `${SESSION_FAILED}: ${e}`);
        throw e;
      }
    }
    await api.backupPrune(keep);
    return complete;
  }

  /** Offers the older backup versions of the active tab and opens the chosen one in a new tab. */
  async restoreBackupVersion() {
    const tab = this.active;
    if (!tab || tab.kind !== "text") return;
    const versions = await api.backupVersions(tab.id);
    if (versions.length === 0) {
      this.showNotice("info", "There are no older backups of this tab yet. Versions are kept while a tab has unsaved changes.");
      return;
    }
    const items = versions.map((v) => ({ id: String(v.n), label: ago(v.mtime), detail: formatBytes(v.size) }));
    const picked = await this.pick({ placeholder: "Restore an older backup (opens in a new tab)", items });
    if (!picked || typeof picked === "string") return;
    const text = await api.backupReadVersion(tab.id, Number(picked.id));
    if (text === null) {
      this.showNotice("error", "That backup is gone.");
      return;
    }
    // Never overwrite the current tab: the old text opens next to it.
    const restored = this.textTab({
      title: this.untitledTitle(),
      encoding: tab.encoding,
      bom: tab.bom,
      eol: tab.eol,
      language: tab.language,
      languageChosen: tab.languageChosen,
      dirty: text.length > 0,
    });
    const state = this.newState(text);
    this.addTab(restored, { state, saved: Text.empty, metaDirty: false, scrollTop: 0, version: 0, backedUp: -1 });
    void this.loadLanguage(restored);
  }

  async restoreSession() {
    this.ui.wordWrap = settings.wordWrap;
    this.ui.spellCheck = settings.spellCheck;
    this.ui.grammarCheck = settings.grammarCheck;
    let session: Session | null = null;
    try {
      const json = await api.sessionLoad();
      session = json ? (JSON.parse(json) as Session) : null;
    } catch (e) {
      console.error("Ignoring unreadable session", e);
    }
    if (session) {
      this.ui.wordWrap = session.wordWrap;
      this.ui.spellCheck = session.spellCheck ?? settings.spellCheck;
      this.ui.grammarCheck = session.grammarCheck ?? settings.grammarCheck;
      this.ui.zoom = session.zoom ?? 0;
      this.sessionListed = new Set(session.tabs.map((t) => t.id));
      this.backupListed = new Set(session.tabs.filter((t) => t.hasBackup).map((t) => t.id));
      // A Kladde killed inside a save of one of these files may have left it under another name: put it back
      // together first, so that the tabs below find their files.
      // Rust does it once for the files of all windows' sessions; every window waits for it here.
      try {
        await api.finishInterruptedSaves();
      } catch (e) {
        console.error("Could not finish interrupted saves", e);
      }
      for (const saved of session.tabs) {
        try {
          await this.restoreTab(saved);
        } catch (e) {
          console.error("Could not restore tab", saved, e);
        }
      }
      const active = this.tabs.find((t) => t.id === session.activeId) ?? this.tabs[this.tabs.length - 1];
      if (active) this.activate(active.id);
    }
    // Tabs handed over before this window was up: a new window starts with the tab that was moved into it.
    try {
      await this.takeOffers();
    } catch (e) {
      console.error("Could not take the tabs of another window", e);
    }
    const empty = this.tabs.length === 0;
    if (empty) this.newUntitled();
    this.restored = true;
    this.reportPaths();
    // From now on Rust knows which backups this window needs: until every window has said so, none is pruned.
    const keep = this.tabs.filter((t) => this.runtime.has(t.id) && this.needsBackup(t, this.runtime.get(t.id)?.state)).map((t) => t.id);
    void api.backupKeep(keep).catch((e) => console.error(e));
    // A window other than the main one whose tabs are all gone (files deleted, nothing unsaved) has nothing to show.
    if (empty && !isMainWindow) void this.closeWindow();
  }

  // ---------------------------------------------------------------- windows

  isMoving(id: string): boolean {
    return this.movingIds.includes(id);
  }

  /** A text tab without a file, text or changes: what a window shows when it has nothing else. */
  private untouched(tab: Tab): boolean {
    return tab.kind === "text" && !tab.path && !tab.dirty && this.textOf(tab) === "";
  }

  /** Text, large, image and document tabs can change windows. The settings page and compare views cannot. */
  canMove(tab: Tab | undefined = this.active): boolean {
    return !!tab && (tab.kind === "text" || tab.kind === "large" || tab.kind === "image" || tab.kind === "document") && !this.isMoving(tab.id);
  }

  /** "Move to new window" is not for the only tab of a window: that would trade one window for another. */
  canMoveToNewWindow(tab: Tab | undefined = this.active): boolean {
    return this.canMove(tab) && this.tabs.length > 1;
  }

  /** The command and the tab menu entry: the tab gets a window of its own, next to this one. */
  moveToNewWindow(tab: Tab | undefined = this.active): Promise<boolean> {
    if (!tab || !this.canMoveToNewWindow(tab)) return Promise.resolve(false);
    return this.moveTabs([tab], { kind: "newOffset" }, true);
  }

  /**
   * A tab was dragged out of the tab bar and let go. Over another window of Kladde it moves there; anywhere else it
   * gets a new window at that place, unless it is the only tab of its window. Rust says where the pointer is.
   */
  async dropTab(tab: Tab) {
    if (!this.canMove(tab)) return;
    let target: DropTarget;
    try {
      target = await api.dropTarget(dropHint());
    } catch (e) {
      this.showNotice("error", `Could not move ${tab.title}: ${e instanceof Error ? e.message : e}`);
      return;
    }
    if (target.kind === "window") await this.moveTabs([tab], target, true);
    else if (this.canMoveToNewWindow(tab)) await this.moveTabs([tab], { kind: "newAt", x: target.x, y: target.y }, true);
  }

  /** Where the large file view of a tab that came from another window starts; asked once, when the view mounts. */
  takeLargeView(id: string): LargeViewState | undefined {
    const seed = this.largeSeeds.get(id);
    this.largeSeeds.delete(id);
    return seed;
  }

  private track<T>(run: Promise<T>): Promise<T> {
    this.moves.add(run);
    const done = () => this.moves.delete(run);
    run.then(done, done);
    return run;
  }

  /** Waits for the hand-overs under way, in either direction. */
  private async movesSettled() {
    while (this.moves.size) await Promise.allSettled([...this.moves]);
  }

  /**
   * Hands tabs to another window (see docs/architecture.md, "Moving a tab"). Resolves to true when they are there.
   *
   * No unsaved text may be lost, whenever the process is killed. So the order is: this window writes its session
   * and backups; the other window adds the tabs and writes its session (it names them, then rewrites their
   * backups); only after its answer are they removed here and this session written again. A kill in between leaves
   * the tabs in this window's session, or in both: the next start keeps one of them (Rust, `plan_startup`). The
   * backups and a large tab's journal are files named by the tab id in the one backup folder, and the open large
   * file belongs to the process, so nothing of that is copied or closed.
   */
  moveTabs(tabs: Tab[], target: MoveTarget, activate: boolean): Promise<boolean> {
    tabs = tabs.filter((t) => this.tabs.includes(t) && this.canMove(t));
    if (!tabs.length || this.closing || this.closed || !this.restored) return Promise.resolve(false);
    return this.track(this.moveTabsNow(tabs, target, activate));
  }

  private async moveTabsNow(tabs: Tab[], target: MoveTarget, activate: boolean): Promise<boolean> {
    const ids = tabs.map((t) => t.id);
    const shown = this.activeId !== null && ids.includes(this.activeId) ? this.activeId : null;
    // Before the view of a large tab goes away with the tab switch below.
    const largeView = shown !== null && this.active?.kind === "large" ? this.largeApi?.viewState() : undefined;
    if (this.renamingId !== null && ids.includes(this.renamingId)) this.renamingId = null;
    // The tabs stay in this window (and its session) until the other one has them, but must not change any more:
    // what was typed after they were packed would be lost. So another tab is shown meanwhile.
    let standIn: string | null = null;
    let placeholder: string | null = null;
    if (shown !== null) {
      const index = this.tabs.findIndex((t) => t.id === shown);
      const next = [...this.tabs.slice(index + 1), ...this.tabs.slice(0, index).reverse()].find((t) => !ids.includes(t.id) && !this.isMoving(t.id));
      if (next) this.activate(next.id);
      else {
        this.newUntitled();
        placeholder = this.activeId;
      }
      standIn = this.activeId;
    }
    this.movingIds = [...this.movingIds, ...ids];
    const stay = (why: string) => {
      this.movingIds = this.movingIds.filter((id) => !ids.includes(id));
      // Back to the tab, unless the user went on to another one meanwhile.
      if (shown !== null && this.activeId === standIn && this.tabs.some((t) => t.id === shown)) this.activate(shown);
      const spare = this.tabs.find((t) => t.id === placeholder);
      if (spare && this.untouched(spare) && this.tabs.length > 1) this.removeTab(spare.id);
      this.showNotice("error", `Could not move ${tabs.length === 1 ? tabs[0].title : `${tabs.length} tabs`} to the other window: ${why} Nothing was changed.`);
      return false;
    };
    try {
      // A journal that is still being applied is this window's until that is done.
      const patience = Date.now() + 30_000;
      while (tabs.some((t) => t.journal === "restoring" || this.savingTabs.has(t.id))) {
        if (Date.now() > patience) return stay("it is still being saved, or unsaved changes of the last session are being restored.");
        await sleep(50);
      }
      // Everything unsaved is on disk under the tabs' ids before another window is told about them.
      if (!(await this.saveSessionChecked())) return stay("the session could not be saved.");
      const gone = tabs.find((t) => !this.tabs.includes(t));
      if (gone) return stay(`${gone.title} was closed.`);
      const transfer: Transfer = {
        version: 1,
        from: windowLabel,
        activate,
        tabs: tabs.map((t) => this.packTab(t, t.id === shown ? largeView : undefined)),
      };
      if (!(await api.tabMove(target, JSON.stringify(transfer), activate))) return stay("the other window did not take it.");
    } catch (e) {
      return stay(e instanceof Error ? e.message : String(e));
    }
    // The other window has the tabs in its session: they leave this one, with their files as they are.
    this.movingIds = this.movingIds.filter((id) => !ids.includes(id));
    for (const id of ids) this.removeTab(id, { moved: true });
    const spare = this.tabs.find((t) => t.id === placeholder);
    if (!isMainWindow && (this.tabs.length === 0 || (this.tabs.length === 1 && spare && this.untouched(spare)))) {
      // The last tab of a window that is not the main one went away: so does the window.
      await this.closeWindow();
      return true;
    }
    await this.saveSession();
    return true;
  }

  private packTab(tab: Tab, largeView?: LargeViewState): MovedTab {
    const rt = this.runtime.get(tab.id);
    const state = tab.kind === "text" ? rt?.state : null;
    if (tab.kind === "text" && !state) throw new Error(`${tab.title} has no text.`);
    return {
      tab: $state.snapshot(tab),
      grammarLanguage: this.grammarLanguages.get(tab.id),
      editor: state ? serializeEditorState(state) : undefined,
      saved: state && rt && !this.isSaved(rt, state.doc) ? rt.saved.toString() : undefined,
      scrollTop: rt?.scrollTop ?? 0,
      metaDirty: rt?.metaDirty ?? false,
      gone: rt?.gone,
      bytesConfirmed: rt?.bytesConfirmed,
      diskSeen: rt?.diskSeen,
      diskIgnored: rt?.diskIgnored,
      largeView,
    };
  }

  /** The editor state of a text tab that came from another window. */
  private unpackState(moved: MovedTab): EditorState {
    const readOnlyDoc = this.isReadOnly(moved.tab);
    try {
      return this.newState("", readOnlyDoc, moved.editor);
    } catch (e) {
      // The undo history did not survive the trip. The text and the cursor matter more: they come without it.
      console.error("Could not restore the undo history of a moved tab", e);
      const json = moved.editor as { doc?: unknown; selection?: { main?: number; ranges?: { head?: number }[] } };
      if (typeof json?.doc !== "string") throw e;
      const state = this.newState(json.doc, readOnlyDoc);
      const head = json.selection?.ranges?.[json.selection.main ?? 0]?.head;
      return typeof head === "number" ? state.update({ selection: EditorSelection.cursor(Math.min(head, state.doc.length)) }).state : state;
    }
  }

  /** Adds tabs that another window hands over, at the end of the tab bar. Returns the ids of those added. */
  private adoptTabs(transfer: Transfer): string[] {
    const before = this.active;
    // Like opening a file: an untouched empty tab makes way.
    const replace = before && this.untouched(before) ? before.id : null;
    const adopted: string[] = [];
    for (const moved of transfer.tabs) {
      // The same tab twice would be two writers of one backup: what is here stays.
      if (this.tabs.some((t) => t.id === moved.tab.id)) continue;
      const rt: Runtime = {
        state: null,
        saved: Text.empty,
        metaDirty: moved.metaDirty,
        gone: moved.gone,
        scrollTop: moved.scrollTop,
        version: 0,
        // This window writes the backup (a large tab: the journal) itself, with the session that names it.
        backedUp: -1,
        bytesConfirmed: moved.bytesConfirmed,
        diskSeen: moved.diskSeen,
        diskIgnored: moved.diskIgnored,
      };
      if (moved.tab.kind === "text") {
        rt.state = this.unpackState(moved);
        rt.saved = moved.saved === undefined ? rt.state.doc : Text.of(moved.saved.split("\n"));
      }
      if (moved.grammarLanguage) this.grammarLanguages.set(moved.tab.id, moved.grammarLanguage);
      if (moved.largeView) this.largeSeeds.set(moved.tab.id, moved.largeView);
      this.runtime.set(moved.tab.id, rt);
      this.tabs.push(moved.tab);
      const tab = this.tabs[this.tabs.length - 1];
      if (tab.kind === "text") void this.loadLanguage(tab);
      adopted.push(tab.id);
    }
    if (adopted.length && (transfer.activate || replace !== null)) this.activate(adopted[0]);
    if (adopted.length && replace !== null) this.removeTab(replace);
    return adopted;
  }

  /** The hand-overs that were waiting when this window came up. */
  private async takeOffers() {
    for (const id of await api.tabsOffered()) await this.takeOffer(id);
  }

  /** What other windows asked of this one before its page listened to them: tabs handed over, a file to show. */
  async catchUp() {
    try {
      await this.takeOffers();
      await this.showRequestedPath();
    } catch (e) {
      console.error(e);
    }
  }

  /** Another window hands tabs to this one (the "tab-incoming" event, or `takeOffers` at the start). */
  takeOffer(id: number): Promise<void> {
    return this.track(this.takeOfferNow(id));
  }

  private async takeOfferNow(id: number) {
    if (this.closing || this.closed) {
      // Refused: the other window keeps its tabs.
      await api.tabDone(id, false).catch((e) => console.error(e));
      return;
    }
    let ok = false;
    let adopted: string[] = [];
    try {
      const payload = await api.tabTake(id);
      // The other window gave up waiting and keeps its tabs.
      if (payload === null) return;
      adopted = this.adoptTabs(JSON.parse(payload) as Transfer);
      // Only tabs that are in this window's session on disk may be dropped by the window they come from.
      ok = await this.saveSessionChecked();
    } catch (e) {
      console.error("Could not take tabs from another window", e);
    }
    if (!ok) for (const tabId of adopted) this.removeTab(tabId, { moved: true, keepWindow: true });
    try {
      await api.tabDone(id, ok);
    } catch (e) {
      console.error(e);
    }
  }

  /** Closes this window (never the main one) for good; Rust removes its session file. */
  private async closeWindow() {
    if (isMainWindow || this.closed) return;
    // No session write of this window may follow: it would bring the file back, with tabs that live elsewhere now.
    this.closed = true;
    clearTimeout(this.sessionTimer);
    clearTimeout(this.retryTimer);
    await this.sessionChain;
    try {
      await api.windowClose();
    } catch (e) {
      this.closed = false;
      this.closing = false;
      this.showNotice("error", `Could not close the window: ${e instanceof Error ? e.message : e}`);
    }
  }

  /**
   * The user closes this window (not the main one): its tabs go back to the main window, at the end of its tab bar,
   * with their unsaved text. Nothing is asked and nothing is closed. Only then does the window go away; if the main
   * window does not take the tabs, this one stays as it is.
   */
  async closeToMain() {
    if (isMainWindow || this.closing || this.closed) return;
    this.closing = true;
    await this.movesSettled();
    // An untouched empty tab, the settings page and compare views are nothing to keep.
    const tabs = this.tabs.filter((t) => this.canMove(t) && !this.untouched(t));
    if (tabs.length && !(await this.track(this.moveTabsNow(tabs, { kind: "window", label: MAIN_WINDOW }, false)))) {
      this.closing = false;
      return;
    }
    await this.closeWindow();
  }

  /**
   * Kladde is closing (`quit`), or installs an update: everything this window has is written now. On `quit` no
   * tab changes windows any more.
   */
  async flush(quit: boolean) {
    if (quit) this.closing = true;
    await this.movesSettled();
    await this.saveSession();
  }

  private async restoreTab(saved: SessionTab) {
    if (saved.kind === "compare" || saved.kind === "settings") return;
    if (saved.kind === "large" && saved.path) {
      if (!(await api.statFile(saved.path)).exists) {
        // The journal only describes edits on top of the file, so it is kept with the tab until the file is back
        // (renamed, a drive that is not connected yet, a save that was killed): `retryMissing`. A tab without a
        // journal has nothing to keep.
        if (saved.hasBackup || (await api.largeJournalExists(saved.id))) {
          const tab = this.textTab({
            id: saved.id,
            kind: "large",
            path: saved.path,
            title: basename(saved.path),
            encoding: saved.encoding,
            bom: saved.bom,
            eol: saved.eol,
            dirty: true,
            journal: "missing",
          });
          // The runtime entry makes `writeSession` keep naming the tab, so the journal is not pruned. Nothing
          // writes a journal for it: that needs a `largeId`.
          this.runtime.set(tab.id, { state: null, saved: Text.empty, metaDirty: false, scrollTop: 0, version: 0, backedUp: -1 });
          this.tabs.push(tab);
        }
        return;
      }
      await this.openLarge(saved.path, saved.id);
      const tab = this.tabs.find((t) => t.id === saved.id);
      if (tab) {
        // Applied in the background: it waits for the line index, which takes a while for huge files.
        // Asked for every large tab, not only those marked `hasBackup`: a crash right after the journal
        // was written can leave an older session file, and a journal must never be pruned unseen.
        tab.dirty = saved.hasBackup;
        // Edits that come back from the journal stay editable (see restoreLargeJournal); an unedited tab is read-only again.
        tab.unlocked = saved.hasBackup && (tab.binary || tab.lossy);
        tab.journal = "restoring";
        void this.restoreLargeJournal(tab);
      }
      return;
    }
    if ((saved.kind === "image" || saved.kind === "document") && saved.path) {
      const stat = await api.statFile(saved.path);
      if (stat.exists) {
        this.tabs.push(this.textTab({ ...saved, kind: saved.kind, mtime: stat.mtime, size: stat.size }));
        // A document's scroll position comes back with the tab; it is only rendered once the tab is shown.
        const scrollTop = saved.kind === "document" ? (saved.scrollTop ?? 0) : 0;
        this.runtime.set(saved.id, { state: null, saved: Text.empty, metaDirty: false, scrollTop, version: 0, backedUp: -1 });
      }
      return;
    }

    // The session is written before the backups (see writeSession), so a crash in between leaves a tab
    // that names a backup which is not there: a file tab then opens as it is on disk (its newest edit never
    // reached the disk), an untitled tab has nothing to show. Neither is an error.
    const backup = saved.hasBackup ? await api.backupRead(saved.id) : null;
    let disk: FileContent | null = null;
    let archiveEntry = saved.path ? (saved.archiveEntry ?? null) : null;
    let unreadable = false;
    if (saved.path && archiveEntry !== null) {
      try {
        const opened = await api.mdzOpen(saved.path, archiveEntry, this.archiveLimit);
        if (backup === null || opened.entry === archiveEntry) {
          disk = archiveContent(opened);
          archiveEntry = opened.entry;
        } else {
          // The archive has another document now. The unsaved text belongs to the old one and must never replace it:
          // the tab keeps its name, and a save puts it beside what is there.
          disk = { ...archiveContent(opened), text: "" };
        }
        this.imagesFor(saved.id).clear(opened.images);
      } catch (e) {
        const { kind, message } = archiveFailure(e);
        if (kind !== "missing") {
          unreadable = true;
          this.showNotice(
            "error",
            `Could not open ${saved.path}: ${message}${backup === null ? "" : " Your unsaved text is still in the tab; use Save As to keep it."}`,
          );
        }
      }
    } else if (saved.path && (await api.statFile(saved.path)).exists) {
      disk = await api.readFile(saved.path, backup !== null ? saved.encoding : undefined);
    }
    const text = backup ?? disk?.text;
    if (text === undefined) return;

    const tab = disk ? this.createText(saved.path!, disk, saved.id) : this.textTab({ id: saved.id, title: saved.title });
    if (saved.path && !disk) Object.assign(tab, { path: saved.path, binary: saved.binary ?? false, lossy: saved.lossy ?? false });
    tab.archiveEntry = archiveEntry;
    tab.language = saved.language;
    tab.languageChosen = saved.languageChosen ?? false;
    tab.markdownSource = saved.markdownSource ?? false;
    tab.preview = saved.preview;
    if (saved.grammarLanguage) this.grammarLanguages.set(tab.id, saved.grammarLanguage);
    if (backup !== null) Object.assign(tab, { encoding: saved.encoding, bom: saved.bom, eol: saved.eol });

    let state = this.newState(text);
    const cursor = Math.min(saved.cursor, state.doc.length);
    state = state.update({ selection: EditorSelection.cursor(cursor) }).state;
    const savedDoc = disk ? Text.of(disk.text.split("\n")) : Text.empty;
    const rt: Runtime = { state, saved: savedDoc, metaDirty: false, scrollTop: saved.scrollTop, version: 0, backedUp: -1 };
    if (backup !== null) {
      rt.metaDirty = !!disk && (disk.encoding !== saved.encoding || disk.bom !== saved.bom || disk.eol !== saved.eol);
      tab.dirty = rt.metaDirty || !this.isSaved(rt, state.doc);
      // Already on disk as a backup; only rewrite it after the next edit.
      rt.backedUp = rt.version;
    }
    if (saved.path && !disk) {
      tab.external = unreadable ? null : "deleted";
      tab.dirty = true;
      rt.metaDirty = true;
    }
    // A binary or lossy file comes back read-only, unless it has edits: those are only worth restoring if the
    // user can still save them.
    tab.unlocked = tab.dirty && (tab.binary || tab.lossy);
    this.runtime.set(tab.id, rt);
    this.applyReadOnly(tab);
    this.tabs.push(tab);
    void this.loadLanguage(tab);
  }
}

export const workspace = new Workspace();
