import { tick } from 'svelte'

/** Riordino con il trascinamento, uguale per elenchi e schede. Usa gli eventi del puntatore (non il drag & drop HTML5):
 *  si può rilasciare ovunque, anche oltre l'ultimo elemento, e la barra scorre da sola vicino ai bordi.
 *
 *  Una copia dell'elemento si stacca e segue il puntatore lungo l'asse; gli altri scorrono per fargli posto e al
 *  rilascio la copia va a posarsi nello spazio aperto. Il DOM non cambia ordine finché non si rilascia.
 *
 *  Il nodo è il contenitore che scorre; gli elementi hanno `data-sort="<id>"`. L'aspetto (`.sort-ghost`,
 *  `data-sorting`, `data-dragging`) è in glass.css. */
export interface SortableOptions {
  axis: 'x' | 'y'
  /** `id` va messo prima di `before`; `null` = in fondo. Non viene chiamata se l'elemento resta dov'è. */
  onmove: (id: string, before: string | null) => void
  disabled?: boolean
}

/** Sotto questa distanza è un clic, non un trascinamento. */
const THRESHOLD = 5
/** Fascia vicino ai bordi in cui il contenitore scorre, e di quanto a ogni fotogramma. */
const EDGE = 28
const STEP = 8
/** Durata e curva con cui la copia si posa e gli altri si assestano (come in glass.css). */
const SETTLE: KeyframeAnimationOptions = { duration: 200, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' }

/** Nuovo elenco con `id` prima di `before` (o in fondo con `null`); id sconosciuti lasciano l'ordine com'è. */
export function moveBefore<T>(list: T[], id: T, before: T | null): T[] {
  if (id === before || !list.includes(id) || (before !== null && !list.includes(before))) return [...list]
  const rest = list.filter((x) => x !== id)
  rest.splice(before === null ? rest.length : rest.indexOf(before), 0, id)
  return rest
}

export function sortable(node: HTMLElement, options: SortableOptions) {
  let opts = options
  let press: { id: string; x: number; y: number; pointerId: number } | null = null
  let ghost: HTMLElement | null = null
  let pos = 0
  let grab = 0 // distanza tra il puntatore e l'inizio dell'elemento
  let origin = 0 // inizio dell'elemento quando è stato preso (coordinate della finestra)
  let base = 0 // da offsetLeft/offsetTop a coordinate della finestra, con lo scorrimento a zero
  let source = { start: 0, size: 0, gap: 0 } // posto di partenza, in coordinate offset
  /** Dove cadrebbe adesso; `undefined` = resta dov'è. */
  let target: string | null | undefined
  let frame = 0
  let finishLanding: (() => void) | null = null

  const horizontal = () => opts.axis === 'x'
  const items = () => [...node.querySelectorAll<HTMLElement>('[data-sort]')]
  const find = (id: string) => items().find((el) => el.dataset.sort === id)
  const scroll = () => (horizontal() ? node.scrollLeft : node.scrollTop)
  const edges = (el: HTMLElement) => {
    const r = el.getBoundingClientRect()
    return horizontal() ? { start: r.left, end: r.right } : { start: r.top, end: r.bottom }
  }
  /** Posto dell'elemento senza contare gli spostamenti animati (getBoundingClientRect li conterebbe). */
  const slot = (el: HTMLElement) => (horizontal() ? { start: el.offsetLeft, size: el.offsetWidth } : { start: el.offsetTop, size: el.offsetHeight })
  const shift = (px: number) => (px ? `translate${horizontal() ? 'X' : 'Y'}(${px}px)` : '')

  function lift(el: HTMLElement) {
    const r = el.getBoundingClientRect()
    const all = items()
    const i = all.indexOf(el)
    const s = slot(el)
    // spazio tra due elementi: si apre un posto grande quanto l'elemento più lo spazio
    const [a, b] = i > 0 ? [slot(all[i - 1]), s] : [s, all[i + 1] ? slot(all[i + 1]) : null]
    source = { ...s, gap: b ? Math.max(0, b.start - a.start - a.size) : 0 }
    origin = edges(el).start
    base = origin - s.start + scroll()
    grab = (horizontal() ? press!.x : press!.y) - origin

    ghost = el.cloneNode(true) as HTMLElement
    for (const a of ['data-sort', 'data-id', 'role', 'tabindex']) ghost.removeAttribute(a)
    ghost.setAttribute('aria-hidden', 'true')
    ghost.inert = true
    ghost.classList.add('sort-ghost')
    ghost.dataset.axis = opts.axis // non una classe: `x` è già il pulsante di chiusura delle schede
    Object.assign(ghost.style, { position: 'fixed', left: `${r.left}px`, top: `${r.top}px`, right: 'auto', width: `${r.width}px`, height: `${r.height}px` })
    document.body.append(ghost)
    node.setAttribute('data-sorting', '')
    document.documentElement.setAttribute('data-grabbing', '')
  }

  /** Porta la copia sotto il puntatore e sposta gli altri per aprire il posto. */
  function place() {
    if (!press || !ghost) return
    const all = items()
    const own = all.find((el) => el.dataset.sort === press!.id)
    if (own) {
      own.setAttribute('data-dragging', '')
      source = { ...source, ...slot(own) } // l'elenco può essersi riordinato sotto; se non è montato vale l'ultimo posto noto
    }
    const box = edges(node)
    const start = Math.max(box.start, Math.min(box.end - source.size, pos - grab))
    ghost.style.transform = shift(start - origin)

    const from = start - base + scroll()
    const others = all.filter((el) => el !== own).map((el) => ({ el, ...slot(el) }))
    // superato = il bordo che avanza ha passato la metà dell'elemento
    const after = (o: { start: number }) => o.start > source.start
    const passed = (o: { start: number; size: number }) => {
      const mid = o.start + o.size / 2
      return after(o) ? from + source.size > mid : from < mid
    }
    const moved = others.filter(passed)
    for (const o of others) {
      const px = passed(o) ? (after(o) ? -1 : 1) * (source.size + source.gap) : 0
      if (o.el.style.transform !== shift(px)) o.el.style.transform = shift(px)
    }
    target = moved.length ? (others.find((o) => (after(o) ? !passed(o) : passed(o)))?.el.dataset.sort ?? null) : undefined
  }

  function loop() {
    if (!ghost) return
    const box = edges(node)
    const d = pos < box.start + EDGE ? -STEP : pos > box.end - EDGE ? STEP : 0
    if (d && horizontal()) node.scrollLeft += d
    else if (d) node.scrollTop += d
    place() // a ogni fotogramma: con l'elenco a finestra gli elementi si montano scorrendo
    frame = requestAnimationFrame(loop)
  }

  function down(e: PointerEvent) {
    // ctrl+clic su Mac è il menu contestuale
    if (opts.disabled || press || e.button !== 0 || e.ctrlKey) return
    const t = e.target as HTMLElement
    if (t.closest('button, input, textarea')) return
    const id = t.closest<HTMLElement>('[data-sort]')?.dataset.sort
    if (id === undefined) return
    finishLanding?.()
    press = { id, x: e.clientX, y: e.clientY, pointerId: e.pointerId }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', cancel)
    window.addEventListener('blur', cancel)
    window.addEventListener('keydown', key, true)
    document.addEventListener('selectstart', noSelect)
  }

  function move(e: PointerEvent) {
    if (!press) return
    pos = horizontal() ? e.clientX : e.clientY
    if (!ghost) {
      if (Math.hypot(e.clientX - press.x, e.clientY - press.y) < THRESHOLD) return
      const el = find(press.id)
      if (!el) return cancel()
      lift(el)
      try {
        node.setPointerCapture?.(press.pointerId) // così gli eventi arrivano anche sopra gli iframe
      } catch { /* puntatore già rilasciato */ }
      frame = requestAnimationFrame(loop)
    }
    place()
  }

  function up() {
    if (ghost) {
      // il clic che segue il rilascio non deve aprire l'elemento
      window.addEventListener('click', swallow, { capture: true, once: true })
      setTimeout(() => window.removeEventListener('click', swallow, true))
    }
    finish(target)
  }
  const cancel = () => finish(undefined)

  /** Fine del trascinamento: l'ordine cambia subito, poi tutto scivola da dov'era al posto nuovo. */
  function finish(to: string | null | undefined) {
    const id = press?.id
    const flying = ghost
    release()
    if (!flying || id === undefined) return
    const seen = new Map(items().map((el) => [el.dataset.sort, edges(el).start]))
    node.removeAttribute('data-sorting')
    for (const el of items()) el.style.transform = ''
    const landed = () => {
      finishLanding = null
      flying.remove()
      for (const el of items()) el.removeAttribute('data-dragging')
    }
    finishLanding = landed
    if (to !== undefined) opts.onmove(id, to)
    const still = typeof flying.animate !== 'function' || matchMedia('(prefers-reduced-motion: reduce)').matches
    if (still) return landed()
    void tick().then(() => {
      if (finishLanding !== landed) return
      for (const el of items()) {
        const was = seen.get(el.dataset.sort)
        const d = was === undefined ? 0 : was - edges(el).start
        if (Math.abs(d) > 1 && el.dataset.sort !== id) el.animate([{ transform: shift(d) }, { transform: 'none' }], SETTLE)
      }
      const own = find(id)
      if (!own) return landed()
      own.setAttribute('data-dragging', '') // con l'elenco a finestra può essere stato rimontato
      flying.classList.add('landing')
      const end = shift(edges(own).start - origin) || 'none'
      const anim = flying.animate([{ transform: flying.style.transform || 'none' }, { transform: end }], { ...SETTLE, fill: 'forwards' })
      anim.onfinish = () => finishLanding === landed && landed()
    })
  }

  /** Smette di ascoltare; la copia, se c'è, resta a chi chiama. */
  function release() {
    cancelAnimationFrame(frame)
    press = null
    ghost = null
    target = undefined
    document.documentElement.removeAttribute('data-grabbing')
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', up)
    window.removeEventListener('pointercancel', cancel)
    window.removeEventListener('blur', cancel)
    window.removeEventListener('keydown', key, true)
    document.removeEventListener('selectstart', noSelect)
  }

  function key(e: KeyboardEvent) {
    if (e.key !== 'Escape' || !ghost) return
    e.preventDefault()
    e.stopPropagation()
    cancel()
  }
  const noSelect = (e: Event) => e.preventDefault()
  const swallow = (e: Event) => { e.preventDefault(); e.stopPropagation() }

  node.addEventListener('pointerdown', down)
  return {
    update(o: SortableOptions) { opts = o },
    destroy() {
      ghost?.remove()
      release()
      finishLanding?.()
      window.removeEventListener('click', swallow, true)
      node.removeEventListener('pointerdown', down)
    },
  }
}
