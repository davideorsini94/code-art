/** Cose dell'app disegnate sopra le altre (palette, menu, dialoghi, avvisi, suggerimenti). La pagina del browser
 *  interno è una vista nativa sopra tutta la pagina dell'app: se uno di questi elementi cade nel suo spazio, la scheda
 *  browser la nasconde e mostra al suo posto un'istantanea (`BrowserPane`). */
type Area = { x: number; y: number; w: number; h: number }

class Overlays {
  private els = new Set<HTMLElement>()
  /** Cresce a ogni elemento aggiunto o tolto: chi dipende da `covers` lo rilegge. */
  version = $state(0)

  /** Registra un elemento finché non si chiama la funzione restituita (chiamarla due volte non fa nulla). */
  add(el: HTMLElement): () => void {
    this.els.add(el)
    this.version++
    let done = false
    return () => {
      if (done) return
      done = true
      this.els.delete(el)
      this.version++
    }
  }

  /** Un elemento registrato è comparso o sparito senza essere aggiunto o tolto (es. il suggerimento condiviso). */
  touch() {
    this.version++
  }

  /** Qualche elemento registrato e visibile cade nell'area (coordinate della pagina dell'app). */
  covers(a: Area): boolean {
    for (const el of this.els) {
      const r = el.getBoundingClientRect()
      if (r.width <= 0 || r.height <= 0) continue
      if (r.left < a.x + a.w && r.right > a.x && r.top < a.y + a.h && r.bottom > a.y) return true
    }
    return false
  }
}

export const overlays = new Overlays()

/** Azione Svelte da mettere sulla radice di ogni elemento sovrapposto. */
export function overlay(node: HTMLElement) {
  return { destroy: overlays.add(node) }
}
