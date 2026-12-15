<script lang="ts">
  import { capturePointer } from "../lib/pointer";
  import { writeText } from "../lib/clipboard";
  import { basename, workspace, type Tab } from "../lib/workspace.svelte";
  import { revealItemInDir } from "@tauri-apps/plugin-opener";
  import ContextMenu, { type MenuItem } from "./ContextMenu.svelte";

  let strip: HTMLDivElement;
  let menu: { x: number; y: number; items: MenuItem[] } | null = $state(null);

  // Reordering by dragging. Tauri's file drop handling disables HTML5 drag and drop.
  let drag: { id: string; startX: number; moved: boolean; el: Element; pointerId: number } | null = null;

  /**
   * A tab dragged out of the tab bar is about to leave the window: let go there, it moves into the window of Kladde
   * under the pointer, or into a new one (`workspace.dropTab`). Back over the tab bar it is reordered again.
   */
  let detach: { id: string; title: string; x: number; y: number } | null = $state(null);
  /** How far above or below the tab bar the pointer has to be: a hand that wanders while reordering stays inside. */
  const DETACH_MARGIN = 28;

  function onPointerDown(e: PointerEvent, tab: Tab) {
    if (e.button === 1) {
      e.preventDefault();
      void workspace.close(tab.id);
      return;
    }
    if (e.button !== 0) return;
    // A press whose release never arrived (it happened outside the window) must not leave a drag behind.
    endDrag();
    workspace.activate(tab.id);
    drag = { id: tab.id, startX: e.clientX, moved: false, el: e.currentTarget as Element, pointerId: e.pointerId };
    capturePointer(e);
    // The drag is followed on the window: the capture brings the moves outside the tab (and outside the window)
    // here, and a capture that is lost on the way does not leave the drag hanging.
    for (const [type, handler] of DRAG_EVENTS) window.addEventListener(type, handler, true);
    // Without the capture, a move over a frame (the document viewer) would go into the frame and never arrive here:
    // frames ignore the pointer while a tab is held. Only for a real press, which is always followed by a release,
    // a cancel or a move without a button (`onPointerMove`); a made-up event may come alone.
    if (e.isTrusted) document.documentElement.classList.add("tab-drag");
  }

  /** Outside the window, or clearly above or below the tab bar. The pointer is captured, so moves keep coming. */
  function leftTabBar(e: PointerEvent): boolean {
    const bar = strip.getBoundingClientRect();
    return (
      e.clientX < 0 ||
      e.clientY < 0 ||
      e.clientX > window.innerWidth ||
      e.clientY > window.innerHeight ||
      e.clientY < bar.top - DETACH_MARGIN ||
      e.clientY > bar.bottom + DETACH_MARGIN
    );
  }

  function onPointerMove(e: PointerEvent) {
    if (!drag || e.pointerId !== drag.pointerId) return;
    // The button is up and the release was missed: the drag is over, nothing is dropped.
    if (e.buttons === 0) {
      endDrag();
      return;
    }
    const tab = workspace.tabs.find((t) => t.id === drag!.id);
    if (tab && workspace.canMove(tab) && leftTabBar(e)) {
      drag.moved = true;
      detach = { id: tab.id, title: tab.title, x: e.clientX, y: e.clientY };
      return;
    }
    detach = null;
    if (!drag.moved && Math.abs(e.clientX - drag.startX) < 6) return;
    drag.moved = true;
    const elements = [...strip.querySelectorAll<HTMLElement>("[data-tab]")];
    const from = workspace.tabs.findIndex((t) => t.id === drag!.id);
    const to = elements.findIndex((el) => {
      const r = el.getBoundingClientRect();
      return e.clientX >= r.left && e.clientX < r.right;
    });
    if (to >= 0 && to !== from) workspace.moveTab(from, to);
  }

  function endDrag() {
    for (const [type, handler] of DRAG_EVENTS) window.removeEventListener(type, handler, true);
    document.documentElement.classList.remove("tab-drag");
    drag = null;
    detach = null;
  }

  function onPointerEnd(e: PointerEvent) {
    if (drag && e.pointerId === drag.pointerId) endDrag();
  }

  function onPointerUp(e: PointerEvent) {
    if (!drag || e.pointerId !== drag.pointerId) return;
    const dropped = detach;
    endDrag();
    const tab = dropped && workspace.tabs.find((t) => t.id === dropped.id);
    if (tab) void workspace.dropTab(tab);
  }

  function onDragKey(e: KeyboardEvent) {
    if (e.key !== "Escape" || !drag) return;
    e.preventDefault();
    e.stopPropagation();
    try {
      drag.el.releasePointerCapture(drag.pointerId);
    } catch {
      /* the pointer is gone already */
    }
    endDrag();
  }

  // Esc ends the drag where it is: before any other handler, the key is nobody else's meanwhile.
  const DRAG_EVENTS = [
    ["pointermove", onPointerMove],
    ["pointerup", onPointerUp],
    ["pointercancel", onPointerEnd],
    ["keydown", onDragKey],
  ] as [string, EventListener][];

  function onWheel(e: WheelEvent) {
    if (e.deltaY && !e.deltaX) {
      strip.scrollLeft += e.deltaY;
      e.preventDefault();
    }
  }

  /** The title is a text field while the file is renamed: the name is selected up to its last extension. */
  function renameField(input: HTMLInputElement) {
    input.focus();
    const dot = input.value.lastIndexOf(".");
    input.setSelectionRange(0, dot > 0 ? dot : input.value.length);
  }

  function onRenameKey(e: KeyboardEvent, tab: Tab) {
    // Nothing typed here is the editor's or a command's (the window handler skips a rename field as well).
    e.stopPropagation();
    if (e.isComposing) return;
    if (e.key === "Enter") {
      e.preventDefault();
      void workspace.commitRename(tab.id, (e.currentTarget as HTMLInputElement).value);
    } else if (e.key === "Escape") {
      e.preventDefault();
      workspace.cancelRename(tab.id);
    }
  }

  function openMenu(e: MouseEvent, tab: Tab) {
    e.preventDefault();
    const index = workspace.tabs.indexOf(tab);
    menu = {
      x: e.clientX,
      y: e.clientY,
      items: [
        { label: "Close", run: () => workspace.close(tab.id) },
        { label: "Close others", run: () => workspace.closeOthers(tab.id), disabled: workspace.tabs.length < 2 },
        {
          label: "Close tabs to the right",
          run: () => workspace.closeToTheRight(tab.id),
          disabled: index === workspace.tabs.length - 1,
        },
        { separator: true },
        { label: "Move to new window", run: () => workspace.moveToNewWindow(tab), disabled: !workspace.canMoveToNewWindow(tab) },
        { separator: true },
        { label: "Copy full path", run: () => writeText(tab.path!), disabled: !tab.path },
        { label: "Copy file name", run: () => writeText(tab.title) },
        { label: "Rename…", run: () => workspace.startRename(tab), disabled: !workspace.canRename(tab) },
        { label: "Reveal in Explorer", run: () => revealItemInDir(tab.path!), disabled: !tab.path },
        { label: "Move to Recycle Bin", run: () => workspace.recycleTab(tab), disabled: !workspace.canRecycle(tab) },
        { separator: true },
        { label: "Reload from disk", run: () => workspace.reload(tab), disabled: !tab.path },
      ],
    };
  }

  $effect(() => {
    // Keep the active tab visible.
    const id = workspace.activeId;
    queueMicrotask(() => strip?.querySelector(`[data-tab="${id}"]`)?.scrollIntoView({ block: "nearest", inline: "nearest" }));
  });
