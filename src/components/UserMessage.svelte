<script lang="ts">
  import { tick } from 'svelte'
  import Icon from './Icon.svelte'
  import { tooltip } from '../lib/tooltip'
  import { chat } from '../lib/stores/chat.svelte'
  import { conversations } from '../lib/stores/conversations.svelte'
  import { projectStore } from '../lib/stores/project.svelte'
  import { errorText } from '../lib/errors'
  import type { ChatItem } from '../lib/types'

  /** Messaggio dell'utente; quelli già salvati si possono riscrivere (come il «rewind» di Claude Code): la
   *  conversazione riparte da lì con il testo nuovo, e a scelta i file tornano a com'erano. */
  let { item, sessionId }: { item: Extract<ChatItem, { kind: 'user' }>; sessionId: string } = $props()

  const imagesNote = $derived(item.images.length ? (item.images.length === 1 ? '1 immagine allegata' : `${item.images.length} immagini allegate`) : null)
  const filesNote = $derived(item.files?.length ? `Allegati: ${item.files.join(', ')}` : null)

  const conv = $derived(conversations.all.find((c) => c.sessionId === sessionId))
  // solo i messaggi già nel file di sessione (id = uuid della riga; quelli appena inviati hanno un id `local:`), a
  // turno finito, in una conversazione non aperta altrove e in un progetto fidato
  const editable = $derived(
    !item.id.startsWith('local:') && !item.awaiting && !item.queued && !!conv && conv.status !== 'working' && !conv.maybeOpenElsewhere && projectStore.untrusted.length === 0,
  )

  let editing = $state(false)
  let draft = $state('')
  let restore = $state(false)
  let sending = $state(false)
  let error = $state<string | null>(null)
  let area = $state<HTMLTextAreaElement>()

  async function startEdit() {
    if (!editable) return
    draft = item.text
    restore = false
    error = null
    editing = true
    await tick()
    area?.focus()
    area?.setSelectionRange(draft.length, draft.length)
  }

  function cancel() {
    if (sending) return
    editing = false
    error = null
  }

  async function submit() {
    if (sending || !draft.trim()) return
    sending = true
    error = null
    try {
      await chat.edit(sessionId, item.id, draft, restore)
      editing = false
    } catch (e) {
      error = errorText(e)
    } finally {
      sending = false
    }
  }

  function onkeydown(ev: KeyboardEvent) {
    if (ev.isComposing || ev.keyCode === 229) return
    if (ev.key === 'Enter' && (ev.metaKey || ev.ctrlKey)) {
      ev.preventDefault()
      void submit()
    } else if (ev.key === 'Escape') {
      ev.preventDefault()
      ev.stopPropagation()
      cancel()
    }
  }
</script>

{#if editing}
  <div class="edit" role="group" aria-label="Modifica il messaggio">
    <textarea bind:this={area} bind:value={draft} rows="3" aria-label="Testo del messaggio" disabled={sending} {onkeydown}></textarea>
    <label class="restore">
      <input type="checkbox" bind:checked={restore} disabled={sending} />
      Ripristina anche i file a com'erano prima di questo messaggio
    </label>
    {#if imagesNote || filesNote}<span class="hint">Gli allegati del messaggio originale non vengono inviati di nuovo.</span>{/if}
    <div class="foot">
      <span class="hint">La conversazione riparte da qui: ciò che segue viene sostituito.</span>
      <button class="btn" disabled={sending} onclick={cancel} use:tooltip={{ text: 'Lascia il messaggio com\'era', shortcut: 'Esc' }}>Annulla</button>
      <button class="btn primary" disabled={sending || !draft.trim()} onclick={submit} use:tooltip={{ text: 'Invia il messaggio modificato', shortcut: '⌘↵' }}>{sending ? 'Invio…' : 'Invia'}</button>
    </div>
    {#if error}<span class="err" role="alert">{error}</span>{/if}
  </div>
{:else}
  <div class="row">
    {#if editable}
      <button class="pen" aria-label="Modifica il messaggio" use:tooltip={'Modifica il messaggio e riparti da qui'} onclick={startEdit}><Icon name="pencil" size={13} /></button>
    {/if}
    <div class="msg me"><span class="txt">{item.text}</span>{#if imagesNote}<span class="imgs">{imagesNote}</span>{/if}{#if filesNote}<span class="imgs">{filesNote}</span>{/if}</div>
  </div>
{/if}

<style>
  .row { display: flex; justify-content: flex-end; align-items: center; gap: 6px; }
  .msg { padding: 9px 12px; border-radius: 13px; max-width: 92%; overflow-wrap: anywhere; }
  .me { background: var(--accent-soft); border: 1px solid var(--accent-line); }
  .txt { white-space: pre-wrap; }
  .imgs { display: block; margin-top: 4px; color: var(--faint); font-size: 11px; }
  .pen { flex: none; display: inline-flex; align-items: center; justify-content: center; width: 24px; height: 24px; border-radius: 7px; border: 1px solid transparent; background: none; color: var(--faint); cursor: pointer; opacity: 0; transition: opacity 0.12s; }
  .row:hover .pen, .pen:focus-visible { opacity: 1; }
  .pen:hover { color: var(--txt); background: var(--glass2); border-color: var(--edge); }
  .edit { display: flex; flex-direction: column; gap: 7px; margin-left: auto; width: min(100%, 560px); padding: 9px; border-radius: 13px; background: var(--accent-soft); border: 1px solid var(--accent-line); }
  textarea { resize: vertical; min-height: 64px; font: inherit; color: var(--txt); background: var(--well); border: 1px solid var(--edge); border-radius: 9px; padding: 8px 10px; outline: none; }
  textarea:focus { border-color: var(--accent-line); }
  .restore { display: flex; align-items: center; gap: 7px; font-size: 12px; color: var(--dim); cursor: pointer; }
  .foot { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
  .hint { color: var(--faint); font-size: 11px; }
  .foot .hint { flex: 1; min-width: 160px; }
  .btn { flex: none; background: var(--glass2); border: 1px solid var(--edge); color: var(--txt); border-radius: 999px; font-size: 11.5px; padding: 3px 12px; cursor: pointer; }
  .btn.primary { background: var(--accent); border-color: var(--accent); color: var(--bg); }
  .btn:disabled { opacity: 0.5; cursor: default; }
  .err { color: var(--err); font-size: 12px; }
</style>
