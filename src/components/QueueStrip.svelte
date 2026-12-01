<script lang="ts">
  import Icon from './Icon.svelte'
  import { tooltip } from '../lib/tooltip'
  import { queuedMessages } from '../lib/conv/reduce'
  import type { ChatItem } from '../lib/types'

  /** Messaggi inviati mentre Claude lavorava: restano qui finché la CLI non li prende (fra un passo e l'altro o a fine
   *  turno), poi entrano nella chat nel punto in cui Claude li legge. */
  let { items }: { items: ChatItem[] } = $props()
  const queued = $derived(queuedMessages(items))
  const label = (m: (typeof queued)[number]) => m.text.trim() || (m.images.length ? `${m.images.length} immagini` : 'Messaggio')
  const TIP = 'In coda: Claude lo leggerà appena possibile, fra un passo e l’altro o a fine turno'
</script>

{#if queued.length > 0}
  <ul class="queue" aria-label="Messaggi in coda">
    {#each queued as m (m.id)}
      <li use:tooltip={TIP} aria-label="In coda: {label(m)}">
        <span class="ic" aria-hidden="true"><Icon name="history" size={12} /></span>
        <span class="t">{label(m)}</span>
        {#if m.images.length && m.text.trim()}<span class="tag">+{m.images.length} img</span>{/if}
        <span class="tag">in coda</span>
      </li>
    {/each}
  </ul>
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
</style>
