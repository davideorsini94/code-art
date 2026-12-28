/** Riordino con il trascinamento, uguale per elenchi e schede. Usa gli eventi del puntatore (non il drag & drop HTML5):
 *  si può rilasciare ovunque, anche oltre l'ultimo elemento, e la barra scorre da sola vicino ai bordi.
 *
 *  Il nodo è il contenitore che scorre; gli elementi hanno `data-sort="<id>"`. L'aspetto (`data-dragging`, `data-drop`)
 *  è in glass.css. */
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
  let dragging = false
  let pos = 0
  /** Dove cadrebbe adesso; `undefined` = resta dov'è. */
  let target: string | null | undefined
  let frame = 0

  const items = () => [...node.querySelectorAll<HTMLElement>('[data-sort]')]
  const edges = (el: HTMLElement) => {
    const r = el.getBoundingClientRect()
    return opts.axis === 'x' ? { start: r.left, end: r.right } : { start: r.top, end: r.bottom }
  }

  function unmark() {
    for (const el of items()) {
      el.removeAttribute('data-drop')
      el.removeAttribute('data-dragging')
    }
  }

  function mark() {
    unmark()
    if (!press) return
    const els = items()
    const box = edges(node)
    // fuori dal contenitore vale il bordo: con l'elenco a finestra ci sono elementi montati ma non visibili
    const at = Math.max(box.start, Math.min(box.end, pos))
    let i = els.findIndex((el) => { const e = edges(el); return at < (e.start + e.end) / 2 })
    if (i < 0) i = els.length
    const from = els.findIndex((el) => el.dataset.sort === press!.id)
    els[from]?.setAttribute('data-dragging', '')
    target = undefined
    if (!els.length || (from >= 0 && (i === from || i === from + 1))) return
    target = els[i]?.dataset.sort ?? null
    if (els[i]) els[i].setAttribute('data-drop', 'before')
    else els[els.length - 1].setAttribute('data-drop', 'after')
  }

  function autoscroll() {
    if (!dragging) return
    const box = edges(node)
    const d = pos < box.start + EDGE ? -STEP : pos > box.end - EDGE ? STEP : 0
    if (d) {
      if (opts.axis === 'x') node.scrollLeft += d
      else node.scrollTop += d
      mark()
    }
    frame = requestAnimationFrame(autoscroll)
  }

  function down(e: PointerEvent) {
    // ctrl+clic su Mac è il menu contestuale
    if (opts.disabled || press || e.button !== 0 || e.ctrlKey) return
    const t = e.target as HTMLElement
    if (t.closest('button, input, textarea')) return
    const id = t.closest<HTMLElement>('[data-sort]')?.dataset.sort
    if (id === undefined) return
    press = { id, x: e.clientX, y: e.clientY, pointerId: e.pointerId }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', end)
    window.addEventListener('blur', end)
    window.addEventListener('keydown', key, true)
    document.addEventListener('selectstart', noSelect)
  }

  function move(e: PointerEvent) {
    if (!press) return
    pos = opts.axis === 'x' ? e.clientX : e.clientY
    if (!dragging) {
      if (Math.hypot(e.clientX - press.x, e.clientY - press.y) < THRESHOLD) return
      dragging = true
      try {
        node.setPointerCapture?.(press.pointerId) // così gli eventi arrivano anche sopra gli iframe
      } catch { /* puntatore già rilasciato */ }
      frame = requestAnimationFrame(autoscroll)
    }
    mark()
  }

  function up() {
    const id = press?.id
    const to = target
    const moved = dragging
    end()
    if (!moved) return
    // il clic che segue il rilascio non deve aprire l'elemento
    window.addEventListener('click', swallow, { capture: true, once: true })
    setTimeout(() => window.removeEventListener('click', swallow, true))
    if (id !== undefined && to !== undefined) opts.onmove(id, to)
  }

  function end() {
    cancelAnimationFrame(frame)
    unmark()
    press = null
    dragging = false
    target = undefined
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', up)
    window.removeEventListener('pointercancel', end)
    window.removeEventListener('blur', end)
    window.removeEventListener('keydown', key, true)
    document.removeEventListener('selectstart', noSelect)
  }

  function key(e: KeyboardEvent) {
    if (e.key !== 'Escape' || !dragging) return
    e.preventDefault()
    e.stopPropagation()
    end()
  }
  const noSelect = (e: Event) => e.preventDefault()
  const swallow = (e: Event) => { e.preventDefault(); e.stopPropagation() }

  node.addEventListener('pointerdown', down)
  return {
    update(o: SortableOptions) { opts = o },
    destroy() {
      end()
      window.removeEventListener('click', swallow, true)
      node.removeEventListener('pointerdown', down)
    },
  }
}
