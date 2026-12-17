<script lang="ts">
  import Icon from './Icon.svelte'
  import { tooltip } from '../lib/tooltip'

  /** Barra ⌘F comune a terminale, chat e anteprima `.md`. Chi la usa cerca e passa indietro `index` (-1 = nessuna
   *  occorrenza attiva) e `total`; `focusToken` cambia a ogni ⌘F per riportare il fuoco nel campo. */
  let {
    index,
    total,
    focusToken = 0,
    onquery,
    onnext,
    onprev,
    onclose,
  }: {
    index: number
    total: number
    focusToken?: number
    onquery: (q: string, caseSensitive: boolean) => void
    onnext: () => void
    onprev: () => void
    onclose: () => void
  } = $props()

  let input = $state<HTMLInputElement>()
  let q = $state('')
  let cs = $state(false)

  $effect(() => {
    void focusToken
    input?.focus()
    input?.select()
  })

  const count = $derived(!q ? '' : total === 0 ? 'Nessun risultato' : index >= 0 ? `${index + 1} di ${total}` : `${total} risultat${total === 1 ? 'o' : 'i'}`)

  // un clic sui pulsanti non toglie il fuoco al campo: Invio ed Esc continuano a funzionare
  const keep = (e: MouseEvent) => e.preventDefault()

  function onkeydown(e: KeyboardEvent) {
    if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault()
      if (e.shiftKey) onprev()
      else onnext()
    } else if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      onclose()
    }
  }
</script>

<div class="find glass-strong" role="search" data-find-ignore>
  <input bind:this={input} type="search" aria-label="Cerca" placeholder="Cerca" spellcheck="false" autocomplete="off" value={q}
    oninput={(e) => { q = e.currentTarget.value; onquery(q, cs) }} {onkeydown} />
  <button class="tog" onmousedown={keep} class:on={cs} aria-pressed={cs} aria-label="Maiuscole/minuscole" use:tooltip={'Distingui maiuscole e minuscole'}
    onclick={() => { cs = !cs; onquery(q, cs); input?.focus() }}>Aa</button>
  <span class="count" data-testid="find-count" aria-live="polite">{count}</span>
  <button aria-label="Precedente" onmousedown={keep} use:tooltip={{ text: 'Occorrenza precedente', shortcut: '⇧↵' }} disabled={total === 0} onclick={onprev}><Icon name="arrowUp" size={13} /></button>
  <button aria-label="Successiva" onmousedown={keep} use:tooltip={{ text: 'Occorrenza successiva', shortcut: '↵' }} disabled={total === 0} onclick={onnext}><Icon name="arrowDown" size={13} /></button>
  <button aria-label="Chiudi ricerca" onmousedown={keep} use:tooltip={{ text: 'Chiudi la ricerca', shortcut: 'Esc' }} onclick={onclose}><Icon name="x" size={13} /></button>
</div>

<style>
  .find {
    position: absolute; top: 6px; right: 12px; z-index: 30; display: flex; align-items: center; gap: 2px;
    padding: 3px 4px 3px 8px; border-radius: 9px; font-size: 12px; box-shadow: var(--panel-shadow);
  }
  input { width: 180px; background: none; border: 0; outline: 0; color: var(--txt); font: inherit; }
  input::placeholder { color: var(--faint); }
  input::-webkit-search-cancel-button { display: none; }
  .count { min-width: 72px; text-align: right; padding: 0 6px; color: var(--dim); font-size: 11.5px; font-variant-numeric: tabular-nums; white-space: nowrap; }
  button { display: grid; place-items: center; min-width: 22px; height: 22px; padding: 0 4px; border-radius: 6px; border: 1px solid transparent; background: none; color: var(--dim); font: inherit; font-size: 11.5px; cursor: default; }
  button:hover:not(:disabled) { background: var(--glass); color: var(--txt); }
  button:disabled { opacity: 0.4; }
  .tog.on { background: var(--accent-soft); border-color: var(--accent-line); color: var(--txt); }
</style>
