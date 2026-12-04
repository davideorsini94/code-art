<script lang="ts">
  import { overlay } from '../lib/browser/overlay.svelte'
  import { tooltip } from '../lib/tooltip'
  import { projectStore } from '../lib/stores/project.svelte'

  // il selettore lo apre il core: il percorso scelto non passa dalla WebView
  const choose = (old: string) => void projectStore.relocate(old).catch(() => {})
</script>

{#if projectStore.missing.length > 0}
  <div use:overlay class="cover" role="alertdialog" aria-label="Cartella non trovata">
    <div class="box glass">
      <h2>Cartella non trovata</h2>
      {#each projectStore.missing as folder (folder)}
        <p class="path">{folder}</p>
        <button use:tooltip={`Indica dove si trova ora ${folder}`} onclick={() => choose(folder)}>Scegli nuova posizione</button>
      {/each}
    </div>
  </div>
{/if}

<style>
  .cover {
    position: fixed;
    inset: 0;
    z-index: 100;
    display: grid;
    place-items: center;
    background: var(--scrim);
  }
  .box { padding: 24px 28px; max-width: 460px; display: flex; flex-direction: column; gap: 10px; }
  h2 { margin: 0; font-size: 16px; }
  .path { margin: 0; font-family: ui-monospace, Menlo, monospace; font-size: 12px; color: var(--faint); word-break: break-all; }
  button {
    align-self: flex-start;
    padding: 6px 14px;
    border-radius: 8px;
    border: 1px solid var(--edge-soft);
    background: var(--glass);
    color: inherit;
    cursor: pointer;
  }
  button:hover { border-color: var(--accent); }
</style>
