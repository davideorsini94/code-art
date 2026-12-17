<script lang="ts">
  import { overlay } from '../../lib/browser/overlay.svelte'
  import { onMount, tick, untrack } from 'svelte'
  import { tooltip } from '../../lib/tooltip'
  import { errorText } from '../../lib/errors'
  import { asFsError, editKeysClaim, sshClipboardState, sshClipboardWrite, sshDelete, sshDuplicate, sshList, sshMkdir, sshPaste, sshRename, sshWrite } from '../../lib/ipc'
  import { ssh } from '../../lib/stores/ssh.svelte'
  import { terminals } from '../../lib/stores/terminals.svelte'
  import { editor } from '../../lib/stores/editor.svelte'
  import { LOCAL_DRAG, REMOTE_DRAG } from '../../lib/drag'
  import { rangeBetween, topmost } from '../../lib/filetree'
  import FileIcon from '../FileIcon.svelte'
  import { iconFor } from '../../lib/fileicons'
  import type { FsPlaceResult, RemoteClipState, RemoteEntry } from '../../lib/types'

  /** Albero di una cartella del server. `disabled` = connessione caduta: l'albero resta visibile, senza azioni. */
  let { serverId, root, disabled = false }: { serverId: string; root: string; disabled?: boolean } = $props()

  const DRAG = REMOTE_DRAG
  let children = $state<Record<string, RemoteEntry[]>>({})
  let truncated = $state<Record<string, boolean>>({})
  let expanded = $state<Record<string, boolean>>({})
  let menu = $state<{ x: number; y: number; entry: RemoteEntry } | null>(null)
  let editing = $state<{ kind: 'file' | 'dir' | 'rename'; parent?: string; path?: string; value: string } | null>(null)
  let dropTarget = $state<string | null>(null)
  let error = $state<string | null>(null)
  let busy = $state<string | null>(null)
  let tree = $state<HTMLElement>()

  // selezione come nell'albero del progetto: `anchor` è l'inizio dell'intervallo di ⇧, `cursor` la riga con il fuoco
  let picked = $state<string[]>([])
  let anchor = $state<string | null>(null)
  let cursor = $state<string | null>(null)
  // appunti remoti (nel core) e file del Mac negli appunti di sistema
  let clip = $state<RemoteClipState>({ serverId: null, paths: [], cut: false, files: false })

  const parentOf = (p: string) => p.slice(0, p.lastIndexOf('/')) || '/'
  const nameOf = (p: string) => p.slice(p.lastIndexOf('/') + 1)
  const join = (dir: string, name: string) => (dir === '/' ? `/${name}` : `${dir}/${name}`)
  // i comandi dei file remoti rifiutano con `FsError` (`{ code, message }`), non con una stringa
  const failure = (e: unknown) => errorText(asFsError(e).message)
  const rootEntry = $derived<RemoteEntry>({ name: root, path: root, isDir: true, isLink: false })

  /** Righe visibili, nell'ordine dell'albero. */
  const rows = $derived.by(() => {
    const out: RemoteEntry[] = []
    const walk = (e: RemoteEntry) => {
      out.push(e)
      if (e.isDir && expanded[e.path]) for (const c of children[e.path] ?? []) walk(c)
    }
    walk(rootEntry)
    return out
  })
  const order = $derived(rows.map((r) => r.path))
  const selected = $derived(order.filter((p) => picked.includes(p)))
  const focusable = $derived(cursor && order.includes(cursor) ? cursor : root)
  const cutHere = $derived(clip.cut && clip.serverId === serverId ? clip.paths : [])
  const canPaste = $derived(!!clip.serverId || clip.files)

  async function load(dir: string) {
    try {
      const l = await sshList(serverId, dir)
      children[dir] = l.entries
      truncated[dir] = !!l.truncated
    } catch (e) {
      delete children[dir]
      error = failure(e)
    }
  }

  async function toggle(e: RemoteEntry) {
    expanded[e.path] = !expanded[e.path]
    if (expanded[e.path] && !children[e.path]) await load(e.path)
  }

  $effect(() => {
    const r = root
    expanded[r] = true
    if (!children[r]) void load(r)
  })

  // trasferimento finito: si rileggono le cartelle già caricate (uno spostamento toglie anche gli originali, che
  // possono stare su questo server anche se la destinazione è altrove)
  // solo il contatore: le cartelle caricate si leggono fuori dal tracciamento (altrimenti ogni cartella aperta dopo
  // rileggerebbe tutto)
  $effect(() => {
    const n = ssh.reloadDir?.n
    if (n !== undefined && !disabled) untrack(() => void reloadAll())
  })

  onMount(() => {
    const close = () => (menu = null)
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && (menu = null)
    const focus = () => {
      void refreshClip()
      claim(document.activeElement)
    }
    const blur = () => claim(null)
    void refreshClip()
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
    const on = !disabled && focused instanceof HTMLElement && !!tree?.contains(focused) && !(focused instanceof HTMLInputElement)
    if (on === claimed) return
    claimed = on
    void editKeysClaim(on).catch(() => {})
  }

  /** Il menu resta dentro la finestra, qualunque sia la sua altezza. */
  function fit(node: HTMLElement) {
    const r = node.getBoundingClientRect()
    node.style.left = `${Math.max(4, Math.min(r.left, window.innerWidth - r.width - 4))}px`
    node.style.top = `${Math.max(4, Math.min(r.top, window.innerHeight - r.height - 4))}px`
  }

  async function run(op: () => Promise<unknown>): Promise<boolean> {
    error = null
    try {
      await op()
      return true
    } catch (e) {
      error = failure(e)
      return false
    }
  }

  const reloadAll = () => Promise.all(Object.keys(children).map(load))

  async function refreshClip() {
    try {
      clip = await sshClipboardState()
    } catch {
      /* resta l'ultimo stato */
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

  function activate(e: RemoteEntry) {
    if (e.isDir) void toggle(e)
    else if (!disabled) void editor.openRemote(serverId, e.path)
  }

  function onRowClick(ev: MouseEvent, e: RemoteEntry) {
    if (ev.shiftKey) {
      picked = rangeBetween(order, anchor ?? e.path, e.path)
      anchor ??= e.path
      cursor = e.path
    } else if (ev.metaKey) {
      picked = selected.includes(e.path) ? selected.filter((p) => p !== e.path) : [...selected, e.path]
      anchor = cursor = e.path
    } else {
      select([e.path])
      if (e.isDir) void toggle(e)
    }
  }

  /** Voci su cui agisce un comando: la selezione senza ciò che sta già dentro una cartella selezionata; per ciò che
   *  le modifica mai la radice. */
  const targets = () => topmost(selected)
  const movable = () => targets().filter((p) => p !== root)

  // ---------- operazioni ----------

  async function copy(cut: boolean) {
    const paths = cut ? movable() : targets()
    if (paths.length && (await run(() => sshClipboardWrite(serverId, paths, cut)))) await refreshClip()
  }

  /** Esito di incolla e duplica: ricarica, fa seguire le schede, seleziona ciò che è arrivato; un trasferimento si
   *  segue nell'elenco dei trasferimenti. */
  async function placed(r: FsPlaceResult, dir: string) {
    if (r.transfer) ssh.track(r.transfer, { serverId, dir, remote: true })
    for (const i of r.items) if (i.moved && i.from !== i.to) editor.repathRemote(serverId, i.from, i.to)
    for (const i of r.items) expanded[parentOf(i.to)] = true
    await Promise.all([...new Set([...Object.keys(children), ...r.items.map((i) => parentOf(i.to))])].map(load))
    if (r.error) error = r.error
    if (!r.items.length) return
    select(r.items.map((i) => i.to))
    await focusRow(r.items[0].to)
  }

  async function place(label: string, dir: string, op: () => Promise<FsPlaceResult>) {
    if (disabled || busy) return
    busy = label
    let r: FsPlaceResult | undefined
    await run(async () => (r = await op()))
    busy = null
    if (r) await placed(r, dir)
    await refreshClip()
  }

  function paste(e: RemoteEntry) {
    const dir = e.isDir ? e.path : parentOf(e.path)
    void place('Incollo…', dir, () => sshPaste(serverId, dir))
  }

  function duplicate() {
    const paths = movable()
    if (paths.length) void place('Duplico…', parentOf(paths[0]), () => sshDuplicate(serverId, paths))
  }

  async function copyPaths() {
    const text = targets().join('\n')
    if (text) await run(() => navigator.clipboard.writeText(text))
    await refreshClip()
  }

  function startNew(kind: 'file' | 'dir', dir: string) {
    menu = null
    expanded[dir] = true
    if (!children[dir]) void load(dir)
    editing = { kind, parent: dir, value: '' }
  }

  function startRename(e: RemoteEntry) {
    menu = null
    editing = { kind: 'rename', path: e.path, value: e.name }
  }

  async function commit() {
    const ed = editing
    editing = null
    const value = ed?.value.trim()
    if (!ed || !value || value.includes('/')) return
    if (ed.kind === 'rename' && ed.path) {
      const from = ed.path
      const to = join(parentOf(from), value)
      if (to !== from && (await run(() => sshRename(serverId, from, to)))) editor.repathRemote(serverId, from, to)
    } else if (ed.parent) {
      const path = join(ed.parent, value)
      await run(() => (ed.kind === 'dir' ? sshMkdir(serverId, path) : sshWrite(serverId, path, '', '')))
    }
    await reloadAll()
  }

  async function removeAll() {
    menu = null
    const paths = movable()
    if (!paths.length) return
    // la conferma è nativa, del core (una sola per tutti): annullata = errore, e va bene così
    if (await run(() => sshDelete(serverId, paths))) {
      for (const p of paths) editor.markRemoteRemoved(serverId, p)
      select([])
    }
    await reloadAll()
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
    const ensure = () => selected.length || select([e.path])
    const open = e.isDir && !!expanded[e.path]
    let act: (() => void) | undefined
    if (ev.metaKey) {
      if (disabled) return
      // con ⌥ `key` è un altro carattere («ç»): conta il tasto
      if (ev.code === 'KeyC' && ev.altKey) act = () => void copyPaths()
      else if (ev.altKey || ev.shiftKey) return
      else if (ev.code === 'KeyC') act = () => void copy(false)
      else if (ev.code === 'KeyX') act = () => void copy(true)
      else if (ev.code === 'KeyV') act = () => paste(e)
      else if (ev.code === 'KeyD') act = duplicate
      else if (ev.key === 'Backspace') act = () => void removeAll()
    } else if (!ev.altKey) {
      if (ev.key === 'ArrowDown') act = () => move(1, ev.shiftKey)
      else if (ev.key === 'ArrowUp') act = () => move(-1, ev.shiftKey)
      else if (ev.key === 'ArrowRight') act = () => (e.isDir && !open ? void toggle(e) : open && move(1, false))
      else if (ev.key === 'ArrowLeft') {
        act = () => {
          if (open) return void toggle(e)
          if (e.path === root) return
          select([parentOf(e.path)])
          void focusRow(parentOf(e.path))
        }
      } else if (ev.key === 'Enter') act = () => activate(e)
      else if (ev.key === 'F2') act = () => !disabled && e.path !== root && startRename(e)
    }
    if (!act) return
    ev.preventDefault()
    ev.stopPropagation()
    if (!ev.key.startsWith('Arrow')) ensure()
    act()
  }

  function openMenu(ev: MouseEvent, e: RemoteEntry) {
    ev.preventDefault()
    ev.stopPropagation()
    if (!selected.includes(e.path)) select([e.path])
    cursor = e.path
    if (!disabled) menu = { x: ev.clientX, y: ev.clientY, entry: e }
    void refreshClip()
  }

  function onDrop(ev: DragEvent, target: RemoteEntry) {
    ev.preventDefault()
    dropTarget = null
    if (disabled || !target.isDir) return
    // dal progetto: upload nella cartella di destinazione
    const local = ev.dataTransfer?.getData(LOCAL_DRAG)
    if (local) {
      try {
        const paths = JSON.parse(local)
        if (Array.isArray(paths) && paths.length && paths.every((p) => typeof p === 'string')) void ssh.upload(serverId, paths, target.path)
      } catch {
        /* dati non validi: niente */
      }
      return
    }
    let from: string | null = null
    try {
      const d = JSON.parse(ev.dataTransfer?.getData(DRAG) || 'null')
      if (d && d.serverId === serverId && typeof d.path === 'string') from = d.path
    } catch {
      /* non è un trascinamento di questo albero */
    }
    if (!from || from === root || from === target.path || target.path.startsWith(from + '/') || parentOf(from) === target.path) return
    const to = join(target.path, nameOf(from))
    void run(async () => {
      await sshRename(serverId, from!, to)
      editor.repathRemote(serverId, from!, to)
      expanded[target.path] = true
      await reloadAll()
    })
  }
</script>

{#snippet inputRow(depth: number)}
  <!-- svelte-ignore a11y_autofocus -->
  <input
    class="edit"
    aria-label="Nome"
    style:padding-left="{8 + depth * 14}px"
    autofocus
    bind:value={editing!.value}
    onkeydown={(e) => {
      if (e.key === 'Enter') void commit()
      else if (e.key === 'Escape') editing = null
    }}
    onblur={() => void commit()}
  />
{/snippet}

{#snippet node(e: RemoteEntry, depth: number)}
  {#if editing?.kind === 'rename' && editing.path === e.path}
    {@render inputRow(depth)}
  {:else}
    {@const spec = iconFor(e.name, e.isDir, !!expanded[e.path])}
    {@const isRoot = depth === 0}
    <!-- svelte-ignore a11y_click_events_have_key_events (la tastiera la gestisce l'albero, `onkeydown`) -->
    <div
      class="row"
      class:active={selected.includes(e.path)}
      class:cut={cutHere.includes(e.path)}
      class:drop={dropTarget === e.path}
      style:padding-left="{8 + depth * 14}px"
      role="treeitem"
      data-path={e.path}
      use:tooltip={e.isLink ? `${e.path} (collegamento)` : e.path}
      aria-selected={selected.includes(e.path)}
      aria-expanded={e.isDir ? !!expanded[e.path] : undefined}
      tabindex={e.path === focusable ? 0 : -1}
      draggable={isRoot || disabled ? 'false' : 'true'}
      ondragstart={(ev) => {
        if (isRoot || disabled) return ev.preventDefault()
        ev.dataTransfer?.setData(DRAG, JSON.stringify({ serverId, path: e.path }))
      }}
      ondragover={(ev) => {
        if (e.isDir && !disabled) {
          ev.preventDefault()
          dropTarget = e.path
        }
      }}
      ondragleave={() => (dropTarget = null)}
      ondrop={(ev) => onDrop(ev, e)}
      onclick={(ev) => onRowClick(ev, e)}
      ondblclick={() => {
        if (!e.isDir && !disabled) void editor.openRemote(serverId, e.path)
      }}
      oncontextmenu={(ev) => openMenu(ev, e)}
    >
      <span class="chev" class:open={e.isDir && expanded[e.path]} aria-hidden="true">
        {#if e.isDir}
          <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M3.500 2 6.500 5 3.500 8" /></svg>
        {/if}
      </span>
      <span class="ic" class:loading={e.isDir && expanded[e.path] && !children[e.path]}>
        <FileIcon id={spec.id} dim={spec.dim} size={16} root={isRoot} />
      </span>
      <span class="name">{e.name}</span>
    </div>
    {#if e.isDir && expanded[e.path]}
      {#if editing && editing.kind !== 'rename' && editing.parent === e.path}
        {@render inputRow(depth + 1)}
      {/if}
      {#each children[e.path] ?? [] as c, i (`${i}:${c.path}`)}
        {@render node(c, depth + 1)}
      {/each}
      {#if truncated[e.path]}<p class="more" style:padding-left="{8 + (depth + 1) * 14}px">Elenco troncato (oltre 10 000 voci)</p>{/if}
    {/if}
  {/if}
{/snippet}

<div class="tree" class:off={disabled} role="tree" tabindex="-1" aria-multiselectable="true" aria-label="File sul server" bind:this={tree} {onkeydown}
  onfocusin={(ev) => {
    claim(ev.target)
    const path = ev.target instanceof HTMLElement ? ev.target.dataset.path : undefined
    if (path) cursor = path
  }}
  onfocusout={(ev) => claim(ev.relatedTarget)}
>
  {@render node(rootEntry, 0)}
  {#if busy}<p class="more" role="status">{busy}</p>{/if}
  {#if error}<p class="err">{error}</p>{/if}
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
  {@const anyRoot = selected.includes(root)}
  {@const dir = e.isDir ? e.path : parentOf(e.path)}
  <div use:overlay use:fit class="menu glass-strong" style:left="{menu.x}px" style:top="{menu.y}px" role="menu">
    {#if one && e.isDir}
      {@render entry('Nuovo file', '', 'Crea un nuovo file sul server in questa cartella', false, () => startNew('file', e.path))}
      {@render entry('Nuova cartella', '', 'Crea una nuova cartella sul server qui dentro', false, () => startNew('dir', e.path))}
      <hr />
    {/if}
    {#if !anyRoot}{@render entry('Taglia', '⌘X', 'Sposta con «Incolla» (anche su un altro server o nel progetto)', false, () => void copy(true))}{/if}
    {@render entry('Copia', '⌘C', 'Copia per incollare qui, su un altro server o nel progetto', false, () => void copy(false))}
    {@render entry('Incolla', '⌘V', canPaste ? `Incolla in ${nameOf(dir) || '/'}` : 'Negli appunti non ci sono file', !canPaste, () => paste(e))}
    {#if !anyRoot}{@render entry('Duplica', '⌘D', 'Crea una copia qui accanto, sul server', false, duplicate)}{/if}
    <hr />
    {@render entry('Copia percorso', '⌥⌘C', 'Copia il percorso sul server', false, () => void copyPaths())}
    {#if !anyRoot}
      <hr />
      {#if one}{@render entry('Rinomina', 'F2', 'Cambia il nome', false, () => startRename(e))}{/if}
      {@render entry('Elimina', '⌘⌫', 'Elimina sul server (chiede conferma; non c\'è Cestino)', false, () => void removeAll())}
    {/if}
    <hr />
    {@render entry('Apri terminale qui', '', 'Apre un terminale sul server in questa cartella', false, () => terminals.openRemote(serverId, e.isDir ? e.path : parentOf(e.path)))}
    {@render entry('Scarica nel progetto…', '', 'Copia nella prima cartella del progetto', false, () => void ssh.download(serverId, e.path))}
  </div>
{/if}{/key}

<style>
  .tree { overflow: auto; font-size: 12.5px; user-select: none; outline: none; }
  .tree.off { opacity: 0.45; }
  .row {
    display: flex; align-items: center; gap: 5px; height: 24px; padding-right: 8px;
    border-radius: 6px; cursor: default; color: var(--txt); white-space: nowrap;
    transition: background var(--dur);
  }
  .row:hover { background: var(--glass); }
  .row.active { background: var(--glass2); }
  .row.drop { outline: 1px solid var(--accent); }
  .row:focus { outline: none; }
  .row:focus-visible { outline: 1px solid var(--edge); outline-offset: -1px; }
  .row.cut { opacity: 0.45; }
  .chev { width: 10px; height: 10px; color: var(--faint); flex: none; display: flex; }
  .chev svg { transition: transform 170ms ease; }
  .chev.open svg { transform: rotate(90deg); }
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
  .err { margin: 8px; color: var(--wait); font-size: 12px; overflow-wrap: anywhere; }
  .more { margin: 2px 0; color: var(--faint); font-size: 11.5px; }
  .menu { position: fixed; z-index: 90; min-width: 180px; padding: 4px; display: flex; flex-direction: column; }
  .menu button {
    text-align: left; background: none; border: 0; color: var(--txt); padding: 6px 10px;
    border-radius: 6px; font-size: 12.5px; cursor: default;
  }
  .menu button { display: flex; align-items: center; }
  .menu button:hover:not([aria-disabled='true']) { background: var(--glass2); }
  .menu button[aria-disabled='true'] { opacity: 0.4; }
  .menu hr { border: 0; border-top: 1px solid var(--edge-soft); margin: 4px 6px; }
  .key { margin-left: auto; padding-left: 18px; color: var(--faint); }
</style>
