<script lang="ts">
  import { overlay } from '../lib/browser/overlay.svelte'
  import { onMount, tick } from 'svelte'
  import { listenProject } from '../lib/events'
  import { PATH_DRAG_TYPE, relativeToFolders } from '../lib/conv/paths'
  import { tooltip } from '../lib/tooltip'
  import { ssh } from '../lib/stores/ssh.svelte'
  import { projectStore } from '../lib/stores/project.svelte'
  import { editor } from '../lib/stores/editor.svelte'
  import { terminals } from '../lib/stores/terminals.svelte'
  import { LOCAL_DRAG, REMOTE_DRAG } from '../lib/drag'
  import { git } from '../lib/stores/git.svelte'
  import { gitTargets, nameOf, parentOf, rangeBetween, stemLength, topmost, visibleRows } from '../lib/filetree'
  import { asFsError, editKeysClaim, fsClipboardState, fsClipboardWrite, fsCreate, fsDuplicate, fsList, fsPaste, fsRename, fsReveal, fsTrash } from '../lib/ipc'
  import FileIcon from './FileIcon.svelte'
  import { iconFor } from '../lib/fileicons'
  import type { DirEntry, FsChanged, FsClipState, FsPlaceResult } from '../lib/types'

  let children = $state<Record<string, DirEntry[]>>({})
  // cartella non fidata: sola lettura (il core rifiuta comunque ogni modifica)
  const readOnly = $derived(projectStore.untrusted.length > 0)
  let expanded = $state<Record<string, boolean>>({})
  let menu = $state<{ x: number; y: number; entry: DirEntry } | null>(null)
  // inserimento in corso: nuovo file/cartella dentro `parent`, oppure rinomina di `path`
  let editing = $state<{ kind: 'file' | 'dir' | 'rename'; parent?: string; path?: string; value: string } | null>(null)
  let dropTarget = $state<string | null>(null)
  let error = $state<string | null>(null)
  /** Operazione lunga in corso (una copia grande): detta sotto l'albero. */
  let busy = $state<string | null>(null)
  let tree = $state<HTMLElement>()

  // selezione: `anchor` è l'inizio dell'intervallo di ⇧, `cursor` la riga con il fuoco
  let picked = $state<string[]>([])
  let anchor = $state<string | null>(null)
  let cursor = $state<string | null>(null)
  // file negli appunti di sistema e quelli tagliati da qui (sbiaditi): lo stato vero è nel core
  let clip = $state<FsClipState>({ files: false, cut: [] })

  const folders = $derived(projectStore.project?.folders ?? [])
  const rows = $derived(visibleRows(folders, children, expanded))
  const order = $derived(rows.map((r) => r.path))
  /** Solo ciò che è ancora visibile, nell'ordine dell'albero. */
  const selected = $derived(order.filter((p) => picked.includes(p)))
  const focusable = $derived(cursor && order.includes(cursor) ? cursor : folders[0])

  async function load(dir: string) {
    try {
      children[dir] = await fsList(dir)
    } catch {
      delete children[dir]
    }
  }

  async function toggle(e: DirEntry) {
    expanded[e.path] = !expanded[e.path]
    if (expanded[e.path] && !children[e.path]) await load(e.path)
  }

  $effect(() => {
    for (const f of folders) {
      if (expanded[f] === undefined) expanded[f] = true
      if (!children[f]) void load(f)
    }
  })

  // eventi del watcher del progetto della finestra (il progetto si carica dopo il montaggio)
  $effect(() => {
    const pid = projectStore.project?.id
    if (!pid) return
    let unlisten: (() => void) | undefined
    let gone = false
    void listenProject<FsChanged>('fs:changed', pid, (ev) => {
      const dirs = new Set(ev.payload.paths.map(parentOf))
      for (const d of dirs) if (children[d]) void load(d)
      // una cartella creata/rimossa cambia anche l'elenco del suo genitore (già coperto da parentOf)
    }).then((u) => (gone ? u() : (unlisten = u)))
    return () => {
      gone = true
      unlisten?.()
    }
  })

  // stato Git per «Vedi modifiche» e «Annulla modifiche»; un progetto non fidato non esegue git
  $effect(() => {
    if (projectStore.project?.id && !readOnly) void git.ensure()
  })

  onMount(() => {
    const close = () => (menu = null)
    const focus = () => {
      void refreshClip()
      claim(document.activeElement)
    }
    const blur = () => claim(null)
    claim(null)
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && (menu = null)
    window.addEventListener('click', close)
    window.addEventListener('keydown', esc)
    window.addEventListener('blur', close)
    window.addEventListener('focus', focus)
    window.addEventListener('blur', blur)
    return () => {
      window.removeEventListener('click', close)
      window.removeEventListener('keydown', esc)
      window.removeEventListener('blur', close)
      window.removeEventListener('focus', focus)
      window.removeEventListener('blur', blur)
      claim(null)
    }
  })

  // ⌘C, ⌘X e ⌘V li prende il menu «Modifica» prima della pagina: con il fuoco su una riga si chiedono al core
  let claimed: boolean | null = null
  function claim(focused: EventTarget | null) {
    const on = focused instanceof HTMLElement && !!tree?.contains(focused) && !(focused instanceof HTMLInputElement)
    if (on === claimed) return
    claimed = on
    void (async () => {
      try {
        await editKeysClaim(on)
      } catch {
        /* restano le voci del menu */
      }
    })()
  }

  /** Il menu resta dentro la finestra, qualunque sia la sua altezza. */
  function fit(node: HTMLElement) {
    const r = node.getBoundingClientRect()
    node.style.left = `${Math.max(4, Math.min(r.left, window.innerWidth - r.width - 4))}px`
    node.style.top = `${Math.max(4, Math.min(r.top, window.innerHeight - r.height - 4))}px`
  }
  const isRootPath = (p: string) => folders.includes(p)

  async function run(op: () => Promise<unknown>): Promise<boolean> {
    error = null
    try {
      await op()
      return true
    } catch (e) {
      const err = asFsError(e)
      error = err.code === 'forbidden' ? 'Percorso fuori dal progetto' : err.message
      return false
    }
  }

  // ---------- selezione ----------

  async function focusRow(path: string) {
    cursor = path
    await tick()
    const el = [...(tree?.querySelectorAll<HTMLElement>('[data-path]') ?? [])].find((n) => n.dataset.path === path)
    el?.focus()
    el?.scrollIntoView?.({ block: 'nearest' })
  }

  function select(paths: string[], at = paths[0] ?? null) {
    picked = paths
    anchor = cursor = at
  }

  const activate = (e: DirEntry) => (e.isDir ? void toggle(e) : void editor.open(e.path))

  function onRowClick(ev: MouseEvent, e: DirEntry) {
    if (ev.shiftKey) {
      picked = rangeBetween(order, anchor ?? e.path, e.path)
      anchor ??= e.path
      cursor = e.path
    } else if (ev.metaKey) {
      picked = selected.includes(e.path) ? selected.filter((p) => p !== e.path) : [...selected, e.path]
      anchor = cursor = e.path
    } else {
      select([e.path])
      activate(e)
    }
  }

  /** Voci su cui agisce un comando: la selezione senza ciò che è già dentro una cartella selezionata; per ciò che le
   *  modifica mai la cartella del progetto. */
  const targets = () => topmost(selected)
  const movable = () => {
    const t = targets()
    return readOnly || t.some(isRootPath) ? [] : t
  }

  // ---------- operazioni ----------

  async function refreshClip() {
    try {
      clip = await fsClipboardState()
    } catch {
      /* appunti non leggibili: resta l'ultimo stato */
    }
  }

  async function copy(cut: boolean) {
    const paths = cut ? movable() : targets()
    if (paths.length && (await run(() => fsClipboardWrite(paths, cut)))) await refreshClip()
  }

  /** Esito di incolla e duplica: ricarica le cartelle toccate, fa seguire le schede, seleziona ciò che è arrivato. */
  async function placed(r: FsPlaceResult) {
    for (const i of r.items) if (i.moved && i.from !== i.to) editor.repath(i.from, i.to)
    const dirs = new Set(r.items.flatMap((i) => [parentOf(i.to), ...(i.moved ? [parentOf(i.from)] : [])]))
    await Promise.all([...dirs].filter((d) => children[d] || folders.includes(d) || r.items.some((i) => parentOf(i.to) === d)).map(load))
    if (r.error) error = r.error
    if (!r.items.length) return
    for (const i of r.items) expanded[parentOf(i.to)] = true
    select(r.items.map((i) => i.to))
    await focusRow(r.items[0].to)
  }

  async function place(label: string, op: () => Promise<FsPlaceResult>, dir?: string) {
    if (readOnly || busy) return
    busy = label
    let r: FsPlaceResult | undefined
    await run(async () => (r = await op()))
    busy = null
    // elementi di un server: lo scaricamento si segue nell'elenco dei trasferimenti
    if (r?.transfer && dir) ssh.track(r.transfer, { serverId: '', dir, remote: false })
    if (r) await placed(r)
    await refreshClip()
  }

  function paste(e: DirEntry) {
    const dir = e.isDir ? e.path : parentOf(e.path)
    return place('Incollo…', () => fsPaste(dir), dir)
  }

  function duplicate() {
    const paths = movable()
    if (paths.length) void place('Duplico…', () => fsDuplicate(paths))
  }

  async function trashAll() {
    const paths = movable()
    if (!paths.length) return
    const gone = (p: string) => paths.some((d) => p === d || p.startsWith(d + '/'))
    // poi il fuoco va alla riga seguente rimasta (o a quella prima): la tastiera continua da lì
    const at = order.indexOf(paths[paths.length - 1])
    const next = order.slice(at).find((p) => !gone(p)) ?? order.slice(0, at).reverse().find((p) => !gone(p))
    let done = true
    for (const p of paths) {
      if (!(done = await run(() => fsTrash(p)))) break
      editor.closeUnder(p)
    }
    await Promise.all([...new Set(paths.map(parentOf))].map(load))
    if (!done || !next) return
    select([next])
    await focusRow(next)
  }

  async function copyPaths(relative: boolean) {
    const text = targets().map((p) => (relative && !isRootPath(p) ? relativeToFolders(p, folders) : p)).join('\n')
    if (text) await run(() => navigator.clipboard.writeText(text))
    await refreshClip()
  }

  /** Modifiche Git della selezione (vuoto se non ce ne sono o la cartella non è fidata). */
  const changes = () => (readOnly ? [] : gitTargets(git.status, selected))

  async function revert() {
    error = null
    for (const t of changes()) {
      const ok = await git.revert(t.repo, t.paths)
      if (ok === undefined) error = git.error ?? "Un'altra operazione git è in corso"
      if (!ok) return
      // i file nuovi sono nel Cestino: le loro schede si chiudono (gli altri si ricaricano da disco)
      for (const e of t.entries) if (e.untracked || e.staged === 'A' || e.staged === 'R') editor.closeUnder(`${t.repo.replace(/\/+$/, '')}/${e.path}`)
    }
  }

  function showChanges() {
    const [t] = changes()
    const e = t?.entries[0]
    if (t && e) void git.openDiff(t.repo, e, !e.unstaged && !e.untracked)
  }

  function openMenu(ev: MouseEvent, e: DirEntry) {
    if (!selected.includes(e.path)) select([e.path])
    cursor = e.path
    menu = { x: ev.clientX, y: ev.clientY, entry: e }
    void refreshClip()
    if (!readOnly) void git.refresh()
  }

  // ---------- tastiera ----------

  function move(delta: number, extend: boolean) {
    const i = order.indexOf(focusable)
    const next = order[Math.max(0, Math.min(order.length - 1, i + delta))]
    if (!next) return
    if (extend) {
      anchor ??= focusable
      picked = rangeBetween(order, anchor, next)
    } else select([next])
    void focusRow(next)
  }

  function onkeydown(ev: KeyboardEvent) {
    if (ev.target instanceof HTMLInputElement || ev.isComposing || ev.ctrlKey) return
    const e = rows.find((r) => r.path === focusable)
    if (!e) return
    // un comando agisce sulla riga con il fuoco, se niente è selezionato
    const ensure = () => selected.length || select([e.path])
    const open = e.isDir && !!expanded[e.path]
    let act: (() => void) | undefined
    if (ev.metaKey) {
      // con ⌥ `key` è un altro carattere («ç»): conta il tasto
      if (ev.code === 'KeyC' && ev.altKey) act = () => void copyPaths(ev.shiftKey)
      else if (ev.altKey || ev.shiftKey) return
      else if (ev.code === 'KeyC') act = () => void copy(false)
      else if (ev.code === 'KeyX') act = () => void copy(true)
      else if (ev.code === 'KeyV') act = () => void paste(e)
      else if (ev.code === 'KeyD') act = duplicate
      else if (ev.key === 'Backspace') act = () => void trashAll()
    } else if (!ev.altKey) {
      if (ev.key === 'ArrowDown') act = () => move(1, ev.shiftKey)
      else if (ev.key === 'ArrowUp') act = () => move(-1, ev.shiftKey)
      else if (ev.key === 'ArrowRight') act = () => (e.isDir && !open ? void toggle(e) : open && move(1, false))
      else if (ev.key === 'ArrowLeft') {
        act = () => {
          if (open) return void toggle(e)
          if (isRootPath(e.path)) return
          select([parentOf(e.path)])
          void focusRow(parentOf(e.path))
        }
      } else if (ev.key === 'Enter') act = () => activate(e)
      else if (ev.key === 'F2') act = () => !readOnly && !isRootPath(e.path) && startRename(e)
    }
    if (!act) return
    ev.preventDefault()
    ev.stopPropagation()
    if (!ev.key.startsWith('Arrow')) ensure()
    act()
  }

  function startNew(kind: 'file' | 'dir', dir: string) {
    menu = null
    expanded[dir] = true
    if (!children[dir]) void load(dir)
    editing = { kind, parent: dir, value: '' }
  }

  function startRename(e: DirEntry) {
    menu = null
    editing = { kind: 'rename', path: e.path, value: e.name }
  }

  /** Fuoco nel campo del nome; rinominando si seleziona il nome senza l'estensione. */
  function nameField(node: HTMLInputElement, e: DirEntry | null) {
    node.focus()
    // dopo che `bind:value` ha scritto il nome
    if (e) void tick().then(() => node.setSelectionRange(0, stemLength(e.name, e.isDir)))
  }

  async function commit() {
    const ed = editing
    editing = null
    const value = ed?.value.trim()
    if (!ed || !value || value.includes('/')) return
    if (ed.kind === 'rename' && ed.path) {
      const to = `${parentOf(ed.path)}/${value}`
      if (to !== ed.path) {
        await run(async () => {
          await fsRename(ed.path!, to)
          editor.repath(ed.path!, to)
          await load(parentOf(to))
          select([to])
          await focusRow(to)
        })
      }
    } else if (ed.parent) {
      const path = `${ed.parent}/${value}`
      await run(async () => {
        await fsCreate(path, ed.kind === 'dir')
        await load(ed.parent!)
        if (ed.kind === 'file') await editor.open(path)
      })
    }
    for (const d of Object.keys(children)) void load(d)
  }

  function openTerminal(e: DirEntry) {
    menu = null
    terminals.open(e.isDir ? e.path : parentOf(e.path))
  }

  function onDrop(ev: DragEvent, target: DirEntry) {
    ev.preventDefault()
    dropTarget = null
    if (readOnly) return
    // dal server: download nella cartella di destinazione
    const remote = ev.dataTransfer?.getData(REMOTE_DRAG)
    if (remote) {
      try {
        const d = JSON.parse(remote)
        if (target.isDir && d && typeof d.serverId === 'string' && typeof d.path === 'string') void ssh.downloadTo(d.serverId, [d.path], target.path)
      } catch {
        /* dati non validi: niente */
      }
      return
    }
    if (target.isDir) void moveTo(draggedPaths(ev), target)
  }

  function draggedPaths(ev: DragEvent): string[] {
    try {
      const v: unknown = JSON.parse(ev.dataTransfer?.getData(LOCAL_DRAG) || '[]')
      return Array.isArray(v) ? v.filter((p) => typeof p === 'string') : []
    } catch {
      return []
    }
  }

  async function moveTo(paths: string[], target: DirEntry) {
    const from = paths.filter((p) => !isRootPath(p) && p !== target.path && parentOf(p) !== target.path && !target.path.startsWith(p + '/'))
    if (!from.length) return
    const items: FsPlaceResult['items'] = []
    let failed: string | null = null
    for (const p of from) {
      const to = `${target.path}/${nameOf(p)}`
      if (await run(() => fsRename(p, to))) items.push({ from: p, to, moved: true })
      else failed ??= `«${nameOf(p)}»: ${error}`
    }
    await placed({ items, error: failed })
  }
