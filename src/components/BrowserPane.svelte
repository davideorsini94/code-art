<script lang="ts">
  import { onDestroy, tick, untrack } from 'svelte'
  import Icon from './Icon.svelte'
  import { tooltip } from '../lib/tooltip'
  import { browserSetBounds, browserSetVisible, browserSnapshot } from '../lib/ipc'
  import { overlays } from '../lib/browser/overlay.svelte'
  import { openExternal } from '../lib/external'
  import { browser } from '../lib/stores/browser.svelte'
  import type { Tab } from '../lib/stores/editor.svelte'

  /** Scheda del browser interno: barra (indietro, avanti, ricarica, indirizzo) e lo spazio sopra cui il core mette
   *  la WebView nativa della pagina. Montata per ogni scheda browser; `active` = è quella in vista. */
  let { tab, active }: { tab: Tab; active: boolean } = $props()

  const b = $derived(tab.browser!)
  let hole = $state<HTMLDivElement>()
  let field = $state<HTMLInputElement>()
  let draft = $state<string | null>(null) // testo che si sta scrivendo nella barra (null = mostra l'URL)
  let size = $state({ x: 0, y: 0, w: 0, h: 0 })

  const shown = $derived(active && size.w > 0 && size.h > 0)

  function measure() {
    if (!hole) return
    const r = hole.getBoundingClientRect()
    size = { x: r.x, y: r.y, w: r.width, h: r.height }
  }

  $effect(() => {
    if (!hole) return
    const ro = new ResizeObserver(() => measure())
    ro.observe(hole)
    window.addEventListener('resize', measure)
    measure()
    return () => {
      ro.disconnect()
      window.removeEventListener('resize', measure)
    }
  })

  // qualcosa dell'app (palette, menu, dialogo, avviso, suggerimento) cade nello spazio della pagina? Si controlla al
  // fotogramma dopo: i menu si posizionano appena montati
  let covered = $state(false)
  $effect(() => {
    void overlays.version
    const area = size
    requestAnimationFrame(() => (covered = overlays.covers(area)))
  })

  // istantanea mostrata al posto della pagina mentre è coperta (la vista nativa starebbe sopra all'elemento dell'app)
  let snap = $state<string | null>(null)
  /** Oltre questo tempo la pagina si nasconde anche senza istantanea: l'elemento dell'app non resta mai sotto. */
  const SNAP_WAIT = 300

  // la WebView nativa segue il segnaposto ed è visibile solo con la scheda in vista e niente sopra. Ogni giro
  // dell'effetto ha il suo numero: dopo un'attesa, un giro superato da uno più nuovo non tocca più nulla.
  let lastVisible: boolean | null = null
  let run = 0
  $effect(() => {
    const id = b.id
    if (!id) return
    const { x, y, w, h } = size
    const cover = shown && covered
    const visible = shown && !covered
    const mine = ++run
    void (async () => {
      if (cover && !untrack(() => snap)) {
        // prima l'istantanea, poi si nasconde (una vista nascosta darebbe un'immagine vuota); ma non oltre SNAP_WAIT
        const timeout = new Promise<null>((r) => setTimeout(() => r(null), SNAP_WAIT))
        const bytes = await Promise.race([browserSnapshot(id).catch(() => null), timeout])
        if (mine !== run) return
        if (bytes?.length) snap = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'image/png' }))
      }
      if (!cover && untrack(() => snap)) {
        URL.revokeObjectURL(untrack(() => snap)!)
        snap = null
      }
      if (visible) await browserSetBounds(id, x, y, w, h).catch(() => {})
      if (mine !== run) return
      if (visible !== lastVisible) {
        lastVisible = visible
        await browserSetVisible(id, visible).catch(() => {})
      }
    })()
  })

  onDestroy(() => {
    if (b.id) void browserSetVisible(b.id, false).catch(() => {})
    if (snap) URL.revokeObjectURL(snap)
  })

  // ⌘L dal menu nativo (anche con la tastiera dentro la pagina web)
  let seenRequests = browser.addressRequests
  $effect(() => {
    const n = browser.addressRequests
    if (n === seenRequests) return
    seenRequests = n
    if (active) void tick().then(() => {
      field?.focus()
      field?.select()
    })
  })

  // scheda vuota: si scrive subito l'indirizzo
  $effect(() => {
    if (active && !b.id) void tick().then(() => field?.focus())
  })

  function submit() {
    const text = (draft ?? b.url).trim()
    draft = null
    if (text) void browser.submit(tab.key, text)
  }

  function onkeydown(e: KeyboardEvent) {
    if (e.isComposing || e.keyCode === 229) return
    if (e.key === 'Enter') {
      e.preventDefault()
      submit()
      field?.blur()
    } else if (e.key === 'Escape') {
      draft = null
      field?.blur()
    }
  }

  function onWindowKey(e: KeyboardEvent) {
    if (!active || !e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || e.key.toLowerCase() !== 'l') return
    e.preventDefault()
    field?.focus()
    field?.select()
  }
