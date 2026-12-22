import { claudeModels } from '../ipc'
import type { ModelInfo } from '../types'

const KEY = 'codeart.models'
const EVERY_MS = 15 * 60_000
/** Tornando sulla finestra si aggiorna solo se è passato almeno questo tempo. */
const FOCUS_GAP_MS = 2 * 60_000

/** Modelli offerti dalla CLI (l'elenco di `/model` in Claude Code), dall'ultima risposta di `initialize` di una
 *  conversazione qualsiasi: valgono per tutto l'account. Tenuti in localStorage per averli prima che parta un processo. */
class ModelsStore {
  list = $state<ModelInfo[]>(load())
  private timer: ReturnType<typeof setInterval> | undefined
  private last = 0

  set(list: ModelInfo[]) {
    this.list = list
    try {
      localStorage.setItem(KEY, JSON.stringify(list))
    } catch {
      /* storage non disponibile: resta in memoria */
    }
  }

  /** L'elenco della CLI installata ora (può essere stata aggiornata). Senza risposta resta quello salvato. */
  async refresh() {
    this.last = Date.now()
    const list = sanitizeModels(await claudeModels().catch(() => null))
    if (list.length && JSON.stringify(list) !== JSON.stringify(this.list)) this.set(list)
  }

  private onFocus = () => {
    if (Date.now() - this.last >= FOCUS_GAP_MS) void this.refresh()
  }

  /** Aggiorna subito, poi ogni 15 minuti e tornando sulla finestra: niente riavvio dopo un aggiornamento della CLI. */
  start() {
    this.stop()
    void this.refresh()
    this.timer = setInterval(() => void this.refresh(), EVERY_MS)
    window.addEventListener('focus', this.onFocus)
  }

  stop() {
    clearInterval(this.timer)
    window.removeEventListener('focus', this.onFocus)
  }
}

/** Solo voci ben formate (la risposta arriva dalla CLI). */
export function sanitizeModels(v: unknown): ModelInfo[] {
  if (!Array.isArray(v)) return []
  const str = (x: unknown) => (typeof x === 'string' ? x : '')
  return v
    .filter((m) => m && typeof m.value === 'string' && m.value && typeof m.displayName === 'string')
    .map((m) => ({ value: m.value, resolvedModel: str(m.resolvedModel), displayName: m.displayName, description: str(m.description) }))
}

function load(): ModelInfo[] {
  try {
    return sanitizeModels(JSON.parse(localStorage.getItem(KEY) ?? '[]'))
  } catch {
    return []
  }
}

export const models = new ModelsStore()
