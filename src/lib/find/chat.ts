/** Ricerca ⌘F nella conversazione aperta: le occorrenze si trovano sui dati, così valgono anche per le righe che la
 *  virtualizzazione non ha disegnato. Si cerca in ciò che si legge sempre: messaggi, risposte, domande, avvisi. */
import type { Row } from '../conv/reduce'
import { appNoticeText, isAppNotice } from '../conv/limits'
import { findIn } from './text'

export type ChatMatch = { row: number; nth: number }

export function rowText({ item }: Row): string {
  switch (item.kind) {
    case 'user':
      return isAppNotice(item.text) ? appNoticeText(item.text) : item.text
    case 'assistant':
      return item.text
    case 'ask':
      return [item.prompt, ...item.options, ...item.questions.flatMap((q) => [q.header, q.question, ...q.options.flatMap((o) => [o.label, o.description])])].join('\n')
    default:
      return ''
  }
}

export function chatMatches(rows: Row[], q: string, caseSensitive: boolean): ChatMatch[] {
  if (!q) return []
  return rows.flatMap((r, row) => findIn(rowText(r), q, caseSensitive).map((_, nth) => ({ row, nth })))
}

/** Occorrenza da cui partire: la prima dalla riga `fromRow` (la prima in vista) in giù, altrimenti l'ultima. */
export function startAt(matches: ChatMatch[], fromRow: number): number {
  if (!matches.length) return -1
  const i = matches.findIndex((m) => m.row >= fromRow)
  return i === -1 ? matches.length - 1 : i
}
