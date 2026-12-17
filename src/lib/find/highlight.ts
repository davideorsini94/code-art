/** Evidenziazione delle occorrenze con la CSS Custom Highlight API: la pagina non viene modificata (niente `<mark>`
 *  inseriti nel markdown o nei messaggi). Più riquadri possono cercare insieme: ognuno ha la sua parte, sommata qui.
 *  Colori in `app.css` (`::highlight(ca-find)`, `::highlight(ca-find-active)`). */

type Part = { all: Range[]; active: Range | null }
const parts = new Map<string, Part>()

type Registry = { set(name: string, h: unknown): unknown; delete(name: string): unknown }

function registry(): { reg: Registry; Make: new (...r: Range[]) => unknown } | null {
  const css = (globalThis as { CSS?: { highlights?: Registry } }).CSS
  const Make = (globalThis as { Highlight?: new (...r: Range[]) => unknown }).Highlight
  return css?.highlights && Make ? { reg: css.highlights, Make } : null
}

function apply() {
  const api = registry()
  if (!api) return
  const all = [...parts.values()].flatMap((p) => p.all)
  const active = [...parts.values()].flatMap((p) => (p.active ? [p.active] : []))
  if (all.length) api.reg.set('ca-find', new api.Make(...all))
  else api.reg.delete('ca-find')
  if (active.length) {
    // sopra le altre occorrenze, qualunque sia l'ordine nel registro
    const h = new api.Make(...active) as { priority?: number }
    h.priority = 1
    api.reg.set('ca-find-active', h)
  } else api.reg.delete('ca-find-active')
}

export function paint(owner: string, all: Range[], active: Range | null) {
  parts.set(owner, { all, active })
  apply()
}

export function unpaint(owner: string) {
  if (parts.delete(owner)) apply()
}
