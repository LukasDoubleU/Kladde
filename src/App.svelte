<script lang="ts">
  import { capturePointer } from "./lib/pointer";
  import { openSearchPanel } from "@codemirror/search";
  import { getCurrentWebview } from "@tauri-apps/api/webview";
  import { getCurrentWindow } from "@tauri-apps/api/window";
  import { revealItemInDir } from "@tauri-apps/plugin-opener";
  import { onMount, untrack } from "svelte";
  import Compare from "./components/Compare.svelte";
  import ContextMenu, { type MenuItem } from "./components/ContextMenu.svelte";
  import DefaultEditor from "./components/DefaultEditor.svelte";
  import Dialog from "./components/Dialog.svelte";
  import ImageView from "./components/ImageView.svelte";
  import KeyCapture from "./components/KeyCapture.svelte";
  import EmptyHint from "./components/EmptyHint.svelte";
  import LargeFileView from "./components/LargeFileView.svelte";
  import LargeMissing from "./components/LargeMissing.svelte";
  import Picker from "./components/Picker.svelte";
  import Preview from "./components/Preview.svelte";
  import StatusBar from "./components/StatusBar.svelte";
  import TabBar from "./components/TabBar.svelte";
  import UpdateBanner from "./components/UpdateBanner.svelte";
  import {
    allActions,
    defaultKeybindingsJson,
    handleKeydown,
    KEYBINDINGS_FILE,
    loadKeybindings,
    registerActions,
    runAction,
    setChordHintListener,
    setKeymap,
    shortcutLabel,
  } from "./lib/actions";
  import { api, type Eol } from "./lib/api";
  import { writeText } from "./lib/clipboard";
  import { editorActions } from "./lib/editor-actions";
  import { LARGE_COMMANDS } from "./lib/large-edit";
  import { integration } from "./lib/integration.svelte";
  import { keyHint } from "./lib/keyhint.svelte";
  import { keepsNativeMenu, selectedText } from "./lib/native-menu";
  import { languageNames } from "./lib/languages";
  import { dirname } from "./lib/links";
  import { defaultSettingsJson, loadSettings, settings, SETTINGS_FILE } from "./lib/settings.svelte";
  import { changeKeybinding, chooseKeymap, keyCapture } from "./lib/shortcut-editor.svelte";
  import { applyTheme, isLight, resolveFlavor, setUserTheme, THEME_FILE, userThemeTemplate } from "./lib/theme";
  import { updates } from "./lib/updates.svelte";
  import { isMainWindow, thisWindow } from "./lib/windows";
  import { basename, ENCODINGS, workspace, type Tab } from "./lib/workspace.svelte";

  const appWindow = getCurrentWindow();
  const tab = $derived(workspace.active);
  // The hint over an empty untitled tab (not over saved files, nor where the editor is hidden by the preview).
  const showHint = $derived(!!tab && tab.kind === "text" && tab.path === null && workspace.cursor.empty && tab.preview !== "only");
  const showPreview = $derived(!!tab && tab.kind === "text" && tab.preview !== "off" && workspace.previewAvailable(tab));

  let editorHost: HTMLDivElement;
  let content: HTMLDivElement;
  let splitRatio = $state(0.5);
  let imageSize: { w: number; h: number } | null = $state(null);
  /** Document tabs that have been shown: their viewer (and the engine behind it) loads on the first visit only. */
  let shownDocuments = $state<string[]>([]);
  // In the order they were first shown, not the tab order: a document's frame loses its document when the browser
  // moves it in the DOM, which a reordered tab list would do (dragging a tab).
  const shownDocumentTabs = $derived(
    shownDocuments.flatMap((id) => {
      const t = workspace.tabs.find((tab) => tab.id === id);
      return t?.kind === "document" ? [t] : [];
    }),
  );
  let dropping = $state(false);
  let systemDark = $state(window.matchMedia("(prefers-color-scheme: dark)").matches);
  let configDir = "";

  /** Reload after an external change. Edits of a large file cannot be undone like those of a text tab, so ask. */
  async function reloadFromBanner(tab: Tab) {
    if (tab.kind === "large" && tab.dirty) {
      const choice = await workspace.ask(`Reloading ${tab.title} discards your unsaved changes.`, [
        { id: "reload", label: "Reload", primary: true },
        { id: "cancel", label: "Cancel" },
      ]);
      if (choice !== "reload") return;
    }
    await workspace.reload(tab, tab.kind === "text" ? tab.encoding : undefined);
  }

  const textTab = () => workspace.active?.kind === "text";
  /** A large tab with its file open; one restored without its file (`journal === "missing"`) has no content to work on. */
  const largeTab = () => workspace.active?.kind === "large" && workspace.active.largeId !== null;
  const compareTab = () => workspace.active?.kind === "compare";
  /** Tabs whose document can be edited and saved. */
  const editableTab = () => textTab() || largeTab();

  registerActions([
    { id: "file.new", label: "New file", keys: ["Ctrl+N", "Ctrl+T"], run: () => workspace.newUntitled() },
    { id: "file.open", label: "Open file…", keys: ["Ctrl+O"], run: () => workspace.openWithDialog() },
    { id: "file.save", label: "Save", keys: ["Ctrl+S"], run: () => workspace.save(), enabled: editableTab },
    { id: "file.saveAs", label: "Save as…", keys: ["Ctrl+Shift+S"], run: () => workspace.saveAs(), enabled: editableTab },
    {
      id: "file.editAnyway",
      label: "Edit anyway (make a file that is not text editable)",
      run: () => workspace.active && workspace.editAnyway(workspace.active),
      enabled: () => !!workspace.active && workspace.isReadOnly(workspace.active),
    },
    { id: "file.saveAll", label: "Save all", keys: ["Ctrl+Alt+Shift+S"], run: () => workspace.saveAll() },
    {
      id: "file.close",
      label: "Close tab",
      keys: ["Ctrl+W", "Ctrl+F4"],
      run: () => workspace.activeId && workspace.close(workspace.activeId),
    },
    { id: "file.reopenClosed", label: "Reopen closed tab", keys: ["Ctrl+Shift+T"], run: () => workspace.reopenClosed() },
    {
      id: "file.reload",
      label: "Reload from disk",
      keys: ["F5"],
      run: async () => {
        const t = workspace.active;
        if (!t) return;
        if (t.journal === "missing") {
          await workspace.retryMissing(t);
          return;
        }
        if (t.dirty) {
          const choice = await workspace.ask(`Reloading ${t.title} discards your unsaved changes.`, [
            { id: "reload", label: "Reload", primary: true },
            { id: "cancel", label: "Cancel" },
          ]);
          if (choice !== "reload") return;
        }
        await workspace.reload(t, t.kind === "text" ? t.encoding : undefined);
      },
      enabled: () => !!workspace.active?.path,
    },
    {
      id: "file.copyPath",
      label: "Copy full path",
      run: () => writeText(workspace.active!.path!),
      enabled: () => !!workspace.active?.path,
    },
    {
      id: "file.reveal",
      label: "Reveal in Explorer",
      keys: ["Alt+Shift+W"],
      run: () => revealItemInDir(workspace.active!.path!),
      enabled: () => !!workspace.active?.path,
    },
    // The tab's title turns into a text field (TabBar); the file is renamed inside its folder, never over another.
    {
      id: "file.rename",
      label: "Rename file",
      keys: ["F2"],
      run: () => workspace.startRename(),
      enabled: () => workspace.canRename(),
    },
    // Only ever the Recycle Bin, never a permanent delete; the notice offers Restore (workspace.recycleTab).
    {
      id: "file.recycle",
      label: "Move to Recycle Bin",
      keys: ["Ctrl+Shift+Delete"],
      run: () => workspace.recycleTab(),
      enabled: () => workspace.canRecycle(),
    },
    // A window of its own for the tab; dragging a tab out of the tab bar does the same. No default key.
    {
      id: "tab.moveToNewWindow",
      label: "Move tab to new window",
      run: () => workspace.moveToNewWindow(),
      enabled: () => workspace.canMoveToNewWindow(),
    },
    { id: "tab.next", label: "Next tab", keys: ["Ctrl+Tab", "Ctrl+PageDown"], run: () => workspace.cycle(1) },
    { id: "tab.previous", label: "Previous tab", keys: ["Ctrl+Shift+Tab", "Ctrl+PageUp"], run: () => workspace.cycle(-1) },
    // Also on the mouse's back/forward buttons.
    { id: "tab.back", label: "Go back to the previous tab", keys: ["Alt+Left"], run: () => workspace.navigate(-1) },
    { id: "tab.forward", label: "Go forward to the next tab", keys: ["Alt+Right"], run: () => workspace.navigate(1) },
    { id: "view.commandPalette", label: "Show all commands", keys: ["Ctrl+Shift+P", "F1", "Ctrl+Shift+A", "Ctrl+3"], run: commandPalette },
    {
      id: "view.togglePreview",
      label: "Toggle Markdown preview",
      keys: ["Ctrl+Shift+V"],
      run: () => workspace.togglePreview(),
      enabled: textTab,
    },
    {
      id: "view.toggleLivePreview",
      label: "Toggle Live Preview (Markdown)",
      keys: ["Ctrl+E"],
      run: () => workspace.toggleLivePreview(),
      enabled: textTab,
    },
    { id: "view.toggleWrap", label: "Toggle word wrap", keys: ["Alt+Z"], run: () => workspace.toggleWrap() },
    { id: "view.toggleSpellCheck", label: "Toggle spell checking", run: () => workspace.toggleSpellCheck() },
    {
      id: "view.toggleGrammarCheck",
      label: "Toggle grammar checking (LanguageTool)",
      run: () => workspace.toggleGrammarCheck(),
      enabled: textTab,
    },
    { id: "view.setGrammarLanguage", label: "Set grammar checking language…", run: () => workspace.setGrammarLanguage(), enabled: textTab },
    { id: "grammar.downloadLocal", label: "Download local LanguageTool", run: () => workspace.downloadLocalLanguageTool() },
    { id: "grammar.removeLocal", label: "Remove local LanguageTool", run: () => workspace.removeLocalLanguageTool() },
    {
      id: "format.document",
      label: "Format document or selection",
      keys: ["Shift+Alt+F"],
      run: () => workspace.format(),
      enabled: textTab,
    },
    { id: "format.json", label: "Format JSON", run: () => workspace.formatJson(), enabled: textTab },
    { id: "format.jsonMinify", label: "Minify JSON", run: () => workspace.formatJson(true), enabled: textTab },
    { id: "view.zoomIn", label: "Zoom in", keys: ["Ctrl+Plus", "Ctrl+="], run: () => workspace.zoom(1) },
    { id: "view.zoomOut", label: "Zoom out", keys: ["Ctrl+Minus"], run: () => workspace.zoom(-1) },
    { id: "view.zoomReset", label: "Reset zoom", keys: ["Ctrl+0"], run: () => workspace.zoom(null) },
    { id: "edit.gotoLine", label: "Go to line…", keys: ["Ctrl+G"], run: () => workspace.gotoLine() },
    // Ctrl+click on a link does the same; no default key.
    { id: "edit.openLink", label: "Open link at cursor", run: () => workspace.openLinkAtCursor(), enabled: textTab },
    // CodeMirror's editing commands (delete line, move line, comment, …), see editor-actions.ts. Some of
    // them also work in the large file view, under the same ids and keys.
    ...editorActions(() => workspace.view, textTab).map((action) =>
      LARGE_COMMANDS.has(action.id)
        ? {
            ...action,
            run: () => (largeTab() ? workspace.largeApi?.run(action.id) : action.run()),
            enabled: editableTab,
          }
        : action,
    ),
    {
      id: "edit.replace",
      label: "Find and replace",
      keys: ["Ctrl+H"],
      run: () => {
        if (largeTab()) workspace.largeApi?.focusSearch();
        else if (workspace.active?.kind === "text" && workspace.view) openSearchPanel(workspace.view);
      },
    },
    {
      id: "file.openLargeInEditor",
      label: "Open large file in the editor",
      run: () => workspace.openLargeInEditor(),
      enabled: largeTab,
    },
    {
      id: "document.openAsText",
      label: "Open as text",
      run: () => workspace.openAsText(),
      enabled: () => workspace.canOpenAsText(),
    },
    // Notes with their images in one file (.mdz).
    {
      id: "mdz.convert",
      label: "Convert to MDZip (embed linked images)",
      run: () => workspace.convertToArchive(),
      enabled: () => workspace.canConvert(),
    },
    {
      id: "mdz.extract",
      label: "Extract MDZip to folder…",
      run: () => workspace.extractArchive(),
      enabled: () => workspace.isArchive(),
    },
    {
      id: "mdz.removeUnusedImages",
      label: "Remove unused images from archive…",
      run: () => workspace.removeUnusedImages(),
      enabled: () => workspace.isArchive(),
    },
    { id: "compare.with", label: "Compare with…", run: () => workspace.compareWith(), enabled: textTab },
    {
      id: "compare.withDisk",
      label: "Compare with file on disk",
      run: () => workspace.compareWithDisk(),
      enabled: () => workspace.active?.kind === "text" && !!workspace.active.path,
    },
    { id: "compare.next", label: "Compare: next change", keys: ["F7"], run: () => workspace.compareStep(1), enabled: compareTab },
    {
      id: "compare.previous",
      label: "Compare: previous change",
      keys: ["Shift+F7"],
      run: () => workspace.compareStep(-1),
      enabled: compareTab,
    },
    {
      id: "compare.toggleWhitespace",
      label: "Compare: toggle ignoring whitespace",
      run: () => (workspace.compareOptions.ignoreWhitespace = !workspace.compareOptions.ignoreWhitespace),
      enabled: compareTab,
    },
    {
      id: "compare.toggleCase",
      label: "Compare: toggle ignoring case",
      run: () => (workspace.compareOptions.ignoreCase = !workspace.compareOptions.ignoreCase),
      enabled: compareTab,
    },
    { id: "language.select", label: "Change language mode…", run: selectLanguage, enabled: textTab },
    { id: "encoding.select", label: "Change encoding…", run: selectEncoding, enabled: textTab },
    { id: "eol.select", label: "Change line endings…", run: selectEol, enabled: textTab },
    {
      id: "file.restoreBackup",
      label: "Restore an older backup of this tab…",
      run: () => workspace.restoreBackupVersion(),
      enabled: textTab,
    },
    {
      id: "integration.setDefault",
      label: "Set Kladde as default editor…",
      run: () => integration.openSetup(),
    },
    {
      id: "integration.contextMenu",
      label: "Toggle “Edit with Kladde” in the Explorer context menu",
      run: () => integration.toggleContextMenu(),
    },
    {
      id: "integration.remove",
      label: "Remove Kladde from Windows file associations",
      run: () => integration.remove(),
    },
    // The update banner is the main window's: another window sends the command there.
    { id: "update.check", label: "Check for updates", run: () => (isMainWindow ? updates.check(true) : api.runInMain("update.check")) },
    { id: "settings.show", label: "Settings", keys: ["Ctrl+Alt+S"], run: () => workspace.showSettings() },
    {
      id: "settings.open",
      label: "Open settings (settings.json)",
      run: async () => workspace.openPath(await api.configFile(SETTINGS_FILE, defaultSettingsJson())),
    },
    {
      id: "theme.openCustom",
      label: "Open custom theme (theme.css)",
      run: async () => workspace.openPath(await api.configFile(THEME_FILE, userThemeTemplate())),
    },
    {
      id: "keybindings.open",
      label: "Open keyboard shortcuts (keybindings.json)",
      run: async () => workspace.openPath(await api.configFile(KEYBINDINGS_FILE, defaultKeybindingsJson())),
    },
    { id: "keybindings.change", label: "Change keyboard shortcut…", run: changeKeybinding },
    { id: "keybindings.preset", label: "Choose keyboard shortcut preset (Notepad++, VS Code)…", run: chooseKeymap },
  ]);

  async function commandPalette() {
    const items = allActions()
      .filter((a) => a.id !== "view.commandPalette")
      .map((a) => ({ id: a.id, label: a.label, detail: shortcutLabel(a.id) }))
      .sort((a, b) => a.label.localeCompare(b.label));
    const picked = await workspace.pick({ placeholder: "Type a command", items });
    if (picked && typeof picked !== "string") runAction(picked.id);
  }

  async function selectLanguage() {
    const t = workspace.active;
    if (!t) return;
    const items = [
      { id: "", label: "Plain Text" },
      ...languageNames().map((name) => ({ id: name, label: name, detail: name === t.language ? "current" : "" })),
    ];
    const picked = await workspace.pick({ placeholder: "Select language mode", items });
    if (picked && typeof picked !== "string") workspace.chooseLanguage(t, picked.id || null);
  }

  async function selectEncoding() {
    const t = workspace.active;
    if (!t || workspace.refuseEncoding(t)) return;
    const how = await workspace.pick({
      placeholder: "Change encoding",
      items: [
        { id: "reopen", label: "Reopen with encoding…", detail: "decode the file differently" },
        { id: "convert", label: "Save with encoding…", detail: "convert on next save" },
      ],
    });
    if (!how || typeof how === "string") return;
    const current = t.encoding === "UTF-8" && t.bom ? "UTF-8 BOM" : t.encoding;
    const items = ENCODINGS.map((e) => ({ ...e, detail: e.id === current ? "current" : (e.detail ?? "") }));
    const picked = await workspace.pick({ placeholder: "Select encoding", items });
    if (!picked || typeof picked === "string") return;
    if (how.id === "reopen") await workspace.reopenWithEncoding(t, picked.id);
    else workspace.convertEncoding(t, picked.id);
  }

  async function selectEol() {
    const t = workspace.active;
    if (!t) return;
    const items = [
      { id: "CRLF", label: "CRLF", detail: "Windows" },
      { id: "LF", label: "LF", detail: "Unix, macOS" },
      { id: "CR", label: "CR", detail: "classic Mac" },
    ].map((e) => ({ ...e, detail: e.id === t.eol ? `${e.detail} · current` : e.detail }));
    const picked = await workspace.pick({ placeholder: "Select line endings", items });
    if (picked && typeof picked !== "string") workspace.setEol(t, picked.id as Eol);
  }

  async function loadUserTheme() {
    setUserTheme(await api.configRead(THEME_FILE));
  }

  async function reloadConfig(path: string) {
    if (!configDir || dirname(path).toLowerCase() !== configDir.toLowerCase()) return;
    const name = basename(path);
    if (name === SETTINGS_FILE) {
      const error = await loadSettings();
      workspace.showNotice(error ? "error" : "info", error ?? "Settings applied.");
    } else if (name === THEME_FILE) {
      await loadUserTheme();
      workspace.showNotice("info", "Custom theme applied.");
    } else if (name === KEYBINDINGS_FILE) {
      const error = await loadKeybindings();
      workspace.showNotice(error ? "error" : "info", error ?? "Keyboard shortcuts applied.");
    } else return;
    void api.configChanged(name).catch((e) => console.error(e));
  }

  /** Another window changed a config file: it applies here too, without a word. */
  async function configChangedElsewhere(change: { name: string; follow: { name: string; value: boolean } | null }) {
    if (change.name === SETTINGS_FILE) await loadSettings();
    else if (change.name === THEME_FILE) await loadUserTheme();
    else if (change.name === KEYBINDINGS_FILE) await loadKeybindings();
    if (change.follow) workspace.followFromOtherWindow(change.follow.name, change.follow.value);
  }

  /**
   * The window is asked to close (title bar, Alt+F4, or the whole process is asked to end). Hot exit: everything,
   * unsaved text included, is on disk before anything goes away.
   *
   * The main window quits Kladde: every other window writes its session first and comes back at the next start.
   * Any other window gives its tabs back to the main window and then goes away, unless the main window was asked
   * to close at the same moment: then it stays as it is, for the next start.
   */
  async function onCloseRequested(event: { preventDefault(): void }) {
    if (isMainWindow) {
      await Promise.all([api.windowsFlush(true).catch((e) => console.error(e)), workspace.flush(true)]);
      // Not prevented: the window is destroyed, and Rust ends the process with it.
      return;
    }
    event.preventDefault();
    let kind: "window" | "quit" = "window";
    try {
      kind = await api.windowCloseKind();
    } catch (e) {
      console.error(e);
    }
    if (kind === "quit") await workspace.saveSession();
    else await workspace.closeToMain();
  }

  // Shortcuts the WebView would otherwise handle itself: reload, print, downloads, caret browsing, …
  const BROWSER_KEYS = new Set(["F5", "F7", "ctrl+r", "ctrl+p", "ctrl+j", "ctrl+u", "ctrl+shift+r"]);
  // Find shortcuts belong to CodeMirror and the large file view; anywhere else the WebView's find bar would open.
  const FIND_KEYS = new Set(["ctrl+f", "ctrl+g", "f3"]);

  function onKeydown(e: KeyboardEvent) {
    if (workspace.picker || workspace.dialog || integration.setup || keyCapture.request) return;
    // Typing in the rename field of a tab: no command takes a key, only the WebView's own shortcuts are held back below.
    if (!workspace.renamingId && handleKeydown(e)) return;
    const combo = [e.ctrlKey && "ctrl", e.shiftKey && "shift", e.key.length === 1 ? e.key.toLowerCase() : e.key]
      .filter(Boolean)
      .join("+");
    const inEditor = !!(e.target as HTMLElement).closest(".cm-editor, .large");
    if (BROWSER_KEYS.has(combo) || (FIND_KEYS.has(combo.toLowerCase()) && !inEditor)) e.preventDefault();
  }

  // Mouse back/forward buttons navigate the tab history instead of WebView2's page history.
  function onMouseButton(e: MouseEvent) {
    if (e.button !== 3 && e.button !== 4) return;
    e.preventDefault();
    if (e.type === "mouseup") runAction(e.button === 3 ? "tab.back" : "tab.forward");
  }

  function onWheel(e: WheelEvent) {
    if (!e.ctrlKey) return;
    e.preventDefault();
    workspace.zoom(e.deltaY < 0 ? 1 : -1);
  }

  // WebView2's menu outside of text fields has Refresh and Back (lib/native-menu.ts): never shown there.
  // Selected text in the preview (and in the read-only parts of a compare view) gets a menu of our own with Copy.
  // The large file view draws its own selection, which the page does not know: no menu there (Ctrl+C works).
  let copyMenu: { x: number; y: number; items: MenuItem[] } | null = $state(null);

  function onContextMenu(e: MouseEvent) {
    if (e.defaultPrevented || keepsNativeMenu(e.target)) return;
    e.preventDefault();
    const text = selectedText(e.target);
    copyMenu = text ? { x: e.clientX, y: e.clientY, items: [{ label: "Copy", run: () => writeText(text) }] } : null;
  }

  // Draggable divider between editor and preview.
  function onDividerDown(e: PointerEvent) {
    const el = e.currentTarget as HTMLElement;
    capturePointer(e);
    const move = (ev: PointerEvent) => {
      const r = content.getBoundingClientRect();
      splitRatio = Math.min(0.85, Math.max(0.15, (ev.clientX - r.left) / r.width));
    };
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
  }

  $effect(() => {
    const flavor = resolveFlavor(settings.theme, settings.themeLight, settings.themeDark, systemDark);
    applyTheme(flavor, settings.accent);
    // Match the native title bar.
    void appWindow.setTheme(isLight(flavor) ? "light" : "dark");
  });

  $effect(() => {
    const root = document.documentElement.style;
    root.setProperty("--editor-font", settings.fontFamily);
    root.setProperty("--editor-ligatures", settings.fontLigatures ? "normal" : "none");
    root.setProperty("--ui-font", settings.uiFontFamily);
    root.setProperty("--editor-font-size", `${Math.max(6, settings.fontSize + workspace.ui.zoom)}px`);
    workspace.view?.requestMeasure();
  });

  setChordHintListener((text) => (keyHint.text = text));

  $effect(() => setKeymap(settings.keymap));

  $effect(() => {
    // Re-apply editor options whenever settings change.
    void [settings.tabSize, settings.insertSpaces, settings.lineNumbers, settings.highlightActiveLine];
    void [settings.languageToolServer, settings.languageToolLanguage, settings.languageToolVariants, settings.languageToolAllFiles];
    untrack(() => workspace.applyViewOptions());
  });

  $effect(() => {
    // The full path, as in Notepad++: several files share a name (config, README.md), and the tab shows only the name.
    const t = workspace.active;
    const title = t ? `${t.dirty ? "● " : ""}${t.path ?? t.title} – Kladde` : "Kladde";
    void appWindow.setTitle(title);
  });

  $effect(() => {
    void workspace.activeId;
    imageSize = null;
  });

  $effect(() => {
    const t = workspace.active;
    if (t?.kind === "document" && !shownDocuments.includes(t.id)) shownDocuments = [...shownDocuments, t.id];
  });

  onMount(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const onScheme = () => (systemDark = media.matches);
    media.addEventListener("change", onScheme);
    const cleanups: (() => void)[] = [() => media.removeEventListener("change", onScheme)];

    void (async () => {
      const errors = [await loadSettings(), await loadKeybindings()].filter(Boolean);
      await loadUserTheme();
      configDir = await api.configDir();
      workspace.onConfigSaved = (path) => void reloadConfig(path);
      workspace.attachView(editorHost);
      await workspace.restoreSession();
      // Files of the command line open in the main window; so does everything else that happens once per start.
      if (isMainWindow) await workspace.openPaths(await api.initialPaths());
      await api.showWindow();
      if (errors.length) workspace.showNotice("error", errors.join(" "));
      if (isMainWindow) {
        void integration.check();
        updates.scheduleCheck();
      }

      // Events for this window alone come through `thisWindow`: a global `listen` hears those of every window.
      // Files from Explorer or a second start go to the window that had the focus last (Rust decides).
      cleanups.push(await thisWindow.listen<string[]>("open-paths", (e) => void workspace.openPaths(e.payload)));
      cleanups.push(await thisWindow.listen<number>("tab-incoming", (e) => void workspace.takeOffer(e.payload)));
      cleanups.push(await thisWindow.listen("activate-path", () => void workspace.showRequestedPath()));
      cleanups.push(
        await thisWindow.listen<{ name: string; follow: { name: string; value: boolean } | null }>("config-changed", (e) => void configChangedElsewhere(e.payload)),
      );
      cleanups.push(
        await thisWindow.listen<boolean>("flush-session", async (e) => {
          await workspace.flush(e.payload);
          await api.flushAck();
        }),
      );
      if (isMainWindow) {
        cleanups.push(
          await thisWindow.listen<string>("run-action", (e) => {
            if (e.payload === "update.check") void updates.check(true);
          }),
        );
      }
      cleanups.push(
        await getCurrentWebview().onDragDropEvent((e) => {
          if (e.payload.type === "enter" || e.payload.type === "over") dropping = true;
          else if (e.payload.type === "leave") dropping = false;
          else if (e.payload.type === "drop") {
            dropping = false;
            void workspace.openPaths(e.payload.paths);
          }
        }),
      );
      cleanups.push(
        await appWindow.onFocusChanged(({ payload: focused }) => {
          if (focused) void workspace.checkExternalChanges();
          // Back up unsaved text right away instead of waiting for the throttle timer.
          else void workspace.saveSession();
        }),
      );
      cleanups.push(await appWindow.onCloseRequested(onCloseRequested));
      // What another window asked of this one before it listened: tabs handed over, a file to show.
      await workspace.catchUp();
      // Startup is over: session restored, files from the command line opened, and the window answers to the
      // others and to being closed. The e2e harness waits for this, because acting earlier races with the restore
      // (it activates tabs and moves the focus into the editor).
      document.documentElement.dataset.ready = "";
      // Follow the active file while the window has focus, e.g. a growing log.
      const timer = setInterval(() => {
        const t = workspace.active;
        if (t?.path && document.hasFocus()) void workspace.checkExternalChanges(t);
      }, 2000);
      cleanups.push(() => clearInterval(timer));
    })();

    return () => cleanups.forEach((c) => c());
  });
