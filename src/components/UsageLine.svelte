<script lang="ts">
  import { onMount } from 'svelte'
  import { usage } from '../lib/stores/usage.svelte'
  import { level, resetIn, usedPct, windowLabel } from '../lib/conv/usage'
  import { tooltip } from '../lib/tooltip'

  /** Limiti d'uso dell'account: percentuale usata per finestra e tempo al ripristino. `stacked` = una finestra per
   *  riga, con la barra che prende la larghezza (fondo della colonna delle conversazioni). */
  let { stacked = false }: { stacked?: boolean } = $props()
  let now = $state(Date.now())
  onMount(() => {
    const t = setInterval(() => (now = Date.now()), 30_000)
    return () => clearInterval(t)
  })

  const rows = $derived(
    usage.windows.map((w) => {
      const left = resetIn(w.resetsAt, now)
      // finestra già ripristinata: la percentuale salvata non vale più
      const pct = left === null && w.resetsAt != null ? 0 : usedPct(w)
      return { name: w.name, label: windowLabel(w.name), pct, left, level: left === null && w.resetsAt != null ? 'ok' : level(w) }
    }),
  )
  const tip = (r: (typeof rows)[number]) =>
    `${r.label}: ${r.pct == null ? 'percentuale non disponibile' : `${r.pct}% usato`}${r.left ? ` · si ripristina tra ${r.left}` : r.pct === 0 ? ' · ripristinato' : ''}`
</script>

{#if rows.length}
  <div class="usage" class:stacked role="group" aria-label="Limiti di utilizzo">
    {#each rows as r (r.name)}
      <span class="w {r.level}" use:tooltip={tip(r)} aria-label={tip(r)}>
        <span class="name">{r.label}</span>
        {#if r.pct != null}
          <span class="bar" aria-hidden="true"><span style:width="{r.pct}%"></span></span>
          <span class="pct">{r.pct}%</span>
        {/if}
        {#if r.left}<span class="left">· {r.left}</span>{/if}
      </span>
    {/each}
  </div>
{/if}

<style>
  .usage { display: flex; flex-wrap: wrap; align-items: center; column-gap: 14px; row-gap: 4px; font-size: 11px; color: var(--faint); white-space: nowrap; }
  .w { display: inline-flex; align-items: center; gap: 6px; }
  .name { color: var(--dim); }
  .bar { width: 46px; height: 4px; border-radius: 2px; background: var(--edge-soft); overflow: hidden; flex: none; }
  .bar span { display: block; height: 100%; background: var(--work); border-radius: 2px; }
  .warn .bar span { background: var(--wait); }
  .warn .pct { color: var(--wait); }
  .full .bar span { background: var(--err); }
  .full .pct, .full .name { color: var(--err); }
  .pct { font-variant-numeric: tabular-nums; color: var(--dim); }
  /* colonne condivise tra le righe: il nome prende lo spazio che gli serve (fino a metà, poi «…») e la barra il resto */
  .usage.stacked { display: grid; grid-template-columns: fit-content(50%) minmax(16px, 1fr) auto auto; gap: 5px 6px; }
  .stacked .w { display: grid; grid-column: 1 / -1; grid-template-columns: subgrid; }
  .stacked .name { grid-column: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
  .stacked .bar { grid-column: 2; width: auto; }
  .stacked .pct { grid-column: 3; text-align: right; }
  .stacked .left { grid-column: 4; text-align: right; }
  @media (prefers-reduced-motion: no-preference) { .bar span { transition: width var(--dur); } }
</style>
