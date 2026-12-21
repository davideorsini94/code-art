<script lang="ts">
  import Icon from './Icon.svelte'
  import { tooltip } from '../lib/tooltip'
  import { editor } from '../lib/stores/editor.svelte'
  import { projectStore } from '../lib/stores/project.svelte'
  import { git } from '../lib/stores/git.svelte'
  import { crumbs } from '../lib/git/widget'

  // barra di stato come IntelliJ: percorso del file aperto a sinistra; cursore e branch del suo repository a destra
  const tab = $derived(editor.activeTab)
  const parts = $derived(tab && !tab.browser && !tab.query ? crumbs(tab.remote?.path ?? tab.path, tab.remote ? [] : (projectStore.project?.folders ?? [])) : [])
</script>

<footer class="status">
  {#if parts.length}
    <span class="path" aria-label="Percorso del file">
      {#each parts as p, i (i)}{#if i > 0}<span class="sep" aria-hidden="true">›</span>{/if}<span class:last={i === parts.length - 1}>{p}</span>{/each}
    </span>
  {/if}
  <span class="fill"></span>
  {#if editor.cursor}<span class="pos" use:tooltip={'Riga:colonna del cursore'}>{editor.cursor.line}:{editor.cursor.col}</span>{/if}
  {#if projectStore.branch}
    <button class="br" aria-label={`Branch: ${projectStore.branch}`} use:tooltip={'Branch del repository del file aperto'} onclick={() => void git.openBranchWidget(projectStore.branchRepo)}>
      <Icon name="branch" size={12} /><span class="bn">{projectStore.branch}</span>
    </button>
  {/if}
</footer>

<style>
  .status { flex: none; height: 24px; display: flex; align-items: center; gap: 10px; padding: 0 10px; background: var(--bg-top); border-top: 1px solid var(--edge-soft); font-size: 11.5px; color: var(--dim); white-space: nowrap; overflow: hidden; }
  .path { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
  .sep { margin: 0 5px; color: var(--faint); }
  .last { color: var(--txt); }
  .fill { flex: 1; }
  .pos { font-variant-numeric: tabular-nums; }
  .br { display: inline-flex; align-items: center; gap: 4px; max-width: 260px; overflow: hidden; text-overflow: ellipsis; padding: 1px 6px; border: 0; border-radius: 4px; background: none; color: inherit; font: inherit; font-family: ui-monospace, Menlo, monospace; cursor: pointer; }
  .bn { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
  .br:hover { background: var(--glass); color: var(--txt); }
</style>
