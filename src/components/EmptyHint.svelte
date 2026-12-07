<script lang="ts">
  import { onMount } from "svelte";
  import { onBindingsChange, shortcutLabel } from "../lib/actions";

  // A quiet line over an empty untitled tab. The keys are the ones bound right now (a preset or keybindings.json may
  // have changed them), looked up again whenever the bindings change; a command without a key leaves its part out.
  // `width` is the editor's share of the row: with the preview beside it the hint centers over the editor only.
  let { width }: { width: string } = $props();

  let revision = $state(0);
  onMount(() => onBindingsChange(() => revision++));

  const parts = $derived.by(() => {
    void revision;
    const palette = shortcutLabel("view.commandPalette");
    const open = shortcutLabel("file.open");
    return [
      palette && `${palette} all commands`,
      open && `${open} open a file`,
      "or drop files here",
    ].filter(Boolean) as string[];
  });
</script>

<!-- Outside the editor's own content, so the document text stays what the editor holds. -->
<div class="empty-hint" style:width aria-hidden="true">
  <p>{parts.join(" · ")}</p>
</div>

<style>
  .empty-hint {
    position: absolute;
    inset: 0 auto 0 0;
    display: grid;
    place-items: center;
    pointer-events: none;
    user-select: none;
    color: var(--fg-dim);
    font-family: var(--ui-font);
    overflow: hidden;
  }
  p {
    margin: 0;
    padding: 0 16px;
    text-align: center;
  }
</style>
