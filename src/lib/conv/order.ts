import type { Conversation, ConvStatus } from '../types'

const RANK: Record<ConvStatus, number> = { waiting: 0, working: 1, idle: 2 }

/** Ordine della colonna: waiting, working, idle; nel gruppo lastActivity decrescente. Le archiviate sono escluse
 *  (o, con `archivedOnly`, sono le uniche mostrate). Non muta l'input. */
export function sortConversations(list: Conversation[], archivedOnly = false): Conversation[] {
  return list
    .filter((c) => c.archived === archivedOnly)
    .sort((a, b) => RANK[a.status] - RANK[b.status] || b.lastActivity - a.lastActivity)
}

/** Applica l'ordine scelto a mano a un elenco già ordinato: le conversazioni che non ne fanno parte (nuove) restano in
 *  cima, nell'ordine automatico. `null` = solo ordine automatico. */
export function applyOrder(sorted: Conversation[], order: string[] | null): Conversation[] {
  if (!order) return sorted
  const at = new Map(order.map((id, i) => [id, i]))
  return [...sorted].sort((a, b) => (at.get(a.sessionId) ?? -1) - (at.get(b.sessionId) ?? -1))
}

const orderKey = (projectId: string) => `codeart.convorder.${projectId}`

export function loadOrder(projectId: string): string[] | null {
  try {
    const v = JSON.parse(localStorage.getItem(orderKey(projectId)) ?? 'null')
    return Array.isArray(v) && v.every((x) => typeof x === 'string') ? v : null
  } catch {
    return null
  }
}

export function saveOrder(projectId: string, order: string[] | null): void {
  try {
    if (order) localStorage.setItem(orderKey(projectId), JSON.stringify(order))
    else localStorage.removeItem(orderKey(projectId))
  } catch {
    /* storage non disponibile: l'ordine resta solo in memoria */
  }
}

export const waitingCount = (list: Conversation[]): number => list.filter((c) => !c.archived && c.status === 'waiting').length

/** Conversazioni "attive" = working + waiting (non archiviate). */
export const activeCount = (list: Conversation[]): number => list.filter((c) => !c.archived && c.status !== 'idle').length

/** Inserisce o sostituisce per `sessionId`; restituisce una nuova lista. */
export function upsertConversation(list: Conversation[], c: Conversation): Conversation[] {
  const i = list.findIndex((x) => x.sessionId === c.sessionId)
  if (i < 0) return [...list, c]
  const next = list.slice()
  next[i] = c
  return next
}

/** Oltre questo numero di schede la lista mostra solo quelle visibili. */
export const WINDOW_THRESHOLD = 50
const OVERSCAN = 6

/** Intervallo [start, end) di schede da rendere; altezza scheda fissa. */
export function windowRange(count: number, scrollTop: number, viewport: number, rowHeight: number): { start: number; end: number } {
  if (count <= WINDOW_THRESHOLD) return { start: 0, end: count }
  const first = Math.floor(scrollTop / rowHeight)
  const visible = Math.ceil(viewport / rowHeight)
  return { start: Math.max(0, first - OVERSCAN), end: Math.min(count, first + visible + OVERSCAN) }
}

export const waitingLabel = (n: number): string => `${n} ${n === 1 ? 'ti aspetta' : 'ti aspettano'}`
export const activeLabel = (n: number): string => (n === 1 ? '1 conversazione attiva' : `${n} conversazioni attive`)

/** Senza la conversazione eliminata; restituisce una nuova lista. */
export const removeConversation = (list: Conversation[], sessionId: string): Conversation[] => list.filter((c) => c.sessionId !== sessionId)