</script>

<div class="tabbar">
  <div
    class="strip"
    bind:this={strip}
    onwheel={onWheel}
    ondblclick={(e) => e.target === strip && workspace.newUntitled()}
    role="tablist"
    tabindex="-1"
  >
    {#each workspace.tabs as tab (tab.id)}
      <div
        class="tab"
        class:active={tab.id === workspace.activeId}
        class:dirty={tab.dirty}
        class:renaming={workspace.renamingId === tab.id}
        class:leaving={detach?.id === tab.id || workspace.isMoving(tab.id)}
        data-tab={tab.id}
        title={tab.path ?? tab.title}
        role="tab"
        tabindex="-1"
        aria-selected={tab.id === workspace.activeId}
        onpointerdown={(e) => onPointerDown(e, tab)}
        oncontextmenu={(e) => openMenu(e, tab)}
      >
        {#if tab.kind === "large"}<span class="badge" title="Large file: only the visible part is loaded">L</span>{/if}
        {#if tab.external}<span class="badge warn" title="Changed on disk">!</span>{/if}
        {#if workspace.renamingId === tab.id && tab.path}
          <input
            class="rename"
            value={basename(tab.path)}
            use:renameField
            spellcheck="false"
            autocomplete="off"
            aria-label="File name"
            onpointerdown={(e) => e.stopPropagation()}
            oncontextmenu={(e) => e.stopPropagation()}
            onkeydown={(e) => onRenameKey(e, tab)}
            onblur={() => workspace.cancelRename(tab.id)}
          />
        {:else}
          <span class="title">{tab.title}</span>
        {/if}
        <button
          class="close"
          title="Close"
          tabindex="-1"
          onpointerdown={(e) => e.stopPropagation()}
          onclick={() => workspace.close(tab.id)}
        >
          <span class="dot"></span>
          <span class="x">×</span>
        </button>
      </div>
    {/each}
  </div>
  <button class="new" title="New tab (Ctrl+N)" onclick={() => workspace.newUntitled()}>+</button>
</div>

{#if detach}
  <!-- Follows the pointer while it is over the window; outside, the dimmed tab says that the drag goes on. -->
  <div class="detached" style:left="{detach.x + 12}px" style:top="{detach.y + 14}px">{detach.title}</div>
{/if}

{#if menu}
  <ContextMenu x={menu.x} y={menu.y} items={menu.items} onclose={() => (menu = null)} />
{/if}

<style>
  .tabbar {
    display: flex;
    background: var(--bg-alt);
    border-bottom: 1px solid var(--border);
    height: 34px;
    flex: none;
    user-select: none;
  }
  .strip {
    display: flex;
    overflow-x: auto;
    overflow-y: hidden;
    flex: 1;
    scrollbar-width: none;
  }
  .strip::-webkit-scrollbar {
    display: none;
  }
  .tab {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 0 6px 0 12px;
    max-width: 220px;
    min-width: 80px;
    border-right: 1px solid var(--border);
    color: var(--fg-dim);
    cursor: default;
    flex: none;
    position: relative;
  }
  .tab:hover {
    background: var(--bg-hover);
  }
  .tab.active {
    background: var(--bg);
    color: var(--fg);
  }
  .tab.active::after {
    content: "";
    position: absolute;
    left: 0;
    right: 0;
    top: 0;
    height: 2px;
    background: var(--accent);
  }
  /* Dragged out of the tab bar, or on its way into another window. */
  :global(html.tab-drag iframe) {
    pointer-events: none;
  }

  .tab.leaving {
    opacity: 0.45;
  }
  .detached {
    position: fixed;
    z-index: 60;
    max-width: 240px;
    padding: 4px 10px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--fg);
    background: var(--bg);
    border: 1px solid var(--accent);
    border-radius: 4px;
    box-shadow: 0 4px 16px rgb(0 0 0 / 0.25);
    pointer-events: none;
  }
  .title {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    flex: 1;
  }
  .tab.renaming {
    min-width: 200px;
  }
  .rename {
    flex: 1;
    min-width: 0;
    height: 22px;
    padding: 0 4px;
    font: inherit;
    color: var(--fg);
    background: var(--bg);
    border: 1px solid var(--accent);
    border-radius: 3px;
    outline: none;
    user-select: text;
  }
  .badge {
    font-size: 10px;
    font-weight: 700;
    border: 1px solid var(--fg-dim);
    border-radius: 3px;
    padding: 0 3px;
    line-height: 14px;
  }
  .badge.warn {
    color: var(--dirty);
    border-color: var(--dirty);
  }
  .close {
    width: 20px;
    height: 20px;
    border: none;
    background: none;
    border-radius: 4px;
    padding: 0;
    display: grid;
    place-items: center;
    flex: none;
    color: var(--fg-dim);
  }
  .close:hover {
    background: var(--border);
    color: var(--fg);
  }
  .close .x {
    visibility: hidden;
    font-size: 16px;
    line-height: 1;
  }
  .tab:hover .close .x,
  .tab.active .close .x {
    visibility: visible;
  }
  .close .dot {
    display: none;
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--dirty);
  }
  /* Unsaved tabs show a dot that turns into × on hover. */
  .tab.dirty .close .dot {
    display: block;
    grid-area: 1 / 1;
  }
  .tab.dirty .close .x {
    grid-area: 1 / 1;
    visibility: hidden;
  }
  .tab.dirty .close:hover .dot {
    display: none;
  }
  .tab.dirty .close:hover .x {
    visibility: visible;
  }
  .new {
    width: 34px;
    border: none;
    background: none;
    font-size: 18px;
    color: var(--fg-dim);
    flex: none;
  }
  .new:hover {
    color: var(--fg);
    background: var(--bg-hover);
  }
</style>