</script>

{#snippet inputRow(depth: number, entry: DirEntry | null)}
  <input
    class="edit"
    aria-label={entry ? 'Nuovo nome' : 'Nome'}
    style:padding-left="{8 + depth * 14}px"
    use:nameField={entry}
    bind:value={editing!.value}
    onkeydown={(e) => {
      if (e.key === 'Enter') void commit()
      else if (e.key === 'Escape') {
        editing = null
        if (entry) void focusRow(entry.path)
      }
    }}
    onblur={() => void commit()}
  />
{/snippet}

{#snippet node(e: DirEntry, depth: number)}
  {#if editing?.kind === 'rename' && editing.path === e.path}
    {@render inputRow(depth, e)}
  {:else}
    {@const spec = iconFor(e.name, e.isDir, !!expanded[e.path])}
    {@const isRoot = depth === 0 && folders.includes(e.path)}
    <!-- la tastiera è gestita una volta sola, dall'albero -->
    <!-- svelte-ignore a11y_click_events_have_key_events -->
    <div
      class="row"
      class:ignored={e.ignored}
      class:active={editor.active === e.path}
      class:sel={picked.includes(e.path)}
      class:cut={clip.cut.includes(e.path)}
      class:drop={dropTarget === e.path}
      data-path={e.path}
      style:padding-left="{8 + depth * 14}px"
      role="treeitem"
      use:tooltip={isRoot ? `Cartella del progetto: ${e.path}` : relativeToFolders(e.path, folders)}
      aria-selected={picked.includes(e.path)}
      aria-expanded={e.isDir ? !!expanded[e.path] : undefined}
      tabindex={e.path === focusable ? 0 : -1}
      draggable={isRoot ? 'false' : 'true'}
      ondragstart={(ev) => {
        if (isRoot) return ev.preventDefault()
        // una riga fuori dalla selezione si trascina da sola
        if (!selected.includes(e.path)) select([e.path])
        const paths = targets().filter((p) => !isRootPath(p))
        ev.dataTransfer?.setData('text/plain', paths.join('\n'))
        ev.dataTransfer?.setData(PATH_DRAG_TYPE, paths.join('\n'))
        ev.dataTransfer?.setData(LOCAL_DRAG, JSON.stringify(paths))
      }}
      ondragover={(ev) => {
        if (e.isDir && !readOnly) {
          ev.preventDefault()
          dropTarget = e.path
        }
      }}
      ondragleave={() => (dropTarget = null)}
      ondrop={(ev) => onDrop(ev, e)}
      onclick={(ev) => onRowClick(ev, e)}
      oncontextmenu={(ev) => {
        ev.preventDefault()
        ev.stopPropagation()
        openMenu(ev, e)
      }}
    >
      <span class="chev" class:open={e.isDir && expanded[e.path]} aria-hidden="true">
        {#if e.isDir}
          <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M3.500 2 6.500 5 3.500 8" /></svg>
        {/if}
      </span>
      <span class="ic" class:loading={e.isDir && expanded[e.path] && !children[e.path]}>
        <FileIcon id={spec.id} dim={spec.dim} size={isRoot ? 17 : 16} root={isRoot} />
      </span>
      <span class="name">{e.name}</span>
    </div>
    {#if e.isDir && expanded[e.path]}
      {#if editing && editing.kind !== 'rename' && editing.parent === e.path}
        {@render inputRow(depth + 1, null)}
      {/if}
      {#each children[e.path] ?? [] as c (c.path)}
        {@render node(c, depth + 1)}
      {/each}
    {/if}
  {/if}
{/snippet}

<div class="tree" role="tree" tabindex="-1" aria-multiselectable="true" bind:this={tree} {onkeydown} 
  onfocusin={(ev) => {
    claim(ev.target)
    // i comandi agiscono sulla riga con il fuoco, comunque l'abbia avuto
    const path = ev.target instanceof HTMLElement ? ev.target.dataset.path : undefined
    if (path) cursor = path
    if (clip.cut.length) void refreshClip()
  }}
  onfocusout={(ev) => claim(ev.relatedTarget)}
>
  {#each folders as f (f)}
    {@const root: DirEntry = { name: nameOf(f), path: f, isDir: true, ignored: false }}
    {@render node(root, 0)}
  {/each}
  {#if busy}<p class="busy" role="status">{busy}</p>{/if}
  {#if error}<p class="err" role="alert">{error}</p>{/if}
</div>

{#snippet entry(label: string, shortcut: string, tip: string, off: boolean, act: () => void)}
  <button
    role="menuitem"
    aria-disabled={off}
    use:tooltip={tip}
    onclick={() => {
      if (off) return
      act() // prima di chiudere: legge la voce del menu
      menu = null
    }}>{label}{#if shortcut}<span class="key" aria-hidden="true">{shortcut}</span>{/if}</button>
{/snippet}

{#key menu}{#if menu}
  {@const e = menu.entry}
  {@const one = selected.length < 2}
  {@const anyRoot = selected.some(isRootPath)}
  {@const dir = e.isDir ? e.path : parentOf(e.path)}
  {@const git = changes()}
  {@const ro = 'Cartella non fidata: sola lettura'}
  <div use:overlay use:fit class="menu glass-strong" style:left="{menu.x}px" style:top="{menu.y}px" role="menu">
    {#if one && !e.isDir}
      {@render entry('Apri', '↵', 'Apri il file nell\'editor', false, () => activate(e))}
      {@render entry('Vedi modifiche', '', git.length ? 'Confronta con Git' : 'Nessuna modifica rispetto a Git', !git.length, showChanges)}
      <hr />
    {/if}
    {#if one}
      {@render entry('Nuovo file', '', readOnly ? ro : 'Crea un nuovo file in questa cartella', readOnly, () => startNew('file', dir))}
      {@render entry('Nuova cartella', '', readOnly ? ro : 'Crea una nuova cartella qui dentro', readOnly, () => startNew('dir', dir))}
      <hr />
    {/if}
    {#if !anyRoot}{@render entry('Taglia', '⌘X', readOnly ? ro : 'Sposta con «Incolla»', readOnly, () => void copy(true))}{/if}
    {@render entry('Copia', '⌘C', 'Copia negli appunti (anche per il Finder)', false, () => void copy(false))}
    {@render entry('Incolla', '⌘V', readOnly ? ro : clip.files ? `Incolla in ${nameOf(dir)}` : 'Negli appunti non ci sono file', readOnly || !clip.files, () => void paste(e))}
    {#if !anyRoot}{@render entry('Duplica', '⌘D', readOnly ? ro : 'Crea una copia qui accanto', readOnly, duplicate)}{/if}
    <hr />
    {@render entry('Copia percorso', '⌥⌘C', 'Copia il percorso completo', false, () => void copyPaths(false))}
    {@render entry('Copia percorso relativo', '⇧⌥⌘C', 'Copia il percorso dalla cartella del progetto', false, () => void copyPaths(true))}
    <hr />
    {@render entry('Annulla modifiche…', '', readOnly ? ro : git.length ? 'Torna all\'ultimo commit (chiede conferma)' : 'Nessuna modifica rispetto a Git', !git.length, () => void revert())}
    {#if !anyRoot}
      <hr />
      {#if one}{@render entry('Rinomina', 'F2', readOnly ? ro : 'Cambia il nome', readOnly, () => startRename(e))}{/if}
      {@render entry('Sposta nel Cestino', '⌘⌫', readOnly ? ro : 'Sposta nel Cestino (si può recuperare)', readOnly, () => void trashAll())}
    {/if}
    <hr />
    {@render entry('Mostra nel Finder', '', 'Apri il Finder con questo elemento selezionato', false, () => void run(() => fsReveal(e.path)))}
    {@render entry('Apri terminale qui', '', readOnly ? 'Cartella non fidata: terminale disattivato' : 'Apri un terminale in questa cartella', readOnly, () => openTerminal(e))}
  </div>
{/if}{/key}

<style>
  .tree { height: 100%; overflow: auto; font-size: 12.5px; user-select: none; outline: none; }
  .row {
    display: flex; align-items: center; gap: 5px; height: 24px; padding-right: 8px;
    border-radius: 6px; cursor: default; color: var(--txt); white-space: nowrap;
    transition: background var(--dur);
  }
  .row:hover { background: var(--glass); }
  .row.active { background: var(--glass2); }
  .row.sel { background: var(--glass2); box-shadow: inset 2px 0 0 var(--accent); }
  .row:focus { outline: none; }
  .row:focus-visible { outline: 1px solid var(--edge); outline-offset: -1px; }
  .row.cut { opacity: 0.45; }
  .row.drop { outline: 1px solid var(--accent); }
  .row.ignored { opacity: 0.45; }
  .chev { width: 10px; height: 10px; color: var(--faint); flex: none; display: flex; }
  .chev svg { transition: transform 170ms ease; }
  .chev.open svg { transform: rotate(90deg); }
  .row:hover .chev { color: var(--dim); }
  .ic { width: 18px; height: 18px; flex: none; display: flex; align-items: center; justify-content: center; }
  .ic.loading { opacity: 0.55; animation: pulse 1s ease-in-out infinite; }
  @keyframes pulse { 50% { opacity: 0.9; } }
  @media (prefers-reduced-motion: reduce) {
    .chev svg { transition: none; }
    .ic.loading { animation: none; }
  }
  .name { overflow: hidden; text-overflow: ellipsis; }
  .edit {
    width: 100%; box-sizing: border-box; height: 24px; background: var(--glass2); color: var(--txt);
    border: 1px solid var(--accent); border-radius: 6px; font: inherit; outline: none;
  }
  .err { margin: 8px; color: var(--wait); font-size: 12px; }
  .busy { margin: 8px; color: var(--dim); font-size: 12px; }
  .menu hr { border: 0; border-top: 1px solid var(--edge-soft); margin: 4px 6px; }
  .key { margin-left: auto; padding-left: 18px; color: var(--faint); }
  .menu {
    position: fixed; z-index: 90; min-width: 170px; max-height: calc(100vh - 8px); overflow-y: auto; padding: 4px; display: flex; flex-direction: column;
  }
  .menu button {
    display: flex; text-align: left; white-space: nowrap; background: none; border: 0; color: var(--txt); padding: 5px 10px;
    border-radius: 6px; font-size: 12.5px; cursor: default;
  }
  .menu button:hover:not([aria-disabled='true']) { background: var(--glass2); }
  .menu button[aria-disabled='true'] { opacity: 0.4; cursor: default; }
</style>
