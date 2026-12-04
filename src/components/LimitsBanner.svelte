<script lang="ts">
  import { limits } from '../lib/stores/limits.svelte'
  import { pauseText } from '../lib/conv/limits'
  import { errorText } from '../lib/errors'
  import { tooltip } from '../lib/tooltip'

  /** Conversazione in pausa per una soglia dei limiti d'uso: perché, quando riprende, e «Riprendi ora». */
  let { sessionId }: { sessionId: string } = $props()

  $effect(() => void limits.ensure(sessionId))
  const st = $derived(limits.states[sessionId])
  const text = $derived(st?.rule ? pauseText(st.rule, st.usage, Date.now()) : null)
  let busy = $state(false)
  let error = $state<string | null>(null)

  async function resume() {
    if (busy) return
    busy = true
    error = null
    try {
      await limits.resume(sessionId)
    } catch (e) {
      error = errorText(e)
    } finally {
      busy = false
    }
  }
</script>

{#if text}
  <div class="pause" role="status">
    <span>{text}</span>
    <button class="btn" aria-disabled={busy} use:tooltip={'Riprendi adesso: la regola resta sospesa fino all\'azzeramento del limite'} onclick={resume}>Riprendi ora</button>
    {#if error}<span class="err" role="alert">{error}</span>{/if}
  </div>
{/if}

<style>
  .pause { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 7px 12px; border-radius: 11px; border: 1px solid var(--wait); color: var(--wait); font-size: 12px; }
  .btn { font-size: 11.5px; padding: 3px 9px; border-radius: 8px; border: 1px solid var(--edge-soft); background: var(--well); color: var(--txt); }
  .btn[aria-disabled='true'] { opacity: 0.5; cursor: default; }
  .err { color: var(--err); }
</style>
