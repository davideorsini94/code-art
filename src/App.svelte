<script lang="ts">
  import Titlebar from './components/Titlebar.svelte'
  import StatusBar from './components/StatusBar.svelte'
  import Rail from './components/Rail.svelte'
  import MissingFolder from './components/MissingFolder.svelte'
  import TrustBanner from './components/TrustBanner.svelte'
  import SidebarView from './components/SidebarView.svelte'
  import { ssh } from './lib/stores/ssh.svelte'
  import { db } from './lib/stores/db.svelte'
  import GitToast from './components/git/GitToast.svelte'
  import { sidebar, type SidebarViewId } from './lib/stores/sidebar.svelte'
  import EditorPane from './components/EditorPane.svelte'
  import TerminalPane from './components/TerminalPane.svelte'
  import ClaudeMissing from './components/ClaudeMissing.svelte'
  import ConvPane from './components/ConvPane.svelte'
  import Palette from './components/Palette.svelte'
  import CloneDialog from './components/CloneDialog.svelte'
  import { github } from './lib/stores/github.svelte'
  import { palette } from './lib/palette/state.svelte'
  import { hooks } from './lib/palette/search'
  import { browser } from './lib/stores/browser.svelte'
  import { limits } from './lib/stores/limits.svelte'
  import { runMenuKey, type MenuKey } from './lib/menukeys'
  import { listenProject } from './lib/events'
  import { conversations } from './lib/stores/conversations.svelte'
  import { chat } from './lib/stores/chat.svelte'
  import { projectStore } from './lib/stores/project.svelte'
  import { editorSetDirty, projectPickAndOpen } from './lib/ipc'
  import { editor } from './lib/stores/editor.svelte'
  import { search } from './lib/stores/search.svelte'
  import { models } from './lib/stores/models.svelte'
  import { guardWindowDrops } from './lib/dropguard'
  import { onMount, untrack } from 'svelte'
  import { onFindKey } from './lib/find/zones'
  import { remote } from './lib/stores/remote.svelte'
  import { terminals } from './lib/stores/terminals.svelte'
  import { tooltip } from './lib/tooltip'
  import { clampWidths, editorColumnShown, gridTemplate, loadLayout, saveLayout, MIN_WIDTH, type ResizableCol } from './lib/layout'

  let claudeFound = $state(false)

  // il core chiede conferma alla chiusura o all'uscita se ci sono file non salvati
  $effect(() => {
    const n = editor.dirtyCount
    if (projectStore.project) void editorSetDirty(n).catch(() => {})
  })

  // file o link rilasciati fuori dalle zone di rilascio non devono far navigare la WebView (anche nel benvenuto)
  onMount(() => guardWindowDrops())
  // ⌘F: barra di ricerca del riquadro con il fuoco (terminale, chat, anteprima .md); nell'editor resta quella di Monaco
  onMount(() => {
    window.addEventListener('keydown', onFindKey)
    return () => window.removeEventListener('keydown', onFindKey)
  })

  let unlistenMenu: (() => void) | undefined
  onMount(() => {
    void projectStore.load().then(() => {
      const p = projectStore.project
      if (!p) return
      sidebar.bind(p.id)
      void remote.init(p.id)
      // una volta per finestra: gli eventi delle conversazioni arrivano anche a colonna chiusa
      void chat.start(p.id)
      void conversations.start(p.id)
      void browser.start(p.id)
      void limits.start(p.id)
      models.start()
      // scorciatoie dal menu nativo (valgono anche con la tastiera in una pagina del browser interno)
      void listenProject<MenuKey>('menu:key', p.id, (ev) => runMenuKey(ev.payload)).then((u) => (unlistenMenu = u))
      void ssh.init()
      void db.init()
    })
    return () => {
      chat.stop()
      conversations.stop()
      browser.stop()
      models.stop()
      limits.stop()
      unlistenMenu?.()
    }
  })

  const initial = loadLayout()
  // un layout salvato su uno schermo più grande non deve spingere l'editor fuori dalla finestra
  let widths = $state(clampWidths(initial.widths, initial.collapsed, window.innerWidth))
  let collapsed = $state(new Set<string>(initial.collapsed))

  $effect(() => {
    saveLayout({ widths: { ...widths }, collapsed: [...collapsed] as ResizableCol[] })
  })

  function toggle(col: ResizableCol) {
    const next = new Set(collapsed)
    if (next.has(col)) next.delete(col)
    else next.add(col)
    collapsed = next
  }

  const cols: { col: ResizableCol; label: string }[] = [
    { col: 'sidebar', label: 'Pannello laterale' },
    { col: 'conv', label: 'Conversazione' },
  ]

  // area dei file: chiusa senza file aperti né terminali (lo spazio va alla colonna accanto)
  const hasFiles = $derived(editor.tabs.length > 0)
  const editorCol = $derived(editorColumnShown([...collapsed] as ResizableCol[], hasFiles || terminals.visible))
  const template = $derived(gridTemplate(widths, [...collapsed] as ResizableCol[], editorCol))

  // con file aperti il terminale prende la metà inferiore dell'area (a ogni apertura); senza file, tutta l'area
  let termFrac = $state(0.5)
  let editorSection = $state<HTMLElement>()
  const MIN_TERM = 100
  let termWasVisible = false
  $effect(() => {
    if (terminals.visible && !termWasVisible) termFrac = 0.5
    termWasVisible = terminals.visible
  })

  // ⌃` mostra/nasconde il terminale (in fase di cattura: vale anche con il focus dentro xterm)
  onMount(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey && !e.metaKey && !e.altKey && (e.key === '`' || e.code === 'Backquote')) {
        e.preventDefault()
        e.stopPropagation()
        terminals.toggle()
      }
    }
    window.addEventListener('keydown', onKey, true)
    hooks.toggleTerminal = () => terminals.toggle()
    hooks.revealSidebar = () => {
      if (collapsed.has('sidebar')) toggle('sidebar')
    }
    return () => window.removeEventListener('keydown', onKey, true)
  })

  // aprire una conversazione (dall'elenco, da una notifica, dalla palette) riapre la sua colonna se era chiusa
  let shownId: string | null = null
  $effect(() => {
    const id = conversations.activeId
    if (id && id !== shownId && untrack(() => collapsed.has('conv'))) toggle('conv')
    shownId = id
  })

  // ⌘⇧E Esplora, ⌘⇧F Cerca, ⌘⇧G Git, ⌘⇧C Conversazioni, ⌘⇧S SSH, ⌘⇧D Database, ⌘, Impostazioni: aprono il pannello
  // laterale su quella vista (anche con il focus in Monaco o xterm)
  onMount(() => {
    const views: Record<string, SidebarViewId> = { e: 'files', f: 'search', g: 'git', c: 'convs', s: 'ssh', d: 'db' }
    const onKey = (e: KeyboardEvent) => {
      if (!e.metaKey || e.ctrlKey || e.altKey || !projectStore.project) return
      const view = e.shiftKey ? views[e.key.toLowerCase()] : e.key === ',' ? 'settings' : undefined
      if (!view) return
      e.preventDefault()
      e.stopPropagation()
      if (view === 'search') {
        // testo selezionato (una sola riga) nell'editor con il focus: diventa la ricerca
        const sel = editor.activeSelection?.().trim() ?? ''
        if (sel && !sel.includes('\n') && sel.length <= 200) search.setText(sel, true)
        search.focusTick++
      }
      sidebar.setView(view)
      if (collapsed.has('sidebar')) toggle('sidebar')
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  })

  // ⌘P file, ⌘⇧P comandi, ⌘K tutto (in fase di cattura: vale anche con il focus in Monaco o xterm)
  onMount(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.metaKey || e.ctrlKey || e.altKey || !projectStore.project) return
      const k = e.key.toLowerCase()
      const mode = k === 'k' && !e.shiftKey ? 'all' : k === 'p' ? (e.shiftKey ? 'commands' : 'files') : null
      if (!mode) return
      e.preventDefault()
      e.stopPropagation()
      palette.show(mode)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  })

  function startTermResize(e: PointerEvent) {
    const total = editorSection?.clientHeight ?? 0
    if (total <= 2 * MIN_TERM) return
    const startY = e.clientY
    const startH = termFrac * total
    const move = (ev: PointerEvent) => {
      termFrac = Math.min(total - MIN_TERM, Math.max(MIN_TERM, startH - (ev.clientY - startY))) / total
    }
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  function startResize(e: PointerEvent, col: ResizableCol) {
    const startX = e.clientX
    const startW = widths[col]
    const move = (ev: PointerEvent) => {
      widths[col] = Math.max(MIN_WIDTH, startW + ev.clientX - startX)
    }
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }
</script>

<div class="app">
  <Titlebar />
  {#if projectStore.loaded && !projectStore.project}
    <main class="welcome">
      <div class="glass welcome-box">
        <h1>Code Art</h1>
        <button use:tooltip={{ text: 'Scegli una cartella da aprire come progetto', shortcut: '⌘O' }} onclick={() => projectPickAndOpen()}>Apri cartella</button>
        <button use:tooltip={'Scegli un tuo repository GitHub da clonare e aprire'} onclick={() => (github.cloneOpen = true)}>Clona da GitHub…</button>
      </div>
    </main>
  {:else}
  <TrustBanner />
  <GitToast panelVisible={sidebar.view === 'git' && !collapsed.has('sidebar')} />
  <main class="body" style:grid-template-columns={template}>
    <div class="slot rail"><Rail {collapsed} ontoggle={toggle} /></div>
    {#each cols as { col, label } (col)}
      {#if !collapsed.has(col)}
        <section class="col" data-slot={col} aria-label={label}>
          {#if col === 'sidebar'}<SidebarView />{/if}
          {#if col === 'conv'}
            <ClaudeMissing onresult={(f) => (claudeFound = f)} />
            {#if claudeFound}<ConvPane />{/if}
          {/if}
        </section>
        <!-- svelte-ignore a11y_no_static_element_interactions -->
        <div class="handle" use:tooltip={'Trascina per ridimensionare la colonna'} onpointerdown={(e) => startResize(e, col)}></div>
      {:else}
        <span></span><span></span>
      {/if}
    {/each}
    <section class="col editor" class:hidden={!editorCol} data-slot="editor" aria-label="Editor" bind:this={editorSection}>
      <div class="editor-area" class:hidden={!hasFiles && terminals.visible}><EditorPane /></div>
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <div class="vhandle" class:hidden={!terminals.visible || !hasFiles} use:tooltip={'Trascina per ridimensionare il terminale'} onpointerdown={startTermResize}></div>
      <div class="term-area" class:hidden={!terminals.visible} class:full={!hasFiles} style:height={hasFiles ? `${termFrac * 100}%` : null}>
        <TerminalPane visible={terminals.visible} />
      </div>
    </section>
  </main>
  <StatusBar />
  {/if}
  <MissingFolder />
  <Palette />
  <CloneDialog />
</div>

<style>
  .app { display: flex; flex-direction: column; height: 100%; }
  /* finestra piatta come IntelliJ: colonne attaccate, una sola linea da 1px fra l'una e l'altra */
  .body { flex: 1; min-height: 0; display: grid; }
  .col { min-width: 0; overflow: hidden; padding: 12px; background: var(--surface-1); }
  .col[data-slot='sidebar'] { padding: 0; }
  .col.editor { padding: 0; display: flex; flex-direction: column; }
  .editor-area { flex: 1; min-height: 0; }
  .term-area { flex: none; min-height: 0; }
  .term-area.full { flex: 1; }
  .vhandle { flex: none; height: 1px; background: var(--edge-soft); cursor: row-resize; position: relative; z-index: 1; }
  .vhandle::after { content: ''; position: absolute; inset: -3px 0; }
  .vhandle:hover { background: var(--accent-line); }
  .hidden, .col.editor.hidden { display: none; }
  .slot.rail { display: contents; }
  .welcome { flex: 1; display: grid; place-items: center; }
  .welcome-box { padding: 32px 48px; display: flex; flex-direction: column; align-items: center; gap: 16px; }
  .welcome-box h1 { margin: 0; font-size: 22px; }
  .welcome-box button {
    padding: 8px 20px;
    border-radius: 8px;
    border: 1px solid var(--edge-soft);
    background: var(--glass);
    color: inherit;
    cursor: pointer;
  }
  /* la linea fra due colonne è la maniglia: area di presa invisibile più larga, si illumina al passaggio */
  .handle { background: var(--edge-soft); cursor: col-resize; position: relative; z-index: 2; }
  .handle::after { content: ''; position: absolute; inset: 0 -3px; }
  .handle:hover { background: var(--accent-line); }
</style>