</script>

<svelte:window onkeydown={onWindowKey} />

<div class="browser" class:hidden={!active}>
  <div class="bar">
    <button class="nav" aria-label="Indietro" use:tooltip={'Pagina precedente'} disabled={!b.id || !b.canBack} onclick={() => void browser.go(tab.key, 'back')}><Icon name="arrowLeft" size={15} /></button>
    <button class="nav" aria-label="Avanti" use:tooltip={'Pagina successiva'} disabled={!b.id || !b.canForward} onclick={() => void browser.go(tab.key, 'forward')}><Icon name="arrowRight" size={15} /></button>
    {#if b.loading}
      <button class="nav" aria-label="Interrompi" use:tooltip={'Interrompi il caricamento'} onclick={() => void browser.go(tab.key, 'stop')}><Icon name="x" size={15} /></button>
    {:else}
      <button class="nav" aria-label="Ricarica" use:tooltip={'Ricarica la pagina'} disabled={!b.id} onclick={() => void browser.go(tab.key, 'reload')}><Icon name="refresh" size={15} /></button>
    {/if}
    <input
      bind:this={field}
      class="address"
      aria-label="Indirizzo"
      placeholder="Scrivi un indirizzo o cerca"
      spellcheck="false"
      autocomplete="off"
      value={draft ?? b.url}
      oninput={(e) => (draft = (e.currentTarget as HTMLInputElement).value)}
      onfocus={(e) => (e.currentTarget as HTMLInputElement).select()}
      onblur={() => (draft = null)}
      {onkeydown}
    />
    <button class="nav" aria-label="Apri nel browser di sistema" use:tooltip={'Apri questa pagina nel browser di sistema'} disabled={!b.url} onclick={() => openExternal(b.url)}><Icon name="external" size={15} /></button>
  </div>
  {#if tab.message}<div class="err" role="alert">{tab.message}</div>{/if}
  <div class="hole" bind:this={hole}>
    {#if !b.id}<p class="empty">Scrivi un indirizzo nella barra in alto e premi Invio</p>{/if}
    {#if snap}<img class="snap" src={snap} alt="Istantanea della pagina" />{/if}
  </div>
</div>

<style>
  .browser { position: absolute; inset: 0; display: flex; flex-direction: column; background: var(--bg); }
  .browser.hidden { visibility: hidden; pointer-events: none; }
  .bar { display: flex; align-items: center; gap: 4px; padding: 6px 8px; border-bottom: 1px solid var(--edge); }
  .nav { flex: none; display: inline-flex; align-items: center; justify-content: center; width: 28px; height: 28px; border-radius: 8px; border: 1px solid transparent; background: none; color: var(--dim); cursor: pointer; }
  .nav:hover:not(:disabled) { color: var(--txt); background: var(--glass2); border-color: var(--edge); }
  .nav:disabled { opacity: 0.35; cursor: default; }
  .address { flex: 1; min-width: 0; height: 28px; padding: 0 10px; border-radius: 8px; border: 1px solid var(--edge); background: var(--well); color: var(--txt); font: inherit; font-size: 12.5px; outline: none; }
  .address:focus { border-color: var(--accent-line); }
  .err { padding: 6px 12px; font-size: 12px; color: var(--err); border-bottom: 1px solid var(--edge); }
  .hole { flex: 1; min-height: 0; position: relative; }
  .snap { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: fill; pointer-events: none; }
  .empty { margin: 0; position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; color: var(--faint); font-size: 13px; }
</style>
