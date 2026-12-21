<script lang="ts">
  import { onMount, tick, untrack } from 'svelte'
  import ChatItem from './ChatItem.svelte'
  import TodoStrip from './TodoStrip.svelte'
  import ActivityLine from './ActivityLine.svelte'
  import AgentsStrip from './AgentsStrip.svelte'
  import QueueStrip from './QueueStrip.svelte'
  import Composer from './Composer.svelte'
  import LimitsBanner from './LimitsBanner.svelte'
  import ArtifactsButton from './ArtifactsButton.svelte'
  import RemoteChip from './RemoteChip.svelte'
  import ConvTabs from './ConvTabs.svelte'
  import { conversations } from '../lib/stores/conversations.svelte'
  import { chat } from '../lib/stores/chat.svelte'
  import { convInterrupt, convMarkViewed } from '../lib/ipc'
  import { buildRows } from '../lib/conv/reduce'
  import { relativeTime } from '../lib/conv/time'
  import { WINDOW_THRESHOLD } from '../lib/conv/order'
  import { variableRange } from '../lib/conv/window'
  import { shouldStick } from '../lib/conv/stick'
  import { tooltip } from '../lib/tooltip'
  import { STATUS_TIP, convTitle } from '../lib/conv/labels'
  import FindBar from './FindBar.svelte'
  import { findZone } from '../lib/find/zones'
  import { chatMatches, rowCount, startAt } from '../lib/find/chat'
  import { rangesIn } from '../lib/find/text'
  import { paint, unpaint } from '../lib/find/highlight'

  /** Altezza stimata di una riga non ancora misurata. */
  const ESTIMATE = 72
  const STICK_PX = 48

  const id = $derived(conversations.activeId)
  const conv = $derived(conversations.all.find((c) => c.sessionId === id))
  // solo lo stato: un upsert che cambia titolo o attività non deve riscrivere "vista" nel database
  const status = $derived(conv?.status)
  const cs = $derived(id ? chat.states[id] : undefined)
  const rows = $derived(cs ? buildRows(cs.items) : [])

  let now = $state(Date.now())
  let focused = $state(typeof document === 'undefined' ? true : document.hasFocus())
  let scroller = $state<HTMLDivElement>()
  let scrollTop = $state(0)
  let viewport = $state(600)
  let stick = true
  // altezze misurate (non reattive di per sé: `ver` si incrementa al massimo una volta per frame)
  const heights = new Map<string, number>()
  let ver = $state(0)
  let measuring = false

  onMount(() => {
    const tick = setInterval(() => (now = Date.now()), 60_000)
    const on = () => (focused = true)
    const off = () => (focused = false)
    window.addEventListener('focus', on)
    window.addEventListener('blur', off)
    return () => {
      clearInterval(tick)
      window.removeEventListener('focus', on)
      window.removeEventListener('blur', off)
    }
  })

  // cambia la conversazione mostrata (o il pannello viene rimontato): riparte dal fondo, carica la storia o rilegge
  // le richieste aperte. `chat.refresh` legge `chat.states`:
  // va fuori dal tracciamento, altrimenti l'effetto ripartirebbe a ogni frame di streaming e ri-agganciherebbe il fondo.
  let lastId: string | null = null
  $effect(() => {
    const cur = id
    if (!cur) return
    const idChanged = cur !== lastId
    lastId = cur
    stick = shouldStick(stick, { idChanged })
    if (idChanged) heights.clear()
    untrack(() => void chat.refresh(cur))
  })

  // "vista": la conversazione è sullo schermo con la finestra attiva (anche quando cambia lo stato, es. torna `waiting`)
  $effect(() => {
    const sid = id
    void status
    if (sid && focused) void convMarkViewed(sid).catch(() => {})
  })

  const virtual = $derived(rows.length > WINDOW_THRESHOLD)
  const hs = $derived.by(() => {
    void ver
    return rows.map((r) => heights.get(`${id}/${r.item.id}`) ?? ESTIMATE)
  })
  const range = $derived(virtual ? variableRange(hs, scrollTop, viewport) : { start: 0, end: rows.length, top: 0, bottom: 0 })
  const visible = $derived(rows.slice(range.start, range.end))

  // resta agganciato in fondo mentre arriva testo, a meno che l'utente sia salito
  $effect(() => {
    void cs
    void ver
    if (!stick || !scroller) return
    void tick().then(() => {
      if (scroller) scroller.scrollTop = scroller.scrollHeight
    })
  })

  function onscroll(e: Event & { currentTarget: HTMLDivElement }) {
    const el = e.currentTarget
    scrollTop = el.scrollTop
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < STICK_PX
    stick = shouldStick(stick, { idChanged: false, atBottom, scrolledUp: !atBottom })
  }

  function frameBump() {
    if (measuring) return
    measuring = true
    requestAnimationFrame(() => {
      measuring = false
      ver++
    })
  }

  function measureRow(node: HTMLElement, key: string) {
    let k = key
    const ro = new ResizeObserver(() => {
      const h = node.offsetHeight
      if (h && heights.get(k) !== h) {
        heights.set(k, h)
        if (virtual) frameBump()
      }
    })
    ro.observe(node)
    return { update: (next: string) => (k = next), destroy: () => ro.disconnect() }
  }

  function measureViewport(node: HTMLElement) {
    const ro = new ResizeObserver(() => (viewport = node.clientHeight))
    ro.observe(node)
    viewport = node.clientHeight
    return { destroy: () => ro.disconnect() }
  }

  // ---- ricerca (⌘F) nella conversazione aperta ----
  let finding = $state(false)
  let findToken = $state(0)
  let fq = $state({ q: '', cs: false })
  let cur = $state(-1)
  const matches = $derived(finding ? chatMatches(rows, fq.q, fq.cs) : [])
  // durante lo streaming le occorrenze possono cambiare: l'indice resta nei limiti
  const curIdx = $derived(Math.min(cur, matches.length - 1))

  function openFind() {
    finding = true
    findToken++
  }

  function setQuery(q: string, cs: boolean) {
    fq = { q, cs }
    cur = startAt(chatMatches(rows, q, cs), range.start)
    void reveal()
  }

  function step(d: 1 | -1) {
    const n = matches.length
    if (!n) return
    cur = curIdx < 0 ? (d === 1 ? 0 : n - 1) : (curIdx + d + n) % n
    void reveal()
  }

  function closeFind() {
    finding = false
    fq = { q: '', cs: false }
    cur = -1
    unpaint('chat')
  }

  /** Disegna le evidenziazioni nelle righe in pagina (solo quelle disegnate, e solo se hanno occorrenze); restituisce
   *  l'occorrenza attiva, se la sua riga è disegnata. */
  function paintChat(): Range | null {
    const el = scroller
    if (!finding || !el || !fq.q) {
      unpaint('chat')
      return null
    }
    const all: Range[] = []
    let active: Range | null = null
    const at = matches[curIdx]
    visible.forEach((row, i) => {
      if (!rowCount(row, fq.q, fq.cs)) return
      const node = el.querySelector(`[data-row-id="${CSS.escape(row.item.id)}"]`)
      if (!node) return
      const rs = rangesIn(node, fq.q, fq.cs)
      all.push(...rs)
      if (at && at.row === range.start + i && rs.length) active = rs[Math.min(at.nth, rs.length - 1)]
    })
    paint('chat', all, active)
    return active
  }

  /** Porta l'occorrenza in vista se non lo è (anche di lato, in un blocco di codice largo). */
  function bringIntoView(active: Range | null): boolean {
    if (!active || !scroller || typeof active.getBoundingClientRect !== 'function') return false
    const r = active.getBoundingClientRect()
    const box = scroller.getBoundingClientRect()
    if (r.top >= box.top && r.bottom <= box.bottom) return true
    scroller.scrollTop += r.top - box.top - box.height / 3
    scrollTop = scroller.scrollTop
    const host = active.startContainer.parentElement
    host?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
    return false
  }

  // dopo un salto lontano le righe appena disegnate si misurano e spostano tutto: si ricorregge per qualche frame
  let settle = 0

  /** Porta in vista l'occorrenza attiva: prima la sua riga (anche se non è disegnata), poi il punto esatto. */
  async function reveal() {
    const m = matches[curIdx]
    if (!m || !scroller) return paintChat()
    stick = false
    const node = scroller.querySelector(`[data-row-id="${CSS.escape(rows[m.row].item.id)}"]`)
    if (!node) {
      const top = hs.slice(0, m.row).reduce((a, b) => a + b, 0)
      scroller.scrollTop = Math.max(0, top - viewport / 3)
      scrollTop = scroller.scrollTop
    }
    await tick()
    bringIntoView(paintChat())
    settle = 4
  }

  // righe ridisegnate (scorrimento, streaming) o occorrenze cambiate: si rifanno le evidenziazioni
  $effect(() => {
    if (!finding) return
    void visible
    void ver
    void matches
    void curIdx
    void tick().then(() =>
      untrack(() => {
        const active = paintChat()
        if (settle > 0) {
          settle--
          if (bringIntoView(active)) settle = 0
        }
      }),
    )
  })

  // un'altra conversazione: la ricerca riparte da zero (posizione e occorrenze erano dell'altra)
  let findConv: string | null = null
  $effect(() => {
    const cur = id ?? null
    if (cur !== findConv) {
      findConv = cur
      untrack(() => finding && closeFind())
    }
  })

  onMount(() => () => unpaint('chat'))

  const dotClass = $derived(conv ? { working: 'work', waiting: 'wait', idle: 'done' }[conv.status] : 'done')
