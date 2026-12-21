<script lang="ts">
  import Icon from './Icon.svelte'
  import { onDestroy, untrack } from 'svelte'
  import { editor, type Tab } from '../lib/stores/editor.svelte'
  import { projectStore } from '../lib/stores/project.svelte'
  import { iconFor } from '../lib/fileicons'
  import { isBinaryViewer, type MarkdownMode } from '../lib/viewers'
  import { previewPolicy } from '../lib/md-policy'
  import FileIcon from './FileIcon.svelte'
  import { tooltip } from '../lib/tooltip'
  import { relativeToFolders } from '../lib/conv/paths'
  import { lspStore } from '../lib/stores/lsp.svelte'
  import { ssh } from '../lib/stores/ssh.svelte'
  import { LANG_LABEL, languageForPath } from '../lib/lsp/languages'
  import InfoToast from './InfoToast.svelte'
  import QueryTab from './db/QueryTab.svelte'
  import BrowserPane from './BrowserPane.svelte'
  import { db } from '../lib/stores/db.svelte'
  import { parseConflicts, resolveEdit, type Conflict, type Pick } from '../lib/conflicts'

  type Monaco = typeof import('monaco-editor')
  type IModel = import('monaco-editor').editor.ITextModel
  type ICode = import('monaco-editor').editor.IStandaloneCodeEditor
  type IDiff = import('monaco-editor').editor.IStandaloneDiffEditor

  let monaco = $state.raw<Monaco | null>(null)
  let mainEl = $state<HTMLDivElement>()
  let splitEl = $state<HTMLDivElement>()
  let diffEl = $state<HTMLDivElement>()
  let main: ICode | undefined
  let second: ICode | undefined
  let diffEd: IDiff | undefined
  // modelli per id di tab (stabile dopo rinomina); il testo non viene mai copiato nello store a ogni tasto
  type Entry = { model: IModel; path: string; rev: number; savedVersion: number }
  const models = new Map<number, Entry>()
  type DiffEntry = { pair: [IModel, IModel]; rev: number; savedVersion: number; editable: boolean }
  const diffModels = new Map<number, DiffEntry>()

  const active = $derived(editor.activeTab)
  // cartella non fidata: editor in sola lettura, niente salvataggio (il core rifiuta comunque)
  const readOnly = $derived(projectStore.untrusted.length > 0)
  const isTextTab = (t: Tab) => !t.query && !t.browser && !t.diff && (t.viewer === 'text' || t.viewer === 'markdown') && !t.error
  // markdown: Anteprima (predefinita), Modifica o Affiancate; ricordato per file
  const mdActive = $derived(active && active.viewer === 'markdown' && !active.error && !active.diff ? active : undefined)
  const mdMode = $derived<MarkdownMode>(mdActive ? editor.modeOf(mdActive.path) : 'edit')
  const showCode = $derived(!!active && isTextTab(active) && (!mdActive || mdMode !== 'preview'))
  // barra di stato: cursore solo con il testo visibile; al cambio di scheda si rilegge dopo il cambio di modello
  $effect(() => {
    const on = showCode
    void editor.active
    void monaco // l'editor nasce dopo il caricamento di Monaco: si rilegge allora
    if (!on) {
      editor.cursor = null
      return
    }
    queueMicrotask(() => {
      const p = main?.getPosition()
      editor.cursor = showCode && p ? { line: p.lineNumber, col: p.column } : null
    })
  })
  const showPreview = $derived(!!mdActive && mdMode !== 'edit')
  const showBinary = $derived(!!active && !active.query && !active.diff && !active.remote && (active.viewer === 'binary' || active.error === 'too_large' || active.error === 'not_text'))
  const showViewer = $derived(!!active && !active.query && !active.diff && !active.error && isBinaryViewer(active.viewer) && active.viewer !== 'binary')
  const MODES: [MarkdownMode, string, string][] = [['preview', 'Anteprima', 'Mostra solo l\'anteprima'], ['edit', 'Modifica', 'Mostra solo il codice'], ['split', 'Affiancate', 'Codice e anteprima affiancati']]

  $effect(() => {
    const pid = projectStore.project?.id
    if (pid) editor.watch(pid)
  })

  // testo dell'anteprima markdown: quello corrente dell'editor (modifiche non salvate comprese), con 150 ms di attesa
  let mdText = $state('')
  let modelTick = $state(0)
  // documenti grandi: il render è sincrono, quindi l'anteprima si fa solo su richiesta (una volta, poi "Aggiorna")
  const policy = $derived(previewPolicy(mdText.length))
  let manual = $state<{ id: number; text: string } | null>(null)
  function renderNow() {
    const t = mdActive
    if (!t) return
    manual = { id: t.id, text: models.get(t.id)?.model.getValue() ?? t.baseText }
  }
  $effect(() => {
    const t = mdActive
    void modelTick
    if (!t || mdMode === 'edit') return
    const entry = models.get(t.id)
    if (!entry) {
      mdText = t.baseText
      return
    }
    mdText = entry.model.getValue()
    let timer: ReturnType<typeof setTimeout> | undefined
    const sub = entry.model.onDidChangeContent(() => {
      clearTimeout(timer)
      timer = setTimeout(() => (mdText = entry.model.getValue()), Math.max(150, untrack(() => policy.debounceMs)))
    })
    return () => {
      clearTimeout(timer)
      sub.dispose()
    }
  })

  // ⌘S a livello di finestra per la scheda attiva modificabile (anche con il focus nell'albero, su una scheda o con la
  // sola anteprima in vista). Con il focus in Monaco salva il suo comando: qui niente, per non salvare due volte.
  function onWindowKey(e: KeyboardEvent) {
    if (!e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || e.key.toLowerCase() !== 's') return
    if (e.defaultPrevented || (document.activeElement as Element | null)?.closest?.('.monaco-editor')) return
    const t = editor.activeTab
    if (!t || !(isTextTab(t) || t.diff?.editable)) return
    e.preventDefault()
    void editor.save(t.path, t.key).catch(() => {})
  }

  // richiesta di una scheda query dal pannello Database: si apre e si azzera
  $effect(() => {
    const req = db.pendingQuery
    if (!req) return
    db.pendingQuery = null
    untrack(() => editor.openQuery(req))
  })

  // Monaco si carica solo quando si apre il primo file di testo
  $effect(() => {
    if (editor.tabs.some((t) => t.diff || isTextTab(t)) && !monaco) {
      void import('../lib/monaco').then((m) => (monaco = m.monaco))
    }
  })

  const options = {
    theme: 'codeart',
    automaticLayout: true,
    minimap: { enabled: true },
    fontSize: 13,
    fontFamily: 'ui-monospace, Menlo, monospace',
    scrollBeyondLastLine: false,
    smoothScrolling: !matchMedia('(prefers-reduced-motion: reduce)').matches,
  } as const

  function addSave(ed: ICode, m: Monaco) {
    ed.addCommand(m.KeyMod.CtrlCmd | m.KeyCode.KeyS, () => {
      const t = editor.activeTab
      if (t) void editor.save(t.path, t.key)
    })
  }

  $effect(() => {
    if (!monaco || !mainEl || !diffEl || main) return
    main = monaco.editor.create(mainEl, { ...options, readOnly })
    addSave(main, monaco)
    const ed = main
    editor.activeSelection = () => {
      const sel = ed.getSelection()
      const model = ed.getModel()
      return ed.hasTextFocus() && sel && model && !sel.isEmpty() ? model.getValueInRange(sel) : ''
    }
    // posizione del cursore per la barra di stato
    ed.onDidChangeCursorPosition((e) => {
      if (showCode) editor.cursor = { line: e.position.lineNumber, col: e.position.column }
    })
    diffEd = monaco.editor.createDiffEditor(diffEl, { ...options, readOnly: true, originalEditable: false, renderSideBySide: true })
    addSave(diffEd.getModifiedEditor(), monaco)
  })

  $effect(() => {
    if (!monaco || !splitEl) return
    if (editor.split && !second) {
      second = monaco.editor.create(splitEl, { ...options, readOnly, minimap: { enabled: false } })
      addSave(second, monaco)
    } else if (!editor.split && second) {
      second.dispose()
      second = undefined
    }
  })

  $effect(() => {
    const ro = readOnly
    if (!monaco) return
    main?.updateOptions({ readOnly: ro })
    second?.updateOptions({ readOnly: ro })
  })

  function ensureModel(m: Monaco, t: Tab) {
    let entry = models.get(t.id)
    if (entry && entry.path !== t.path) {
      // file rinominato/spostato: nuovo modello (lingua dal nuovo nome) con il testo corrente, modifiche comprese
      const text = entry.model.getValue()
      entry.model.dispose()
      models.delete(t.id)
      entry = undefined
      return create(m, t, text, t.dirty)
    }
    if (!entry) return create(m, t, t.baseText, false)
    if (entry.rev !== t.rev) {
      // ricarica da disco: unico caso in cui si spinge testo nel modello
      entry.model.setValue(t.baseText)
      entry.rev = t.rev
      entry.savedVersion = entry.model.getAlternativeVersionId()
      editor.setDirty(t.id, false)
    }
    return entry.model
  }

  function ensureDiff(m: Monaco, t: Tab) {
    const d = t.diff!
    let entry = diffModels.get(t.id)
    if (!entry) {
      const orig = m.editor.createModel(d.before, undefined, m.Uri.parse(`codeart-diff:before${t.path}`))
      const mod = m.editor.createModel(d.after, undefined, m.Uri.parse(`codeart-diff:after${t.path}`))
      const e: DiffEntry = { pair: [orig, mod], rev: t.rev, savedVersion: mod.getAlternativeVersionId(), editable: !!d.editable }
      diffModels.set(t.id, e)
      entry = e
      if (d.editable) {
        // stesso tracciamento di un file: sporco = versione diversa dall'ultima salvata
        const id = t.id
        mod.onDidChangeContent(() => editor.setDirty(id, mod.getAlternativeVersionId() !== e.savedVersion))
        editor.bind(id, {
          snapshot: () => {
            const v = mod.getAlternativeVersionId()
            return { text: mod.getValue(), commit: () => { e.savedVersion = v; editor.setDirty(id, mod.getAlternativeVersionId() !== v) } }
          },
        })
      }
    } else if (entry.editable && entry.rev !== t.rev) {
      // ricarica da disco
      entry.pair[1].setValue(t.baseText)
      entry.rev = t.rev
      entry.savedVersion = entry.pair[1].getAlternativeVersionId()
      editor.setDirty(t.id, false)
    }
  }

  // LSP: modulo caricato al primo file di Python, Java, Go o Rust; il lato originale di un diff non passa di qui
  let lspMod: typeof import('../lib/lsp/runtime') | null = null
  function lspAttach(m: Monaco, model: IModel, path: string) {
    if (!languageForPath(path)) return
    void import('../lib/lsp/runtime').then((r) => {
      lspMod = r
      if (!model.isDisposed?.()) r.attach(m, model, path) // scheda chiusa durante il primo import(): niente
    })
  }
  onDestroy(() => lspMod?.dispose())
  const lspLang = $derived(active && !active.remote && isTextTab(active) ? languageForPath(active.path) : null)
  const lspInfo = $derived(lspLang ? lspStore.status[lspLang] : undefined)
  const lspTip = $derived(
    !lspLang || !lspInfo ? '' : lspInfo.state === 'pronto' ? `${LANG_LABEL[lspLang]}: language server pronto` : lspInfo.state === 'avvio' ? `${LANG_LABEL[lspLang]}: avvio del language server…` : (lspInfo.detail ?? `${LANG_LABEL[lspLang]}: language server fermo`),
  )

  function create(m: Monaco, t: Tab, text: string, dirty: boolean) {
    // file del server: URI `ssh://<server>/<percorso>` (mai in collisione con i file locali) e niente language server
    const uri = t.remote ? m.Uri.from({ scheme: 'ssh', authority: t.remote.serverId, path: t.path }) : m.Uri.file(t.path)
    const model = m.editor.createModel(text, undefined, uri)
    if (!t.remote) lspAttach(m, model, t.path)
    const entry: Entry = { model, path: t.path, rev: t.rev, savedVersion: dirty ? -1 : model.getAlternativeVersionId() }
    models.set(t.id, entry)
    const id = t.id
    model.onDidChangeContent(() => editor.setDirty(id, model.getAlternativeVersionId() !== entry.savedVersion))
    editor.bind(id, {
      snapshot: () => {
        const v = model.getAlternativeVersionId()
        return { text: model.getValue(), commit: () => { entry.savedVersion = v; editor.setDirty(id, model.getAlternativeVersionId() !== v); lspMod?.didSave(model) } }
      },
    })
    return model
  }

  // sincronizza modelli e editor con le tab
  $effect(() => {
    const m = monaco
    if (!m || !main) return
    const modelsBefore = models.size
    const live = new Set(editor.tabs.filter(isTextTab).map((t) => t.id))
    for (const [id, e] of models) {
      if (!live.has(id)) {
        e.model.dispose()
        models.delete(id)
        editor.bind(id, null)
      }
    }
    const liveDiff = new Set(editor.tabs.filter((t) => t.diff).map((t) => t.id))
    for (const [id, pair] of diffModels) {
      if (!liveDiff.has(id)) {
        pair.pair.forEach((x) => x.dispose())
        diffModels.delete(id)
        editor.bind(id, null)
      }
    }
    for (const t of editor.tabs) {
      if (t.error || (!t.diff && !isTextTab(t))) continue
      if (t.diff) {
        ensureDiff(m, t)
        continue
      }
      ensureModel(m, t)
    }
    if (models.size !== modelsBefore) modelTick++
    const a = editor.activeTab
    if (a && isTextTab(a)) {
      const model = models.get(a.id)?.model
      if (model) {
        if (main.getModel() !== model) main.setModel(model)
        if (second && second.getModel() !== model) second.setModel(model)
      }
    } else if (a?.diff) {
      const entry = diffModels.get(a.id)
      if (entry) {
        // solo il lato modificato di un diff "modificabile" (cartella di lavoro) accetta tasti; l'originale mai
        diffEd?.updateOptions({ readOnly: !(a.diff.editable && !readOnly), originalEditable: false })
        diffEd?.setModel({ original: entry.pair[0], modified: entry.pair[1] })
      }
    }
  })

  // conflitti di unione del file attivo: decorazioni, riga di azioni sopra ogni conflitto (view zone costruita con nodi DOM) e contatore
  let conflicts = $state.raw<Conflict[]>([])
  let zoneIds: string[] = []
  let decos: import('monaco-editor').editor.IEditorDecorationsCollection | undefined

  let repaint: (() => void) | undefined

  function pickConflict(model: IModel, c: Conflict, pick: Pick) {
    if (readOnly) return
    // la vista può essere indietro di qualche istante: si lavora sul conflitto corrente (stessa riga di inizio e stessi lati)
    const text = model.getValue()
    const now = parseConflicts(text).find((x) => x.start === c.start && x.ours === c.ours && x.theirs === c.theirs)
    if (!now) return
    const e = resolveEdit(text, now, pick)
    // una sola voce di annullamento: ⌘Z toglie la scelta e nient'altro (né batte-e-ribatti dell'utente)
    model.pushStackElement()
    model.pushEditOperations([], [{ range: { startLineNumber: e.startLine, startColumn: 1, endLineNumber: e.endLine, endColumn: e.endColumn }, text: e.text }], () => null)
    model.pushStackElement()
    repaint?.()
  }

  function actionsNode(model: IModel, c: Conflict) {
    const row = document.createElement('div')
    row.className = 'ca-conflict-actions'
    const defs: [Pick, string, string][] = [['ours', 'Tieni la tua', 'Tieni la versione del tuo branch'], ['theirs', 'Tieni l\'altra', 'Tieni la versione in arrivo'], ['both', 'Tieni entrambe', 'Tieni entrambe le versioni, la tua per prima']]
    for (const [pick, label, tip] of defs) {
      const b = document.createElement('button')
      b.type = 'button'
      b.textContent = label
      b.title = tip
      b.addEventListener('click', () => pickConflict(model, c, pick))
      row.appendChild(b)
    }
    return row
  }

  function paintConflicts(ed: ICode, model: IModel) {
    const text = model.getValue()
    const cs = text.includes('<<<<<<<') ? parseConflicts(text) : []
    conflicts = cs
    const line = (a: number, b: number, cls: string) => ({ range: { startLineNumber: a, startColumn: 1, endLineNumber: b, endColumn: 1 }, options: { isWholeLine: true, className: cls } })
    const list = cs.flatMap((c) => [
      line(c.start, c.start, 'ca-conflict-mark'),
      line(c.start + 1, (c.base ?? c.mid) - 1, 'ca-conflict-ours'),
      ...(c.base ? [line(c.base, c.mid - 1, 'ca-conflict-base')] : []),
      line(c.mid, c.mid, 'ca-conflict-mark'),
      line(c.mid + 1, c.end - 1, 'ca-conflict-theirs'),
      line(c.end, c.end, 'ca-conflict-mark'),
    ].filter((d) => d.range.startLineNumber <= d.range.endLineNumber))
    decos ??= ed.createDecorationsCollection()
    decos.set(list)
    ed.changeViewZones((acc) => {
      zoneIds.forEach((id) => acc.removeZone(id))
      zoneIds = (readOnly ? [] : cs).map((c) => acc.addZone({ afterLineNumber: c.start - 1, heightInPx: 26, domNode: actionsNode(model, c) }))
    })
  }

  $effect(() => {
    const m = monaco
    void modelTick
    const t = active
    const model = t && isTextTab(t) ? models.get(t.id)?.model : undefined
    if (!m || !main || !model) {
      conflicts = []
      return
    }
    const ed = main
    paintConflicts(ed, model)
    // modifiche a raffica: si ridisegna dopo 150 ms; subito dopo una scelta
    let timer: ReturnType<typeof setTimeout> | undefined
    repaint = () => {
      clearTimeout(timer)
      paintConflicts(ed, model)
    }
    const sub = model.onDidChangeContent(() => {
      clearTimeout(timer)
      timer = setTimeout(() => paintConflicts(ed, model), 150)
    })
    return () => {
      clearTimeout(timer)
      repaint = undefined
      sub.dispose()
      decos?.clear()
      ed.changeViewZones((acc) => zoneIds.forEach((id) => acc.removeZone(id)))
      zoneIds = []
    }
  })

  /** Dal cursore: il primo conflitto che inizia dopo (↓) o l'ultimo che inizia prima (↑), girando intorno. */
  function jump(dir: 1 | -1) {
    if (!main || conflicts.length === 0) return
    const line = main.getPosition()?.lineNumber ?? 1
    const c = dir === 1 ? (conflicts.find((x) => x.start > line) ?? conflicts[0]) : ([...conflicts].reverse().find((x) => x.start < line) ??conflicts[conflicts.length - 1])
    main.setPosition({ lineNumber: c.start, column: 1 })
    main.revealLineInCenter(c.start)
    main.focus()
  }

  // "Apri su riga/colonna" (risultati di ricerca): dopo la sincronizzazione dei modelli, quando quello della scheda è nell'editor
  $effect(() => {
    const r = editor.reveal
    void modelTick
    if (!r || !main || !monaco) return
    const t = active
    if (!t || t.key !== r.key || !isTextTab(t)) return
    const model = models.get(t.id)?.model
    if (!model || main.getModel() !== model) return
    const pos = model.validatePosition({ lineNumber: r.line, column: r.col })
    main.setPosition(pos)
    main.revealPositionInCenter(pos)
    main.focus()
    editor.reveal = null
  })
