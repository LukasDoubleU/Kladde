// Typed wrappers around the Rust commands in src-tauri/src/lib.rs.
import { Channel, invoke } from "@tauri-apps/api/core";

export type Eol = "CRLF" | "LF" | "CR";

export interface FileContent {
  text: string;
  encoding: string;
  bom: boolean;
  eol: Eol;
  mtime: number;
  size: number;
  binary: boolean;
  lossy: boolean;
  /** More than one kind of line ending: a save of edits writes `eol` everywhere. */
  mixedEol: boolean;
}

export interface FileStat {
  exists: boolean;
  isFile: boolean;
  mtime: number;
  size: number;
}

/** The state of a file on disk, to tell whether another program changed it. */
export interface Seen {
  mtime: number;
  size: number;
}

/** The main document of an MDZip archive (`.mdz`), as `mdzOpen` reads it. */
export interface MdzOpened extends Seen {
  /** Its name in the archive. */
  entry: string;
  text: string;
  bom: boolean;
  eol: Eol;
  mixedEol: boolean;
  /** The archive is a collection of documents; only the main one is shown. */
  project: boolean;
  /** The images in the archive. */
  images: string[];
  /** The number of files besides the document and the manifest. */
  others: number;
  warnings: string[];
}

/** A document as it goes into an archive (always UTF-8). */
export interface MdzDocument {
  entry: string;
  text: string;
  bom: boolean;
  eol: Eol;
}

export interface MdzWritten {
  /** The archive the write started from: not the one the tab knew when another program was faster. */
  before: Seen | null;
  after: Seen;
  /** The main document of the archive, which can be another one than the one that was written. */
  entryPoint: string;
  images: string[];
}

/** Why an archive command failed (`mdz::Failure`); every `mdz…` call below rejects with this. */
export interface MdzFailure {
  kind: "missing" | "changed" | "exists" | "refused" | "io";
  message: string;
}

/** Why `readDocument` failed: too large, held by another program for the moment (Word saving), gone, or other. */
export interface DocumentReadError {
  kind: "tooLarge" | "busy" | "notFound" | "io";
  message: string;
  /** The file's size for `tooLarge`. */
  size: number;
}

export interface BackupVersion {
  /** 1 is the newest older version. */
  n: number;
  mtime: number;
  size: number;
}

export interface LargeOpened {
  id: number;
  size: number;
  encoding: string;
  bom: boolean;
  /** Line ending of new lines: the one the file uses most. */
  eol: "CRLF" | "LF";
  mtime: number;
  /** The start of the file has NUL bytes: probably not text. */
  binary: boolean;
  /** The start of the file is not valid in its encoding. */
  lossy: boolean;
}

export interface LargeLine {
  text: string;
  truncated: boolean;
}

export interface LargeMatch {
  line: number;
  col: number;
  len: number;
}

export interface LargeInfo {
  lines: number;
  done: boolean;
  /** Size of the document, with edits. */
  size: number;
  dirty: boolean;
}

/** Line and column (UTF-16 code units of the decoded line), both 0-based. */
export interface LargePos {
  line: number;
  col: number;
}

export interface LargeChange {
  from: LargePos;
  to: LargePos;
  /** With LF line breaks; inserted with the file's line ending. */
  text: string;
}

/** Typing and deleting in a row are undone together; "other" is always its own undo step. */
export type LargeEditKind = "type" | "deleteBackward" | "deleteForward" | "other";

export interface LargeEdited {
  lines: number;
  size: number;
  dirty: boolean;
  canUndo: boolean;
  canRedo: boolean;
  /** Undo/redo: where the caret goes. */
  caret: LargePos | null;
}

export interface LargeRestored {
  /** "conflict": the file changed since the edits were made, nothing was applied. */
  status: "applied" | "conflict" | "missing";
  lines: number;
  size: number;
  dirty: boolean;
}

export interface LargeSearchResult {
  found: LargeMatch | null;
  /** A newer search or a cancel request stopped it. */
  cancelled: boolean;
}

export interface LargeRefresh {
  size: number;
  mtime: number;
  /** Not just appended to: the file has to be reopened. */
  changed: boolean;
}

export interface IntegrationGroup {
  id: string;
  label: string;
  extensions: string[];
}

export interface IntegrationStatus {
  /** Anything of Kladde is registered with Windows (file types or the context menu entry). */
  present: boolean;
  /** Registered for this exe and the current extension list; false means it needs a refresh. */
  current: boolean;
  /** Ids of the registered file type groups. */
  groups: string[];
  contextMenu: boolean;
  /** Show the start-up offer: nothing registered yet and not dismissed. */
  offer: boolean;
  available: IntegrationGroup[];
}

export interface UpdateInfo {
  version: string;
  /** Release notes from the update manifest, if it has any. */
  notes: string | null;
  /** A portable exe cannot be updated in place: it is offered the download page instead. */
  portable: boolean;
}

