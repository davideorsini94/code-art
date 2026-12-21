<script lang="ts">
  import UsageLine from './UsageLine.svelte'
  import LimitsChip from './LimitsChip.svelte'
  import { usage } from '../lib/stores/usage.svelte'

  /** Limiti d'utilizzo dell'account e soglia della conversazione aperta, in fondo alla colonna delle conversazioni. */
  let { sessionId }: { sessionId: string | null } = $props()
</script>

{#if usage.windows.length || sessionId}
  <div class="foot">
    <UsageLine stacked />
    {#if sessionId}<div class="rule"><LimitsChip {sessionId} /></div>{/if}
  </div>
{/if}

<style>
  .foot { flex: none; display: flex; flex-direction: column; gap: 6px; padding: 9px 12px 10px; margin-top: 6px; border-top: 1px solid var(--edge-soft); }
  .rule { display: flex; justify-content: flex-end; }
  .rule:empty { display: none; }
</style>