</script>

<svelte:window onkeydown={onWindowKey} />

<div class="pane">
  <div class="tabs" role="tablist">
    {#each editor.tabs as t (t.id)}
      <div class="tab" class:on={t.key === editor.active} role="tab" use:tooltip={t.browser ? t.browser.url || 'Nuova scheda del browser' : t.query ? `${db.connections.find((c) => c.id === t.query!.connectionId)?.name ?? 'Connessione'} · ${t.name}` : t.remote ? `${ssh.servers.find((x) => x.id === t.remote!.serverId)?.name ?? 'server'}:${t.path}` : t.diff ? `Modifiche: ${relativeToFolders(t.path, projectStore.project?.folders ?? [])}` : relativeToFolders(t.path, projectStore.project?.folders ?? [])} aria-selected={t.key === editor.active} tabindex="0"
        onclick={() => (editor.active = t.key)} onkeydown={(e) => e.key === 'Enter' && (editor.active = t.key)}
        onauxclick={(e) => { if (e.button === 1) { e.preventDefault(); editor.requestClose(t.key) } }}>
        {#if t.browser}<span class="ticon"><Icon name="globe" size={14} /></span>{:else if t.query}<span class="ticon"><Icon name="database" size={14} /></span>{:else if !t.diff}{@const spec = iconFor(t.name, false, false)}<span class="ticon"><FileIcon id={spec.id} dim={spec.dim} size={14} /></span>{/if}
        <span class="tname">{t.name}</span>
        {#if t.dirty}<span class="dot" role="img" use:tooltip={{ text: 'Modifiche non salvate', shortcut: '⌘S' }}></span>{/if}
        <button class="x" aria-label="Chiudi {t.name}" use:tooltip={'Chiudi scheda'} onclick={(e) => { e.stopPropagation(); editor.requestClose(t.key) }}><Icon name="x" size={14} /></button>
      </div>
    {/each}
    <span class="grow"></span>
    {#if lspLang && lspInfo && showCode}
      <span class="lsp" role="status" use:tooltip={lspTip}>{LANG_LABEL[lspLang]} <span class="ldot {lspInfo.state}" role="img" aria-label={lspInfo.state}>●</span></span>
    {/if}
    {#if conflicts.length > 0 && showCode}
      <span class="conf" role="group" aria-label="Conflitti di unione">
        <span class="conf-n">{conflicts.length} {conflicts.length === 1 ? 'conflitto' : 'conflitti'}</span>
        <button aria-label="Conflitto precedente" use:tooltip={'Vai al conflitto precedente'} onclick={() => jump(-1)}><Icon name="chevronUp" size={14} /></button>
        <button aria-label="Conflitto successivo" use:tooltip={'Vai al conflitto successivo'} onclick={() => jump(1)}><Icon name="chevronDown" size={14} /></button>
      </span>
    {/if}
    {#if editor.tabs.length > 0}
      <button class="tool" class:on={editor.split} use:tooltip={editor.split ? 'Chiudi la vista divisa' : 'Dividi l\'editor'} onclick={() => (editor.split = !editor.split)}>Dividi</button>
    {/if}
  </div>

  {#if mdActive}
    <div class="modebar" role="radiogroup" aria-label="Modo di visualizzazione">
      {#each MODES as [m, label, tip] (m)}
        <button class="seg" class:on={mdMode === m} use:tooltip={tip} role="radio" aria-checked={mdMode === m} onclick={() => editor.setMode(mdActive.path, m)}>{label}</button>
      {/each}
    </div>
  {/if}

  {#if editor.closing && active && editor.closing === active.key}
    <div class="bar" role="alert">
      {#if active.query}
        <span>Modifiche della griglia non applicate in {active.name}</span>
        <button use:tooltip={'Applica le modifiche al database (chiede conferma) e chiudi la scheda'} aria-disabled={readOnly} onclick={() => !readOnly && void editor.resolveClose('save')}>Applica</button>
        <button use:tooltip={'Chiudi la scheda perdendo le modifiche non applicate'} onclick={() => void editor.resolveClose('discard')}>Scarta</button>
      {:else}
        <span>Modifiche non salvate in {active.name}</span>
        <button use:tooltip={{ text: 'Salva il file e chiudi la scheda', shortcut: '⌘S' }} aria-disabled={readOnly} onclick={() => !readOnly && void editor.resolveClose('save')}>Salva</button>
        <button use:tooltip={'Chiudi la scheda perdendo le modifiche'} onclick={() => void editor.resolveClose('discard')}>Scarta</button>
      {/if}
      <button use:tooltip={'Tieni la scheda aperta'} onclick={() => void editor.resolveClose('cancel')}>Annulla</button>
    </div>
  {/if}

  {#if active?.prompt && active.remote}
    <div class="bar" role="alert">
      <span>Il file è cambiato sul server</span>
      <button use:tooltip={'Scarta le tue modifiche e rileggi il file dal server'} onclick={() => void editor.reload(active.path, active.key)}>Ricarica</button>
      <button use:tooltip={'Scrive la tua versione sul server al posto di quella attuale'} onclick={() => void editor.keepMine(active.path, active.key)}>Sovrascrivi</button>
      <button use:tooltip={'Chiudi la barra: le tue modifiche restano nella scheda'} onclick={() => editor.dismissPrompt(active.key)}>Annulla</button>
    </div>
  {:else if active?.prompt}
    <div class="bar" role="alert">
      <span>Cambiato su disco</span>
      <button use:tooltip={'Scarta le tue modifiche e rileggi il file dal disco'} onclick={() => void editor.reload(active.path, active.key)}>Ricarica</button>
      <button use:tooltip={'Tieni la tua versione: il prossimo salvataggio sovrascrive il disco'} onclick={() => void editor.keepMine(active.path, active.key)}>Tieni il mio</button>
    </div>
  {/if}

  {#if active?.remote && !active.error && active.message}
    <div class="bar" role="alert"><span>Salvataggio non riuscito: {active.message}</span></div>
  {:else if active && !active.error && active.notice}
    <div class="bar" role="status"><span>{active.notice}</span></div>
  {/if}

  <div class="body">
    {#each editor.tabs.filter((t) => t.query) as t (t.id)}
      <div class="qwrap" class:hidden={t.key !== editor.active}><QueryTab tab={t} /></div>
    {/each}
    <!-- schede browser: sempre montate (la pagina vive nel core), visibili solo se in vista -->
    {#each editor.tabs.filter((t) => t.browser) as t (t.id)}
      <BrowserPane tab={t} active={t.key === editor.active} />
    {/each}
    {#if editor.tabs.length === 0}
      <p class="empty">Apri un file dall'albero</p>
    {:else if showBinary && active}
      {#await import('./BinaryPanel.svelte') then m}
        {#key active.id}<m.default path={active.path} name={active.name} />{/key}
      {/await}
    {:else if active?.query || active?.browser}
      <!-- scheda query o browser: disegnata sopra, sempre montata -->
    {:else if active?.error === 'forbidden'}
      <p class="empty">Percorso fuori dal progetto</p>
    {:else if active?.error === 'remote_preview'}
      <p class="empty">Anteprima non disponibile per i file remoti</p>
    {:else if active?.error}
      <p class="empty">{active.remote && active.message ? `Impossibile aprire il file: ${active.message}` : 'Impossibile aprire il file'}</p>
    {/if}
    <div class="editors" class:hidden={!showCode} data-testid="editors">
      <div class="ed" bind:this={mainEl}></div>
      <div class="ed" class:hidden={!editor.split || mdMode === 'split'} bind:this={splitEl}></div>
    </div>
    {#if showPreview && mdActive}
      <div class="side" class:full={mdMode === 'preview'}>
        {#if !policy.large}
          {#await import('./MarkdownPreview.svelte') then m}
            <m.default text={mdText} path={mdActive.path} />
          {/await}
        {:else}
          <div class="bigdoc">
            {#if manual && manual.id === mdActive.id}
              <div class="bigbar"><span>Documento grande: l'anteprima non si aggiorna da sola</span><button use:tooltip={'Rigenera l\'anteprima con il testo attuale'} onclick={renderNow}>Aggiorna anteprima</button></div>
              <div class="bigview">
                {#await import('./MarkdownPreview.svelte') then m}
                  <m.default text={manual.text} path={mdActive.path} />
                {/await}
              </div>
            {:else}
              <p>Documento grande: anteprima su richiesta</p>
              <button use:tooltip={'Genera l\'anteprima di questo documento grande (può richiedere tempo)'} onclick={renderNow}>Mostra anteprima</button>
            {/if}
          </div>
        {/if}
      </div>
    {/if}
    {#if showViewer && active}
      <div class="side full">
        {#key active.id}
          {#if active.viewer === 'image'}
            {#await import('./ImageViewer.svelte') then m}
              <m.default path={active.path} name={active.name} rev={active.rev} onAsText={() => void editor.open(active.path, true)} />
            {/await}
          {:else if active.viewer === 'pdf'}
            {#await import('./PdfViewer.svelte') then m}
              <m.default path={active.path} rev={active.rev} />
            {/await}
          {:else if active.viewer === 'media'}
            {#await import('./MediaViewer.svelte') then m}
              <m.default path={active.path} name={active.name} rev={active.rev} />
            {/await}
          {/if}
        {/key}
      </div>
    {/if}
    <div class="ed diff" class:hidden={!active?.diff} bind:this={diffEl}></div>
  </div>
</div>

<InfoToast message={lspStore.notice} onclose={() => (lspStore.notice = null)} />

<style>
  .lsp { margin-right: 8px; font-size: 11px; color: var(--dim); }
  .ldot.avvio { color: var(--wait); }
  .ldot.pronto { color: var(--work); }
  .ldot.fermo { color: var(--err); }
  .pane { display: flex; flex-direction: column; height: 100%; min-height: 0; }
  .qwrap { position: absolute; inset: 0; min-height: 0; }
  .qwrap.hidden { display: none; }
  .tabs { display: flex; align-items: center; gap: 2px; padding: 6px 6px 0; overflow-x: auto; flex: none; }
  .tab {
    display: flex; align-items: center; gap: 6px; padding: 5px 8px 5px 12px; border-radius: 8px 8px 0 0;
    font-size: 12px; color: var(--dim); cursor: default; white-space: nowrap; transition: background var(--dur);
  }
  .tab:hover { background: var(--glass); }
  .tab.on { background: var(--glass2); color: var(--txt); }
  .dot { width: 7px; height: 7px; border-radius: 50%; background: var(--wait); }
  .x { background: none; border: 0; color: var(--faint); font-size: 14px; line-height: 1; padding: 0 3px; border-radius: 4px; cursor: default; }
  .x:hover { background: var(--glass2); color: var(--txt); }
  .grow { flex: 1; }
  .tool { background: none; border: 1px solid var(--edge-soft); color: var(--dim); font-size: 11px; padding: 3px 9px; border-radius: 6px; cursor: default; }
  .tool.on { color: var(--accent); border-color: var(--accent); }
  .bar {
    display: flex; align-items: center; gap: 10px; padding: 7px 12px; font-size: 12px; flex: none;
    background: var(--wait-mid); color: var(--wait);
  }
  .bar button { background: var(--glass2); border: 1px solid var(--edge-soft); color: var(--txt); border-radius: 6px; padding: 3px 10px; font-size: 12px; cursor: default; }
  .body { position: relative; flex: 1; min-height: 0; display: flex; }
  .editors { display: flex; height: 100%; flex: 1; min-width: 0; }
  .side { flex: 1; min-width: 0; height: 100%; border-left: 1px solid var(--edge-soft); }
  .side.full { border-left: 0; }
  .bigdoc { height: 100%; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 10px; color: var(--dim); font-size: 13px; }
  .bigdoc p { margin: 0; }
  .bigdoc button, .bigbar button { background: var(--glass2); border: 1px solid var(--edge-soft); color: var(--txt); border-radius: 6px; padding: 3px 10px; font-size: 12px; cursor: default; }
  .bigbar { display: flex; align-items: center; gap: 10px; align-self: stretch; padding: 6px 12px; font-size: 11px; border-bottom: 1px solid var(--edge-soft); }
  .bigview { flex: 1; min-height: 0; align-self: stretch; }
  .ticon { display: inline-flex; }
  .modebar { display: inline-flex; align-self: flex-start; margin: 6px 10px; padding: 2px; gap: 2px; background: var(--glass); border: 1px solid var(--edge-soft); border-radius: 8px; flex: none; }
  .seg { background: none; border: 0; color: var(--dim); font-size: 11px; padding: 3px 10px; border-radius: 6px; cursor: default; }
  .seg.on { background: var(--glass2); color: var(--txt); }
  .ed { flex: 1; min-width: 0; height: 100%; }
  .diff { position: absolute; inset: 0; }
  .editors .ed + .ed { border-left: 1px solid var(--edge-soft); }
  .conf { display: inline-flex; align-items: center; gap: 2px; margin-right: 8px; font-size: 11px; color: var(--wait); }
  .conf-n { padding: 0 6px; }
  .conf button { width: 20px; height: 20px; padding: 0; border: 0; border-radius: 5px; background: none; color: var(--dim); font: inherit; cursor: default; }
  .conf button:hover { background: var(--glass2); color: var(--txt); }
  /* decorazioni e riga di azioni vivono dentro il DOM di Monaco: stili globali, solo token del tema */
  :global(.ca-conflict-ours) { background: var(--accent-soft); }
  :global(.ca-conflict-theirs) { background: var(--wait-soft); }
  :global(.ca-conflict-base) { background: var(--glass); }
  :global(.ca-conflict-mark) { background: var(--glass2); }
  :global(.ca-conflict-actions) { display: flex; align-items: center; gap: 6px; height: 100%; padding-left: 12px; font-size: 11px; }
  :global(.ca-conflict-actions button) { background: var(--glass2); border: 1px solid var(--edge-soft); color: var(--txt); border-radius: 6px; padding: 1px 9px; font: inherit; cursor: default; }
  :global(.ca-conflict-actions button:hover) { border-color: var(--accent-line); }
  .hidden { display: none; }
  .empty { position: absolute; inset: 0; display: grid; place-items: center; margin: 0; color: var(--faint); font-size: 13px; pointer-events: none; }
  .x { display: inline-flex; align-items: center; justify-content: center; }
  .conf button { display: inline-flex; align-items: center; justify-content: center; }
</style>