export interface UpdateStatus {
  /** Unix seconds of the last completed check; null when there was none. */
  lastCheck: number | null;
  /** Seconds between the automatic checks of a running app. */
  periodSecs: number;
}

export type UpdateProgress =
  | { event: "downloading"; downloaded: number; total: number | null }
  | { event: "installing" };

/** The local LanguageTool that Kladde downloads and runs itself. */
export interface LocalLanguageTool {
  installed: boolean;
  /** LanguageTool's version and the Java runtime's, as pinned in the app. */
  version: string;
  javaVersion: string;
  /** Bytes on disk. */
  size: number;
  running: boolean;
  installing: boolean;
}

export type LocalInstallProgress =
  /** Bytes of both downloads together. */
  | { event: "downloading"; downloaded: number; total: number }
  | { event: "extracting"; done: number; total: number };

/** Why the download or installation failed; "cancelled" is the user's own doing. */
export interface LocalInstallError {
  kind: "cancelled" | "network" | "hash" | "disk" | "other";
  message: string;
}

/** Where a tab goes that leaves its window (`tabMove`). */
export type MoveTarget =
  /** A window that exists. */
  | { kind: "window"; label: string }
  /** A new window where the tab was dropped (physical screen pixels). */
  | { kind: "newAt"; x: number; y: number }
  /** A new window next to this one. */
  | { kind: "newOffset" };

/** Where a dragged tab was let go (`dropTarget`). */
export type DropTarget = { kind: "window"; label: string } | { kind: "outside"; x: number; y: number };

/** Test hook of `dropTarget`: honored only with an isolated profile, which never looks at the real pointer. */
export interface DropHint {
  label?: string;
  x?: number;
  y?: number;
}

/** A file this window has open (`text`: in a tab that can write it). */
export interface OpenPath {
  path: string;
  text: boolean;
}

