/** ⌘F al riquadro giusto: quello che contiene l'elemento con il fuoco, altrimenti l'ultimo cliccato. Ogni riquadro
 *  cercabile si registra con l'azione `findZone`; con il fuoco nell'editor ⌘F resta a Monaco (che ha la sua ricerca). */

const zones = new Map<Element, () => void>()
let last: Element | null = null
let tracking = false

function zoneOf(node: Node | null): Element | null {
  for (let el = node instanceof Element ? node : (node?.parentElement ?? null); el; el = el.parentElement) {
    if (zones.has(el)) return el
  }
  return null
}

function track() {
  if (tracking || typeof document === 'undefined') return
  tracking = true
  document.addEventListener('pointerdown', (e) => (last = zoneOf(e.target as Node | null)), true)
}

export function findZone(node: Element, open: () => void) {
  track()
  zones.set(node, open)
  let cur = open
  return {
    update: (next: () => void) => {
      cur = next
      zones.set(node, cur)
    },
    destroy: () => {
      zones.delete(node)
      if (last === node) last = null
    },
  }
}

/** Il riquadro è sullo schermo (un pannello chiuso resta montato, nascosto). */
function shown(el: Element): boolean {
  for (let n: Element | null = el; n; n = n.parentElement) {
    if (n instanceof HTMLElement && (n.hidden || getComputedStyle(n).display === 'none')) return false
  }
  return true
}

/** Ascoltatore `keydown` della finestra. */
export function onFindKey(e: KeyboardEvent) {
  if (!e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || e.defaultPrevented) return
  if (e.code !== 'KeyF' && e.key.toLowerCase() !== 'f') return
  const active = document.activeElement
  if (active?.closest('.monaco-editor')) return
  // il fuoco in un elemento fuori da ogni riquadro (palette, un campo, un dialogo) non ricade sull'ultimo cliccato
  const focused = active && active !== document.body && active !== document.documentElement
  const z = focused ? zoneOf(active) : last?.isConnected ? last : null
  const open = z && shown(z) ? zones.get(z) : undefined
  if (!open) return
  e.preventDefault()
  open()
}
