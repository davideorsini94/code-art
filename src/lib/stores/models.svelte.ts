import { claudeModels } from '../ipc'
import type { ModelInfo } from '../types'

const KEY = 'codeart.models'

/** Modelli offerti dalla CLI (l'elenco di `/model` in Claude Code), dall'ultima risposta di `initialize` di una
 *  conversazione qualsiasi: valgono per tutto l'account. Tenuti in localStorage per averli prima che parta un processo. */
class ModelsStore {
  list = $state<ModelInfo[]>(load())

  set(list: ModelInfo[]) {
    this.list = list
    try {
      localStorage.setItem(KEY, JSON.stringify(list))
    } catch {
      /* storage non disponibile: resta in memoria */
    }
  }

  /** All'avvio: l'elenco della CLI installata ora (può essere stata aggiornata). Senza risposta resta quello salvato. */
  async refresh() {
    const list = sanitizeModels(await claudeModels().catch(() => null))
    if (list.length) this.set(list)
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