export const api = {
  /** Shows and focuses this window (a test instance stays in the background). */
  showWindow: () => invoke<void>("show_window"),
  initialPaths: () => invoke<string[]>("initial_paths"),
  readFile: (path: string, encoding?: string) => invoke<FileContent>("read_file", { path, encoding }),
  writeFile: (path: string, text: string, encoding: string, bom: boolean, eol: Eol) =>
    invoke<number>("write_file", { path, text, encoding, bom, eol }),
  writeBinary: (path: string, base64: string) => invoke<void>("write_binary", { path, base64 }),
  /** Opens the main document of an `.mdz`, or `entry` if that is still in it; `limit` is the largest document in bytes. */
  mdzOpen: (path: string, entry: string | null, limit: number) => invoke<MdzOpened>("mdz_open", { path, entry, limit }),
  /** The images behind the links of a document, in the form that `parseAssets` reads (archive-images.ts). */
  mdzAssets: (path: string, document: string, links: string[]) => invoke<ArrayBuffer>("mdz_assets", { path, document, links }),
  /** Saves the document into its archive; everything else in it stays. Refuses a state that is not in `expected` (empty: any). */
  mdzSave: (path: string, document: MdzDocument, expected: Seen[]) => invoke<MdzWritten>("mdz_save", { path, document, expected }),
  /** Writes a copy of the archive `path`, with the document replaced, to `target`. */
  mdzSaveAs: (path: string, target: string, document: MdzDocument) => invoke<MdzWritten>("mdz_save_as", { path, target, document }),
  /** Creates an archive with images from the disk; without `replace` it never replaces a file. */
  mdzCreate: (path: string, document: MdzDocument, images: { name: string; file: string }[], replace: boolean) =>
    invoke<MdzWritten>("mdz_create", { path, document, images, replace }),
  /** Adds an image to the archive at once and says how the document links to it. */
  mdzAddImage: (path: string, document: string, name: string, base64: string) =>
    invoke<MdzWritten & { name: string; link: string }>("mdz_add_image", { path, document, name, base64 }),
  /** The images that neither the files of the archive nor `texts` mention. */
  mdzUnusedImages: (path: string, texts: string[]) => invoke<string[]>("mdz_unused_images", { path, texts }),
  mdzRemoveUnused: (path: string, images: string[], texts: string[]) =>
    invoke<[MdzWritten, string[]]>("mdz_remove_unused", { path, images, texts }),
  /** Writes the files of the archive into a new folder inside `folder`. */
  mdzExtract: (path: string, folder: string) =>
    invoke<{ folder: string; files: number; skipped: string[] }>("mdz_extract", { path, folder }),
  /**
   * Renames a file inside its folder and returns the new path. Rust refuses a name that is taken (it never
   * replaces anything) and a name Windows does not allow; `largeIds` are the open large files of the path.
   */
  renameFile: (path: string, newName: string, largeIds: number[]) =>
    invoke<string>("rename_file", { path, newName, largeIds }),
  /** The raw bytes of a document (up to 50 MB) as an ArrayBuffer; rejects with a `DocumentReadError`. */
  readDocument: (path: string) => invoke<ArrayBuffer>("read_document", { path }),
  /** Opens a document in the program Windows associates with it (only the types the viewer shows). */
  openInDefaultApp: (path: string) => invoke<void>("open_in_default_app", { path }),
  /** Moves a file to the Recycle Bin (never a permanent delete; rejects with the reason when that is not possible). Returns the id for `recycleRestore`. */
  recycleFile: (path: string) => invoke<number>("recycle_file", { path }),
  /** Puts a recycled file back where it was (never overwrites); returns its path. */
  recycleRestore: (id: number) => invoke<string>("recycle_restore", { id }),
  statFile: (path: string) => invoke<FileStat>("stat_file", { path }),
  statFiles: (paths: string[]) => invoke<FileStat[]>("stat_files", { paths }),
  /**
   * Finishes the saves that a killed Kladde left unfinished next to the files of the sessions (the old file renamed
   * back, the finished new one swapped in); call before restoring tabs. Rust does it once, for all windows together.
   */
  finishInterruptedSaves: () => invoke<void>("finish_interrupted_saves"),

  largeOpen: (path: string) => invoke<LargeOpened>("large_open", { path }),
  largeInfo: (id: number) => invoke<LargeInfo>("large_info", { id }),
  largeLines: (id: number, start: number, count: number) =>
    invoke<LargeLine[]>("large_lines", { id, start, count }),
  largeSearch: (
    id: number,
    query: string,
    from: { line: number; col: number },
    forward: boolean,
    inclusive: boolean,
    matchCase: boolean,
    regex: boolean,
  ) => invoke<LargeSearchResult>("large_search", { id, query, ...from, forward, inclusive, matchCase, regex }),
  largeSearchCancel: (id: number) => invoke<void>("large_search_cancel", { id }),
  largeRefresh: (id: number) => invoke<LargeRefresh>("large_refresh", { id }),
  largeClose: (id: number) => invoke<void>("large_close", { id }),
  /** Changes refer to the document before them and are one undo step. */
  largeEdit: (id: number, changes: LargeChange[], kind: LargeEditKind) =>
    invoke<LargeEdited>("large_edit", { id, changes, kind }),
  largeUndo: (id: number, redo: boolean) => invoke<LargeEdited>("large_undo", { id, redo }),
  largeText: (id: number, from: LargePos, to: LargePos) => invoke<string>("large_text", { id, from, to }),
  /** Saves (to `path` for "save as"); the returned id replaces `id`. `tab` names the journal to drop. */
  largeSave: (id: number, path: string | null, tab: string) => invoke<LargeOpened>("large_save", { id, path, tab }),
  /** Writes the hot-exit journal of the edits. */
  largeBackup: (id: number, tab: string) => invoke<void>("large_backup", { id, tab }),
  /** Whether the tab has a journal on disk (to keep a large tab whose file is missing at the restore). */
  largeJournalExists: (tab: string) => invoke<boolean>("large_journal_exists", { tab }),
  largeRestore: (id: number, tab: string, force: boolean) =>
    invoke<LargeRestored>("large_restore", { id, tab, force }),

  /** The session of this window as it was at the start (null for a window made later, and on a first start). */
  sessionLoad: () => invoke<string | null>("session_load"),
  /** Writes the session file of this window. */
  sessionSave: (json: string) => invoke<void>("session_save", { json }),
  backupWrite: (id: string, text: string) => invoke<void>("backup_write", { id, text }),
  backupRead: (id: string) => invoke<string | null>("backup_read", { id }),
  backupVersions: (id: string) => invoke<BackupVersion[]>("backup_versions", { id }),
  backupReadVersion: (id: string, n: number) => invoke<string | null>("backup_read_version", { id, n }),
  /** Says which tabs of this window need their backups from now on; before a session save writes any of them. */
  backupKeep: (keep: string[]) => invoke<void>("backup_keep", { keep }),
  /** Deletes the backups no window needs. `keep` is this window's part; Rust decides on all windows together. */
  backupPrune: (keep: string[]) => invoke<void>("backup_prune", { keep }),

  /** Says which files this window has open, so no other window opens them too. */
  windowPaths: (open: OpenPath[]) => invoke<void>("window_paths", { open }),
  /** Whether another window has the file open; with `focus` that window shows the tab and comes to the front. */
  pathElsewhere: (path: string, textOnly: boolean, focus: boolean) =>
    invoke<boolean>("path_elsewhere", { path, textOnly, focus }),
  /**
   * Hands tabs (serialized by `Workspace.moveTabs`) to another window and waits for its answer. True: that window
   * has them in its session on disk, drop them here. False: keep them.
   */
  tabMove: (target: MoveTarget, payload: string, front: boolean) => invoke<boolean>("tab_move", { target, payload, front }),
  /** The hand-overs waiting for this window (asked once at the start; later ones come as a "tab-incoming" event). */
  tabsOffered: () => invoke<number[]>("tabs_offered"),
  /** Takes the tabs of a hand-over; null when the other window gave up waiting. */
  tabTake: (id: number) => invoke<string | null>("tab_take", { id }),
  /** The answer to a hand-over: `ok` once the tabs are in this window's session on disk. */
  tabDone: (id: number, ok: boolean) => invoke<void>("tab_done", { id, ok }),
  /** Where a dragged tab was let go, as the system sees it. */
  dropTarget: (hint: DropHint | null) => invoke<DropTarget>("drop_target", { hint }),
  /** What a close request for this window (not the main one) means: the window alone, or all of Kladde. */
  windowCloseKind: () => invoke<"window" | "quit">("window_close_kind"),
  /** Closes this window (not the main one) for good: its session file goes with it. */
  windowClose: () => invoke<void>("window_close"),
  /** Main window: makes the other windows write their sessions and waits for them. `quit`: Kladde is closing. */
  windowsFlush: (quit: boolean) => invoke<void>("windows_flush", { quit }),
  flushAck: () => invoke<void>("flush_ack"),
  /** The file another window asked this one to show (after an "activate-path" event, and once at the start). */
  takeActivation: () => invoke<{ path: string; textOnly: boolean } | null>("take_activation"),
  /**
   * Tells the other windows that a config file (settings, key bindings, theme) changed. `follow`: the settings page
   * changed word wrap, spell or grammar checking, whose current state every window keeps in its session.
   */
  configChanged: (name: string, follow: { name: string; value: boolean } | null = null) =>
    invoke<void>("config_changed", { name, follow }),
  /** Runs a command in the main window, for what exists once only (the update check). */
  runInMain: (action: string) => invoke<void>("run_in_main", { action }),

  /**
   * One LanguageTool check; resolves to the response JSON, rejects with { kind, status?, retryAfter?, message }.
   * An empty `server` is the local LanguageTool, which Rust starts on the first request.
   */
  languageToolCheck: (server: string, data: string, language: string, variants: string) =>
    invoke<string>("languagetool_check", { server, data, language, variants }),

  languageToolLocalStatus: () => invoke<LocalLanguageTool>("languagetool_local_status"),
  /** Downloads and installs the local LanguageTool; rejects with a LocalInstallError. */
  languageToolLocalInstall: (onEvent: (e: LocalInstallProgress) => void) => {
    const channel = new Channel<LocalInstallProgress>();
    channel.onmessage = onEvent;
    return invoke<void>("languagetool_local_install", { onEvent: channel });
  },
  languageToolLocalCancel: () => invoke<void>("languagetool_local_cancel"),
  /** Stops the local server; it starts again with the next check. */
  languageToolLocalStop: () => invoke<void>("languagetool_local_stop"),
  languageToolLocalRemove: () => invoke<void>("languagetool_local_remove"),

  /** Test hook: true when the URL was taken by `KLADDE_OPEN_URL_LOG` instead of needing the browser (isolated profile only). */
  openUrlHook: (url: string) => invoke<boolean>("open_url_hook", { url }),

  /** Test hook: true when the document viewer is to skip its cleaning (`KLADDE_DOCUMENT_NO_CLEAN=1`, isolated profile only). */
  documentNoClean: () => invoke<boolean>("document_no_clean"),

  configRead: (name: string) => invoke<string | null>("config_read", { name }),
  configFile: (name: string, defaultContent: string) =>
    invoke<string>("config_file", { name, default: defaultContent }),
  configDir: () => invoke<string>("config_dir"),

  integrationStatus: () => invoke<IntegrationStatus>("integration_status"),
  integrationRegister: (groups: string[], contextMenu: boolean) =>
    invoke<void>("integration_register", { groups, contextMenu }),
  integrationOpenDefaultApps: () => invoke<void>("integration_open_default_apps"),
  integrationUnregister: () => invoke<void>("integration_unregister"),
  integrationDismissOffer: () => invoke<void>("integration_dismiss_offer"),

  /** manual: always ask; otherwise the check is skipped when one completed within the last hour. */
  updateCheck: (manual: boolean) => invoke<UpdateInfo | null>("update_check", { manual }),
  updateStatus: () => invoke<UpdateStatus>("update_status"),
  /** Downloads and installs; the app exits and restarts through the installer when this succeeds. */
  updateInstall: (onEvent: (e: UpdateProgress) => void) => {
    const channel = new Channel<UpdateProgress>();
    channel.onmessage = onEvent;
    return invoke<void>("update_install", { onEvent: channel });
  },
};
