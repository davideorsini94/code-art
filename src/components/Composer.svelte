<script lang="ts" module>
  /** Istante dell'ultima scelta di modello riuscita, per sessione (sopravvive allo smontaggio del compositore). */
  let modelSetAt = $state<Record<string, number>>({})
</script>

<script lang="ts">
  import Icon from './Icon.svelte'
  import UsageLine from './UsageLine.svelte'
  import LimitsChip from './LimitsChip.svelte'
  import { onDestroy, tick } from 'svelte'
  import { chat } from '../lib/stores/chat.svelte'
  import { conversations } from '../lib/stores/conversations.svelte'
  import { projectStore } from '../lib/stores/project.svelte'
  import { convInterrupt, convSaveAttachment, convSaveImage, convSend, convSetEffort, convSetModel, convSetPermissionMode } from '../lib/ipc'
  import { errorText } from '../lib/errors'
  import { BUILTIN_COMMANDS, completeSlash, slashMatches } from '../lib/conv/slash'
  import { displayedModel, modelLabel, modelOptions, selectedModel } from '../lib/conv/model'
  import { models } from '../lib/stores/models.svelte'
  import { tooltip } from '../lib/tooltip'
  import { clearDraft, loadDraft, saveDraft } from '../lib/conv/draft'
  import { MAX_FILE_BYTES, MAX_IMAGES, MAX_IMAGE_BYTES, MAX_TOTAL_BYTES, PATH_DRAG_TYPE, imageExt, mentionFor } from '../lib/conv/paths'
  import { EFFORTS, PERMISSION_MODES as MODES, UNTRUSTED_HINT } from '../lib/conv/labels'
  import type { Conversation } from '../lib/types'

  let { conv }: { conv: Conversation } = $props()

  type Thumb = { url: string; bytes: Uint8Array; ext: string; name: string; path?: string }
  /** Allegato che non è un'immagine (PDF, testo, altro): il motore lo manda a Claude come documento. */
  type Attachment = { name: string; bytes: Uint8Array; path?: string }

  const sessionId = $derived(conv.sessionId)
  const working = $derived(conv.status === 'working')
  const untrusted = $derived(projectStore.untrusted.length > 0)
  const init = $derived(conversations.inits[sessionId])
  const commands = $derived(init?.slashCommands?.length ? init.slashCommands : BUILTIN_COMMANDS)
  const currentModel = $derived(displayedModel({ convModel: conv.model, initModel: init?.model ?? null, lastSetAt: modelSetAt[sessionId] ?? null, initAt: init?.at ?? null }))
  const modelOpts = $derived(modelOptions(currentModel, models.list))
  const modelValue = $derived(selectedModel(currentModel, models.list))
  const modelTip = $derived.by(() => {
    if (!currentModel) return 'Modello: nessuno'
    const o = modelOpts.find((x) => x.value === modelValue)
    return `Modello: ${o?.label ?? modelLabel(currentModel, models.list)}${o?.title ? ` — ${o.title}` : ''}`
  })
  const modes = $derived(MODES.some(([m]) => m === conv.permissionMode) ? MODES : [...MODES, [conv.permissionMode, conv.permissionMode] as [string, string]])
  const effort = $derived(conv.effort ?? '')
  const effortLabel = $derived(EFFORTS.find(([e]) => e === effort)?.[1] ?? 'predefinito')
  const pct = $derived(conv.contextUsedPct == null ? null : Math.max(0, Math.min(100, Math.round(conv.contextUsedPct))))

  // un compositore per conversazione (ConvPane lo monta dentro `{#key}`): la bozza si legge una volta
  // svelte-ignore state_referenced_locally
  let text = $state(loadDraft(sessionId))
  let cursor = $state(0)
  let thumbs = $state<Thumb[]>([])
  let files = $state<Attachment[]>([])
  let picker = $state<HTMLInputElement>()
  let error = $state<string | null>(null)
  let busy = $state(false)
  let pick = $state(0)
  let popupOff = $state(false)
  let area = $state<HTMLTextAreaElement>()

  const matches = $derived(popupOff ? [] : slashMatches(text, cursor, commands))
  $effect(() => {
    void matches
    pick = 0
  })

  $effect(() => {
    saveDraft(sessionId, text)
  })

  // altezza del campo: cresce col testo fino a un massimo
  $effect(() => {
    void text
    if (!area) return
    area.style.height = 'auto'
    area.style.height = `${Math.min(area.scrollHeight, 160)}px`
  })

  let alive = true
  onDestroy(() => {
    alive = false
    thumbs.forEach((t) => URL.revokeObjectURL(t.url))
  })

  const syncCursor = () => {
    cursor = area?.selectionStart ?? text.length
    popupOff = false
  }

  async function setCursor(pos: number) {
    await tick()
    area?.setSelectionRange(pos, pos)
    cursor = pos
    area?.focus()
  }

  function choose(cmd: string) {
    const r = completeSlash(text, cursor, cmd)
    text = r.text
    popupOff = true
    void setCursor(r.cursor)
  }

  function insertAtCursor(s: string) {
    const at = area?.selectionStart ?? text.length
    const end = area?.selectionEnd ?? at
    const pre = text.slice(0, at)
    const lead = pre && !/\s$/.test(pre) ? ' ' : ''
    text = `${pre}${lead}${s} ${text.slice(end)}`
    void setCursor(pre.length + lead.length + s.length + 1)
  }

  const attachedBytes = () => thumbs.reduce((n, t) => n + t.bytes.length, 0) + files.reduce((n, f) => n + f.bytes.length, 0)

  /** Controlli di numero e dimensione su miniature e allegati attuali; ritorna il messaggio d'errore o null. */
  function imageLimit(size: number): string | null {
    if (thumbs.length + files.length >= MAX_IMAGES) return `al massimo ${MAX_IMAGES} allegati per messaggio`
    if (size > MAX_IMAGE_BYTES) return 'immagine troppo grande (massimo 20 MB)'
    if (attachedBytes() + size > MAX_TOTAL_BYTES) return 'allegati troppo grandi: al massimo 30 MB per messaggio'
    return null
  }

  function fileLimit(name: string, size: number): string | null {
    if (thumbs.length + files.length >= MAX_IMAGES) return `al massimo ${MAX_IMAGES} allegati per messaggio`
    if (size === 0) return `${name} è vuoto`
    if (size > MAX_FILE_BYTES) return `${name} è troppo grande (massimo 20 MB)`
    if (attachedBytes() + size > MAX_TOTAL_BYTES) return 'allegati troppo grandi: al massimo 30 MB per messaggio'
    return null
  }

  async function addAttachment(file: File) {
    const name = file.name || 'allegato'
    const early = fileLimit(name, file.size)
    if (early) return void (error = early)
    const bytes = new Uint8Array(await file.arrayBuffer())
    if (!alive) return
    const late = fileLimit(name, bytes.length)
    if (late) return void (error = late)
    error = null
    files = [...files, { name, bytes }]
  }

  /** Immagini supportate come miniature, tutto il resto come allegato. */
  const addFile = (file: File) => (imageExt(file.type) ? addImage(file) : addAttachment(file))

  function onpick(ev: Event) {
    const input = ev.currentTarget as HTMLInputElement
    for (const f of input.files ?? []) void addFile(f)
    input.value = '' // lo stesso file si può scegliere di nuovo
  }

  const removeFile = (f: Attachment) => (files = files.filter((x) => x !== f))
  const sizeLabel = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / (1024 * 1024)).toFixed(1)} MB`)

  async function addImage(file: File) {
    const ext = imageExt(file.type)
    if (!ext) return void (error = `formato non supportato: ${file.type || file.name}`)
    const early = imageLimit(file.size)
    if (early) return void (error = early)
    const bytes = new Uint8Array(await file.arrayBuffer())
    if (!alive) return
    const late = imageLimit(bytes.length)
    if (late) return void (error = late)
    error = null
    thumbs = [...thumbs, { url: URL.createObjectURL(new Blob([bytes], { type: file.type })), bytes, ext, name: file.name || `immagine.${ext}` }]
  }

  function onpaste(ev: ClipboardEvent) {
    const pasted = [...(ev.clipboardData?.files ?? [])]
    if (!pasted.length) return
    ev.preventDefault()
    for (const f of pasted) void addFile(f)
  }

  const accepts = (ev: DragEvent) => !!ev.dataTransfer && [...ev.dataTransfer.types].some((t) => t === PATH_DRAG_TYPE || t === 'Files')

  function ondragover(ev: DragEvent) {
    if (!accepts(ev)) return
    ev.preventDefault()
    if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'copy'
  }

  function ondrop(ev: DragEvent) {
    if (!accepts(ev)) return
    ev.preventDefault()
    // dall'albero: uno o più percorsi, uno per riga
    const paths = (ev.dataTransfer?.getData(PATH_DRAG_TYPE) ?? '').split('\n').filter(Boolean)
    if (paths.length) insertAtCursor(paths.map((p) => mentionFor(p, projectStore.project?.folders ?? [])).join(' '))
    for (const f of ev.dataTransfer?.files ?? []) void addFile(f)
  }

  function removeThumb(t: Thumb) {
    URL.revokeObjectURL(t.url)
    thumbs = thumbs.filter((x) => x !== t)
  }

  // anche mentre Claude lavora: il messaggio va in coda e la CLI lo legge appena può (fra un passo e l'altro o a fine turno)
  const canSend = $derived(!busy && !untrusted && (text.trim() !== '' || thumbs.length > 0 || files.length > 0))

  async function send() {
    if (!canSend) return
    busy = true
    error = null
    const sent = text
    const sentThumbs = [...thumbs]
    const sentFiles = [...files]
    const queued = working
    try {
      for (const t of sentThumbs) t.path ??= await convSaveImage(t.bytes, t.ext)
      for (const f of sentFiles) f.path ??= await convSaveAttachment(f.bytes, f.name)
      const paths = sentThumbs.map((t) => t.path as string)
      await convSend(sessionId, sent, [...paths, ...sentFiles.map((f) => f.path as string)])
      chat.addUser(sessionId, sent, paths, queued, sentFiles.map((f) => f.name))
      sentThumbs.forEach((t) => URL.revokeObjectURL(t.url))
      thumbs = thumbs.filter((t) => !sentThumbs.includes(t))
      files = files.filter((f) => !sentFiles.includes(f))
      // quanto scritto nel frattempo non si cancella
      if (text === sent) {
        text = ''
        clearDraft(sessionId)
      }
    } catch (e) {
      error = errorText(e)
    } finally {
      busy = false
    }
  }

  async function run(op: () => Promise<void>) {
    error = null
    try {
      await op()
    } catch (e) {
      error = errorText(e)
    }
  }
  const interrupt = () => run(() => convInterrupt(sessionId))
  /** Se la scelta fallisce il `<select>` torna al valore reale, così non contraddice il chip. */
  async function guarded(el: HTMLSelectElement, actual: string, op: () => Promise<void>) {
    error = null
    try {
      await op()
    } catch (e) {
      error = errorText(e)
      el.value = actual
    }
  }
  const setModel = (el: HTMLSelectElement) =>
    guarded(el, modelValue, async () => {
      await convSetModel(sessionId, el.value)
      modelSetAt = { ...modelSetAt, [sessionId]: Date.now() }
    })
  const setEffort = (el: HTMLSelectElement) => guarded(el, effort, () => convSetEffort(sessionId, el.value))
  const setMode = (el: HTMLSelectElement) => guarded(el, conv.permissionMode, () => convSetPermissionMode(sessionId, el.value))

  function onkeydown(ev: KeyboardEvent) {
    if (ev.isComposing || ev.keyCode === 229) return
    // ⌘↵ con il menu dei comandi aperto: si invia il comando scelto, mai quello scritto a metà (`/cont` non esiste e
    // la CLI lo ignorerebbe); un comando scritto per intero resta com'è
    if (matches.length && ev.key === 'Enter' && (ev.metaKey || ev.ctrlKey)) {
      ev.preventDefault()
      const typed = text.slice(1, cursor).toLowerCase()
      if (!matches.some((m) => m.toLowerCase() === typed)) text = `/${matches[pick]}${text.slice(cursor)}`
      popupOff = true
      void send()
      return
    }
    if (matches.length) {
      if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
        ev.preventDefault()
        pick = (pick + (ev.key === 'ArrowDown' ? 1 : matches.length - 1)) % matches.length
        return
      }
      if ((ev.key === 'Enter' || ev.key === 'Tab') && !ev.metaKey && !ev.ctrlKey) {
        ev.preventDefault()
        return choose(matches[pick])
      }
      if (ev.key === 'Escape') {
        ev.preventDefault()
        popupOff = true
        return
      }
    }
    if (ev.key === 'Enter' && (ev.metaKey || ev.ctrlKey)) {
      ev.preventDefault()
      void send()
    } else if (ev.key === 'Escape' && working) {
      ev.preventDefault()
      void interrupt()
    }
  }

  const sendTip = $derived<string | { text: string; shortcut: string }>(
    untrusted
      ? UNTRUSTED_HINT
      : canSend
        ? { text: working ? 'Metti in coda: Claude lo leggerà appena possibile' : 'Invia il messaggio', shortcut: '⌘↵' }
        : busy
          ? 'Invio in corso…'
          : 'Scrivi un messaggio per inviare',
  )
  const modeLabel = $derived(modes.find(([m]) => m === conv.permissionMode)?.[1] ?? conv.permissionMode)
  const R = 8
  const C = 2 * Math.PI * R
</script>

<div class="composer" role="group" aria-label="Rispondi a Claude" {ondragover} {ondrop}>
  {#if conv.maybeOpenElsewhere}
    <p class="warn" role="note">Questa conversazione sembra aperta anche in un altro programma: le risposte potrebbero mescolarsi.</p>
  {/if}
  {#if thumbs.length}
    <ul class="thumbs" aria-label="Immagini allegate">
      {#each thumbs as t (t)}
        <li>
          <img src={t.url} alt={t.name} use:tooltip={t.name} />
          <button type="button" class="x" aria-label="Rimuovi {t.name}" use:tooltip={`Rimuovi ${t.name}`} onclick={() => removeThumb(t)}><Icon name="x" size={12} /></button>
        </li>
      {/each}
    </ul>
  {/if}
  {#if files.length}
    <ul class="files" aria-label="File allegati">
      {#each files as f (f)}
        <li use:tooltip={`${f.name}: Claude ne riceve il contenuto`}>
          <Icon name="paperclip" size={12} />
          <span class="fn">{f.name}</span>
          <span class="fs">{sizeLabel(f.bytes.length)}</span>
          <button type="button" class="fx" aria-label="Rimuovi {f.name}" use:tooltip={`Rimuovi ${f.name}`} onclick={() => removeFile(f)}><Icon name="x" size={11} /></button>
        </li>
      {/each}
    </ul>
  {/if}

  <div class="box">
    <button type="button" class="clip" aria-label="Allega file" use:tooltip={"Allega file o immagini (anche trascinandoli o incollandoli qui)"} onclick={() => picker?.click()}>
      <Icon name="paperclip" size={15} />
    </button>
    <input bind:this={picker} type="file" multiple hidden onchange={onpick} data-testid="file-picker" />
    {#if matches.length}
      <ul class="pop" role="listbox" aria-label="Comandi">
        {#each matches as m, i (m)}
          <li role="option" aria-selected={i === pick} class:on={i === pick} data-no-tooltip="voce di un elenco di completamento: il testo è già la spiegazione">
            <button type="button" tabindex="-1" data-no-tooltip="voce di un elenco di completamento: il testo è già la spiegazione" onmousedown={(e) => e.preventDefault()} onclick={() => choose(m)}>/{m}</button>
          </li>
        {/each}
      </ul>
    {/if}
    <textarea
      bind:this={area}
      bind:value={text}
      rows="1"
      placeholder={working ? 'Claude sta lavorando — scrivi pure, il messaggio va in coda' : 'Rispondi a Claude…'}
      aria-label="Messaggio"
      {onkeydown}
      {onpaste}
      oninput={syncCursor}
      onclick={syncCursor}
      onkeyup={(e) => !['ArrowDown', 'ArrowUp', 'Enter', 'Tab', 'Escape'].includes(e.key) && syncCursor()}
    ></textarea>
    <span class="hint" use:tooltip={{ text: 'Invia il messaggio', shortcut: '⌘↵' }}>⌘↵</span>
  </div>

  {#if error}<p class="err" role="alert">{error}</p>{:else if untrusted}<p class="ro">{UNTRUSTED_HINT}</p>{/if}

  <div class="bar">
    <label class="chip mode" class:bypass={conv.permissionMode === 'bypassPermissions'}>
      <span class="sr">Modalità permessi</span>
      <select value={conv.permissionMode} use:tooltip={`Modalità permessi: ${modeLabel}`} onchange={(e) => setMode(e.currentTarget)}>
        {#each modes as [m, label] (m)}<option value={m}>{label}</option>{/each}
      </select>
    </label>
    <label class="chip">
      <span class="sr">Modello</span>
      <select value={modelValue} use:tooltip={modelTip} onchange={(e) => setModel(e.currentTarget)}>
        {#if !currentModel}<option value="" disabled>Modello</option>{/if}
        {#each modelOpts as m (m.value)}<option value={m.value} title={m.title || undefined}>{m.label}</option>{/each}
      </select>
    </label>
    <label class="chip">
      <span class="sr">Livello di thinking</span>
      <select value={effort} use:tooltip={`Livello di thinking: ${effortLabel} (vale dal prossimo messaggio)`} onchange={(e) => setEffort(e.currentTarget)}>
        {#if !effort}<option value="" disabled>Thinking: predefinito</option>{/if}
        {#each EFFORTS as [e, label] (e)}<option value={e}>Thinking: {label}</option>{/each}
      </select>
    </label>
    <!-- limiti di utilizzo sulla stessa riga delle pillole; con la colonna troppo stretta vanno a capo (con quello che
         li segue), senza tagliarsi -->
    <span class="usage-slot"><UsageLine /></span>
    <LimitsChip sessionId={conv.sessionId} />
    <span class="grow"></span>
    {#if pct !== null}
      <span class="ring" use:tooltip={`Contesto usato: ${pct}%`} role="img" aria-label="Contesto usato: {pct}%">
        <svg width="22" height="22" viewBox="0 0 22 22" aria-hidden="true">
          <circle cx="11" cy="11" r={R} class="bg" />
          <circle cx="11" cy="11" r={R} class="fg" class:hot={pct >= 85} stroke-dasharray={C} stroke-dashoffset={C * (1 - pct / 100)} transform="rotate(-90 11 11)" />
        </svg>
        <span>{pct}%</span>
      </span>
    {/if}
    {#if working}
      <button type="button" class="btn stop" use:tooltip={{ text: 'Interrompi', shortcut: 'Esc' }} onclick={interrupt}>Interrompi</button>
    {/if}
    <span class="tipw" use:tooltip={sendTip}><button type="button" class="btn go" disabled={!canSend} data-no-tooltip="coperto dallo span esterno" onclick={send}>Invia</button></span>
  </div>
</div>

<style>
  .composer { display: flex; flex-direction: column; gap: 6px; }
  .box { position: relative; display: flex; align-items: flex-end; gap: 8px; padding: 9px 12px; border-radius: 14px; background: var(--well); border: 1px solid var(--edge-soft); }
  .box:focus-within { border-color: var(--accent); }
  textarea { flex: 1; min-width: 0; resize: none; background: none; border: 0; outline: 0; color: var(--txt); font: inherit; line-height: 1.4; max-height: 160px; }
  textarea::placeholder { color: var(--faint); }
  .hint { color: var(--faint); font-size: 11px; padding-bottom: 2px; }
  .pop { position: absolute; left: 0; right: 0; bottom: calc(100% + 6px); list-style: none; margin: 0; padding: 4px; border-radius: 12px; background: var(--surface-pop); border: 1px solid var(--edge-soft); z-index: 5; }
  .pop button { display: block; width: 100%; text-align: left; background: none; border: 0; color: var(--txt); font: inherit; padding: 5px 9px; border-radius: 8px; cursor: pointer; }
  .pop li.on button { background: var(--glass2); }
  .thumbs { list-style: none; margin: 0; padding: 0; display: flex; flex-wrap: wrap; gap: 6px; }
  .thumbs li { position: relative; }
  .thumbs img { display: block; height: 52px; max-width: 96px; object-fit: cover; border-radius: 8px; border: 1px solid var(--edge-soft); }
  .x { position: absolute; top: -6px; right: -6px; width: 18px; height: 18px; line-height: 14px; padding: 0; border-radius: 50%; border: 1px solid var(--edge-soft); background: var(--surface-2); color: var(--txt); cursor: pointer; }
  .bar { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; row-gap: 6px; }
  .usage-slot { flex: none; display: flex; padding: 0 2px 0 8px; }
  .usage-slot:empty { display: none; }
  .grow { flex: 1; }
  .chip { display: inline-flex; border: 1px solid var(--edge-soft); border-radius: 999px; background: var(--well); color: var(--dim); font-size: 11.5px; }
  .chip select { appearance: none; background: none; border: 0; outline: 0; color: inherit; font: inherit; padding: 3px 10px; cursor: pointer; max-width: 180px; }
  .chip select option { color: var(--ink); }
  .chip:focus-within { border-color: var(--accent); }
  .chip.bypass { color: var(--wait); border-color: var(--wait); }
  .sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
  .ring { display: inline-flex; align-items: center; gap: 4px; color: var(--faint); font-size: 10.5px; font-variant-numeric: tabular-nums; }
  .ring .bg { fill: none; stroke: var(--edge-soft); stroke-width: 3; }
  .ring .fg { fill: none; stroke: var(--work); stroke-width: 3; stroke-linecap: round; }
  .ring .fg.hot { stroke: var(--wait); }
  .btn { padding: 5px 14px; border-radius: 10px; border: 1px solid var(--edge-soft); background: var(--glass); color: var(--txt); font: inherit; font-size: 12px; cursor: pointer; }
  .btn:disabled { opacity: 0.45; cursor: not-allowed; }
  /* un pulsante disabilitato non riceve eventi del puntatore: il suggerimento sta sul contenitore */
  .tipw { display: inline-flex; }
  .tipw button:disabled { pointer-events: none; }
  .btn.go { background: var(--accent); color: var(--ink); border-color: transparent; font-weight: 600; }
  .btn.stop { border-color: var(--wait); color: var(--wait); }
  .err { color: var(--err); font-size: 11.5px; margin: 0; }
  .ro { color: var(--faint); font-size: 11.5px; margin: 0; }
  .warn { color: var(--wait); font-size: 11.5px; margin: 0; }
  @media (prefers-reduced-motion: no-preference) { .chip, .box { transition: border-color var(--dur); } }
  .x { display: inline-flex; align-items: center; justify-content: center; }
  .clip { flex: none; display: inline-flex; align-items: center; justify-content: center; width: 24px; height: 24px; margin: -2px 0 -2px -4px; padding: 0; border: 0; border-radius: 7px; background: none; color: var(--faint); cursor: pointer; }
  .clip:hover { color: var(--txt); background: var(--glass); }
  .files { list-style: none; margin: 0; padding: 0; display: flex; flex-wrap: wrap; gap: 6px; }
  .files li { display: inline-flex; align-items: center; gap: 6px; max-width: 260px; padding: 3px 4px 3px 9px; border-radius: 9px; border: 1px solid var(--edge-soft); background: var(--well); color: var(--dim); font-size: 11.5px; }
  .fn { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--txt); }
  .fs { flex: none; color: var(--faint); font-size: 10.5px; }
  .fx { flex: none; display: inline-flex; align-items: center; justify-content: center; width: 18px; height: 18px; padding: 0; border: 0; border-radius: 5px; background: none; color: var(--faint); cursor: pointer; }
  .fx:hover { color: var(--txt); background: var(--glass); }
</style>