</script>

<div class="pane" use:findZone={openFind}>
  <ConvTabs />
  {#if !id || !conv}
    <p class="empty">Apri una conversazione dall'elenco o premi ＋ per crearne una nuova.</p>
  {:else}
    <header>
      <div class="chatH">
        <span class="dot {dotClass}" aria-hidden="true" use:tooltip={STATUS_TIP[conv.status]}></span>
        <span class="title" use:tooltip={convTitle(conv.title)}>{convTitle(conv.title)}</span>
        <span class="tools"><RemoteChip sessionId={conv.sessionId} />{#if cs}<ArtifactsButton items={cs.items} />{/if}</span>
      </div>
      {#if conv.prevTitle}
        <div class="was">
          titolo aggiornato {conv.titleChangedAt ? relativeTime(conv.titleChangedAt, now) : ''} · prima: «{conv.prevTitle}»
        </div>
      {/if}
    </header>

    <div class="listwrap">
    {#if finding}
      <FindBar index={matches.length ? curIdx : -1} total={matches.length} focusToken={findToken}
        onquery={setQuery} onnext={() => step(1)} onprev={() => step(-1)} onclose={closeFind} />
    {/if}
    <div class="list" bind:this={scroller} use:measureViewport {onscroll} role="log" aria-label="Messaggi">
      {#if chat.errorFor(id) && !cs}
        <p class="err" role="alert">{chat.errorFor(id)}</p>
      {:else if !cs}
        <p class="empty">Carico la conversazione…</p>
      {:else if rows.length === 0}
        <p class="empty">Nessun messaggio.</p>
      {:else}
        {#if virtual}<div style:height="{range.top}px" aria-hidden="true"></div>{/if}
        {#each visible as row (row.item.id)}
          <div class="r" data-row-id={row.item.id} use:measureRow={`${id}/${row.item.id}`}><ChatItem {row} sessionId={id} /></div>
        {/each}
        {#if virtual}<div style:height="{range.bottom}px" aria-hidden="true"></div>{/if}
      {/if}
    </div>
    </div>

    <div class="bottom">
      {#if cs}<AgentsStrip tasks={cs.tasks} items={cs.items} />{/if}
      {#if cs && conv.status === 'working'}<ActivityLine items={cs.items} />{/if}
      {#if cs}<TodoStrip todos={cs.todos} />{/if}
      {#if cs}<QueueStrip items={cs.items} onSendNow={conv.status === 'working' ? () => convInterrupt(id) : undefined} />{/if}
      <LimitsBanner sessionId={conv.sessionId} />
      <div class="composer-slot" data-slot="composer">
        {#key conv.sessionId}<Composer {conv} />{/key}
      </div>
    </div>
  {/if}
</div>

<style>
  .pane { display: flex; flex-direction: column; height: 100%; min-height: 0; }
  header { flex: none; }
  .chatH { font-size: 16px; font-weight: 650; letter-spacing: -0.01em; display: flex; align-items: center; gap: 9px; }
  .tools { margin-left: auto; display: flex; align-items: center; gap: 6px; flex: none; }
  .title { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .was { color: var(--faint); font-size: 11px; margin: 2px 0 0 17px; }
  .listwrap { position: relative; flex: 1; min-height: 0; display: flex; flex-direction: column; margin-top: 10px; }
  .list { flex: 1; min-height: 0; overflow-y: auto; margin: 0 -4px; padding: 0 4px; }
  .r { padding-bottom: 9px; }
  .bottom { flex: none; display: flex; flex-direction: column; gap: 8px; padding-top: 8px; }
  .composer-slot:empty { display: none; }
  .empty { color: var(--faint); text-align: center; margin-top: 24px; }
  .err { color: var(--err); }
  .dot { width: 8px; height: 8px; border-radius: 50%; flex: none; }
</style>
