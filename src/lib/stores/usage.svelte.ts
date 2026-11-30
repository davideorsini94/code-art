import type { RateWindow } from '../conv/usage'

const KEY = 'codeart.usage'

/** Ultimi limiti d'uso ricevuti da una conversazione qualsiasi (valgono per tutto l'account). Tenuti anche in
 *  localStorage: alla riapertura si vedono subito, con il tempo al ripristino che resta giusto. */
class UsageStore {
  windows = $state<RateWindow[]>(load())

  set(windows: RateWindow[]) {
    this.windows = windows
    try {
      localStorage.setItem(KEY, JSON.stringify(windows))
    } catch {
      /* spazio esaurito o storage non disponibile: resta in memoria */
    }
  }
}

function load(): RateWindow[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '[]')
    return Array.isArray(v) ? v.filter((w) => w && typeof w.name === 'string' && typeof w.status === 'string') : []
  } catch {
    return []
  }
}

export const usage = new UsageStore()
