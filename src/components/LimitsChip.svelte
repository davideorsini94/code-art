<script lang="ts">
  import Icon from './Icon.svelte'
  import { limits } from '../lib/stores/limits.svelte'
  import { ruleLabel } from '../lib/conv/limits'
  import { tooltip } from '../lib/tooltip'

  /** Regola dei limiti d'uso della conversazione (la registra Claude con `usage_rule_set`), sotto il compositore. */
  let { sessionId }: { sessionId: string } = $props()

  $effect(() => void limits.ensure(sessionId))
  const rule = $derived(limits.states[sessionId]?.rule ?? null)
  const label = $derived(rule ? ruleLabel(rule, Date.now()) : '')
</script>

{#if rule}
  <span class="chip" use:tooltip={'Regola dei limiti d\'uso di questa conversazione: Code Art la mette in pausa alla soglia'}>
    <span class="txt">{label}</span>
    <button class="x" aria-label="Togli la regola dei limiti d'uso" use:tooltip={'Togli la regola'} onclick={() => void limits.clear(sessionId).catch(() => {})}><Icon name="x" size={10} /></button>
  </span>
{/if}

<style>
  .chip { display: inline-flex; align-items: center; gap: 4px; padding: 1px 3px 1px 8px; border-radius: 9px; border: 1px solid var(--edge-soft); font-size: 11px; color: var(--dim); white-space: nowrap; }
  .x { display: inline-flex; padding: 2px; border-radius: 6px; color: var(--faint); }
  .x:hover { color: var(--txt); background: var(--well); }
</style>
