import type { ChatItem } from '../types'
import { isSubagent, toolSummary } from './tools'

/** Riga di attività mostrata mentre Claude lavora: cosa fa e un dettaglio su una sola riga. */
export type Activity = { label: string; detail: string }

/** Lunghezza massima del dettaglio: oltre si tiene la fine (il testo cresce in coda), preceduta da `…`. */
export const DETAIL_MAX = 140

/** Ultima riga non vuota del ragionamento, senza il markdown dei titoli (`**…**`, `#`) e con gli spazi compattati. */
export function lastThought(text: string): string {
  const lines = text.split('\n').map((l) => l.replace(/[*#_`]+/g, '').replace(/\s+/g, ' ').trim()).filter(Boolean)
  const last = lines.at(-1) ?? ''
  return last.length > DETAIL_MAX ? '…' + last.slice(last.length - DETAIL_MAX + 1).trimStart() : last
}

/** Dall'ultimo elemento della conversazione: pensa, usa uno strumento, scrive o (fra un passo e l'altro) lavora. */
export function currentActivity(items: ChatItem[]): Activity {
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i]
    if (it.kind === 'thinking') return { label: 'Sta pensando', detail: lastThought(it.text) }
    if (it.kind === 'tool' && it.ok === null) {
      // un passo in corso dentro un subagent dice più del subagent stesso
      if (it.parentId) return { label: `Subagent · ${it.name}`, detail: toolSummary(it.name, it.input) }
      if (isSubagent(it.name)) return { label: 'Subagent', detail: toolSummary(it.name, it.input) }
      return { label: it.name, detail: toolSummary(it.name, it.input) }
    }
    if (it.kind === 'tool' && it.parentId) continue // passo finito di un subagent: conta il subagent
    if (it.kind === 'assistant') return { label: 'Sta scrivendo', detail: '' }
    break
  }
  return { label: 'Sta lavorando', detail: '' }
}
