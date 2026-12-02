<script lang="ts">
  import Icon from './Icon.svelte'
  import { tooltip } from '../lib/tooltip'
  import { queuedMessages } from '../lib/conv/reduce'
  import type { ChatItem } from '../lib/types'

  /** Messaggi inviati mentre Claude lavorava: restano qui finché la CLI non li prende (fra un passo e l'altro o a fine
   *  turno), poi entrano nella chat nel punto in cui Claude li legge. «Invia ora» interrompe il passo in corso: la CLI
   *  chiude il turno e ne apre subito uno nuovo con i messaggi in coda, tutti e nell'ordine in cui li hai scritti. */
  let { items, onSendNow }: { items: ChatItem[]; onSendNow?: () => Promise<void> } = $props()
  const queued = $derived(queuedMessages(items))
  const label = (m: (typeof queued)[number]) =>
    m.text.trim() || (m.images.length ? `${m.images.length} immagini` : m.files?.length ? m.files.join(', ') : 'Messaggio')
  const TIP = 'In coda: Claude lo leggerà appena possibile, fra un passo e l’altro o a fine turno'
  const NOW_TIP = 'Interrompe il passo in corso: Claude riparte subito leggendo i messaggi in coda'

  let sending = $state(false)
  let error = $state<string | null>(null)
  async function sendNow() {
    if (!onSendNow || sending) return
    sending = true
    error = null
    try {
      await onSendNow()
    } catch (e) {
      error = e instanceof Error ? e.message : String(e)
    } finally {
      sending = false
    }
  }
  // Coda svuotata: il prossimo messaggio in coda riparte pulito.
  $effect(() => {
    if (queued.length === 0) error = null
  })
</script>

{#if queued.length > 0}
  <ul class="queue" aria-label="Messaggi in coda">
    {#each queued as m (m.id)}
      <li use:tooltip={TIP} aria-label="In coda: {label(m)}">
        <span class="ic" aria-hidden="true"><Icon name="history" size={12} /></span>
        <span class="t">{label(m)}</span>
        {#if m.images.length && m.text.trim()}<span class="tag">+{m.images.length} img</span>{/if}
        <span class="tag">in coda</span>
        {#if onSendNow}
          <button type="button" class="now" disabled={sending} use:tooltip={NOW_TIP} onclick={sendNow}>Invia ora</button>
        {/if}
      </li>
    {/each}
  </ul>
  {#if error}<p class="err" role="alert">Non riesco a interrompere: {error}</p>{/if}
{/if}

<style>
  .queue { list-style: none; display: flex; flex-direction: column; gap: 4px; padding: 0; margin: 0; }
  li {
    display: flex; align-items: center; gap: 8px; min-width: 0; padding: 5px 10px; border-radius: 11px;
    border: 1px dashed var(--edge-soft); color: var(--dim); font-size: 12px; white-space: nowrap;
  }
  .ic { flex: none; display: inline-flex; color: var(--faint); }
  .t { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
  .tag { flex: none; font-size: 10.5px; color: var(--faint); border: 1px solid var(--edge-soft); border-radius: 6px; padding: 0 5px; }
  .now {
    flex: none; font: inherit; font-size: 11px; color: var(--accent); background: none; cursor: pointer;
    border: 1px solid var(--accent-line); border-radius: 7px; padding: 1px 8px;
  }
  .now:hover:not(:disabled) { background: var(--accent-soft); }
  .now:disabled { opacity: 0.5; cursor: default; }
  .err { margin: 4px 2px 0; font-size: 11.5px; color: var(--err); }
</style>