</script>

<svelte:window
  onkeydowncapture={onKeydown}
  onwheelcapture={onWheel}
  onmousedowncapture={onMouseButton}
  onmouseupcapture={onMouseButton}
  oncontextmenu={onContextMenu}
/>

<div class="app">
  <TabBar />
  <DefaultEditor />
  <!-- An update is offered once, in the main window. -->
  {#if isMainWindow}<UpdateBanner />{/if}

  {#if tab?.external}
    <div class="banner">
      {#if tab.external === "modified"}
        <span>This file was changed by another program.</span>
        <button onclick={() => reloadFromBanner(tab)}>
          Reload{tab.dirty ? " (discard my changes)" : ""}
        </button>
        {#if tab.kind === "text"}
          <button onclick={() => workspace.compareWithDisk(tab)}>Compare</button>
        {/if}
        {#if tab.kind === "text" || (tab.kind === "large" && tab.dirty)}
          <button onclick={() => workspace.keepMine(tab)}>Keep my version</button>
        {/if}
      {:else}
        <span>This file was deleted or moved.</span>
        {#if tab.kind === "text" || (tab.kind === "large" && tab.dirty)}
          <button onclick={() => workspace.keepMine(tab)}>Keep in editor</button>
        {/if}
        <button onclick={() => workspace.close(tab.id)}>Close tab</button>
      {/if}
    </div>
  {:else if tab?.kind === "large" && tab.journal === "conflict"}
    <div class="banner">
      <span>Your unsaved changes from the last session were made to a version of this file that has changed since.</span>
      <button onclick={() => workspace.restoreLargeJournal(tab, true)}>Apply anyway</button>
      <button onclick={() => workspace.discardLargeJournal(tab)}>Discard my changes</button>
    </div>
  {/if}

  {#if tab && workspace.isReadOnly(tab)}
    <div class="banner readonly">
      <span>This file is not text. Kladde opened it read-only, so saving cannot change its bytes.</span>
      <button onclick={() => workspace.editAnyway(tab)}>Edit anyway</button>
    </div>
  {/if}

  <div class="content" bind:this={content}>
    <div
      class="editor"
      class:hidden={tab?.kind !== "text" || (showPreview && tab.preview === "only")}
      style:flex-basis={showPreview && tab?.preview === "split" ? `${splitRatio * 100}%` : "100%"}
      bind:this={editorHost}
    ></div>
    {#if showHint}
      <EmptyHint width={showPreview && tab?.preview === "split" ? `${splitRatio * 100}%` : "100%"} />
    {/if}
    {#if showPreview && tab}
      {#if tab.preview === "split"}
        <div class="divider" onpointerdown={onDividerDown} role="separator" aria-orientation="vertical"></div>
      {/if}
      <div class="preview-pane">
        <Preview
          html={workspace.previewHtml}
          baseDir={tab.path ? dirname(tab.path) : null}
          archive={workspace.isArchive(tab)}
          follow={tab.preview === "split"}
          tabId={tab.id}
        />
      </div>
    {/if}
    <!-- Kept alive while hidden, so a compare tab returns with its scroll position. -->
    {#each workspace.tabs.filter((t) => t.kind === "compare") as t (t.id)}
      <div class="fill" class:hidden={t.id !== tab?.id}><Compare tab={t} active={t.id === tab?.id} /></div>
    {/each}
    <!-- Like a compare tab, kept alive while hidden (search text, scroll position); loaded on first use. -->
    {#each workspace.tabs.filter((t) => t.kind === "settings") as t (t.id)}
      <div class="fill" class:hidden={t.id !== tab?.id}>
        {#await import("./components/SettingsPage.svelte") then { default: SettingsPage }}
          <SettingsPage active={t.id === tab?.id} />
        {/await}
      </div>
    {/each}
    <!-- Kept alive while hidden, so a document keeps its place and does not render again on every visit; a
         restored document waits for its first visit. The viewer and its engine load on first use. -->
    {#each shownDocumentTabs as t (t.id)}
      <div class="fill" class:hidden={t.id !== tab?.id}>
        {#await import("./components/DocumentView.svelte") then { default: DocumentView }}
          <DocumentView tab={t} active={t.id === tab?.id} />
        {/await}
      </div>
    {/each}
    {#if tab?.kind === "large" && tab.largeId === null}
      <div class="fill"><LargeMissing {tab} /></div>
    {:else if tab?.kind === "large"}
      {#key tab.id}
        <div class="fill"><LargeFileView {tab} /></div>
      {/key}
    {:else if tab?.kind === "image"}
      {#key tab.id}
        <div class="fill"><ImageView {tab} onsize={(s) => (imageSize = s)} /></div>
      {/key}
    {/if}
  </div>

  <StatusBar {imageSize} />

  {#if workspace.notice}
    <div class="notice" class:error={workspace.notice.kind === "error"} role="status">
      <span>{workspace.notice.text}</span>
      {#if workspace.notice.action}
        <button class="action" onclick={() => workspace.runNoticeAction()}>{workspace.notice.action.label}</button>
      {/if}
      <button class="close" aria-label="Dismiss" onclick={() => (workspace.notice = null)}>×</button>
    </div>
  {/if}

  {#if dropping}
    <div class="drop">Drop files to open them</div>
  {/if}
</div>

{#if workspace.picker}<Picker />{/if}
{#if workspace.dialog}<Dialog />{/if}
{#if keyCapture.request}<KeyCapture />{/if}
{#if copyMenu}
  <ContextMenu x={copyMenu.x} y={copyMenu.y} items={copyMenu.items} onclose={() => (copyMenu = null)} />
{/if}

<style>
  .app {
    display: flex;
    flex-direction: column;
    height: 100%;
    position: relative;
  }
  .content {
    flex: 1;
    display: flex;
    min-height: 0;
    position: relative;
  }
  .editor {
    min-width: 0;
    flex-grow: 0;
    flex-shrink: 0;
    height: 100%;
  }
  .editor.hidden,
  .fill.hidden {
    display: none;
  }
  .preview-pane,
  .fill {
    flex: 1;
    min-width: 0;
    height: 100%;
  }
  .divider {
    width: 5px;
    margin: 0 -2px;
    z-index: 1;
    cursor: col-resize;
    flex: none;
    background: linear-gradient(to right, transparent 2px, var(--border) 2px, var(--border) 3px, transparent 3px);
  }
  .divider:hover {
    background: var(--accent);
  }
  .banner {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 6px 12px;
    background: var(--banner);
    border-bottom: 1px solid var(--border);
    flex: none;
  }
  .banner button {
    border: 1px solid var(--border);
    background: var(--bg);
    border-radius: 4px;
    padding: 2px 10px;
  }
  .notice {
    position: absolute;
    right: 16px;
    bottom: 36px;
    max-width: min(520px, calc(100% - 32px));
    display: flex;
    gap: 10px;
    align-items: flex-start;
    padding: 10px 12px;
    background: var(--bg-alt);
    border: 1px solid var(--border);
    border-left: 4px solid var(--accent);
    border-radius: 6px;
    box-shadow: 0 6px 24px rgb(0 0 0 / 0.2);
    z-index: 40;
    user-select: text;
  }
  .notice.error {
    border-left-color: var(--error);
  }
  .notice .close {
    border: none;
    background: none;
    font-size: 16px;
    line-height: 1;
    color: var(--fg-dim);
  }
  /* A notice that asks something: the button stays out of the way until it is wanted, like the banner buttons. */
  .notice .action {
    flex: none;
    border: 1px solid var(--border);
    background: var(--bg);
    border-radius: 4px;
    padding: 2px 10px;
  }
  .notice .action:hover {
    border-color: var(--accent);
  }
  .drop {
    position: absolute;
    inset: 34px 0 24px;
    display: grid;
    place-items: center;
    font-size: 18px;
    background: color-mix(in srgb, var(--accent) 15%, transparent);
    border: 2px dashed var(--accent);
    pointer-events: none;
    z-index: 30;
  }
</style>
