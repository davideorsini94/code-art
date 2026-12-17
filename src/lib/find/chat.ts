/** Ricerca ⌘F nella conversazione aperta: le occorrenze si contano sui dati, così valgono anche per le righe che la
 *  virtualizzazione non ha disegnato, ma sul testo come appare sullo schermo (il markdown delle risposte è disegnato
 *  a parte, in un documento inerte, e contato con le stesse regole della pagina). Si cerca in ciò che si legge
 *  sempre: messaggi, risposte, domande, avvisi; non negli strumenti né nei pulsanti delle domande. */
import type { Row } from '../conv/reduce'
import type { ChatItem } from '../types'
import { appNoticeText, isAppNotice } from '../conv/limits'
import { renderMarkdown } from '../safe-markdown'
import { findIn, rangesIn } from './text'

export type ChatMatch = { row: number; nth: number }

// gli elementi della chat sono sostituiti quando cambiano (streaming): la cache per oggetto resta valida
const counts = new WeakMap<ChatItem, { key: string; n: number }>()
const rendered = new WeakMap<ChatItem, Map<string, Node>>()

/** Markdown disegnato in un documento inerte (nessuna immagine caricata, nessuno script). */
function markdownOf(item: ChatItem, text: string): Node {
  let m = rendered.get(item)
  if (!m) rendered.set(item, (m = new Map()))
  let node = m.get(text)
  if (!node) {
    node = new DOMParser().parseFromString(`<div>${renderMarkdown(text)}</div>`, 'text/html').body
    m.set(text, node)
  }
  return node
}

function count(item: ChatItem, q: string, cs: boolean): number {
  const plain = (t: string) => findIn(t, q, cs).length
  const md = (t: string) => rangesIn(markdownOf(item, t), q, cs).length
  switch (item.kind) {
    case 'user':
      return plain(isAppNotice(item.text) ? appNoticeText(item.text) : item.text)
    case 'assistant':
      return md(item.text)
    case 'ask':
      return (item.askType === 'plan' ? md(item.prompt) : plain(item.prompt)) + item.questions.reduce((n, x) => n + plain(x.header + x.question), 0)
    default:
      return 0
  }
}

/** Occorrenze di `q` in una riga. */
export function rowCount({ item }: Row, q: string, caseSensitive: boolean): number {
  if (!q) return 0
  const key = `${caseSensitive ? 1 : 0}\u0000${q}`
  const hit = counts.get(item)
  if (hit?.key === key) return hit.n
  const n = count(item, q, caseSensitive)
  counts.set(item, { key, n })
  return n
}

export function chatMatches(rows: Row[], q: string, caseSensitive: boolean): ChatMatch[] {
  if (!q) return []
  const out: ChatMatch[] = []
  rows.forEach((r, row) => {
    for (let nth = 0, n = rowCount(r, q, caseSensitive); nth < n; nth++) out.push({ row, nth })
  })
  return out
}

/** Occorrenza da cui partire: la prima dalla riga `fromRow` (la prima in vista) in giù, altrimenti l'ultima. */
export function startAt(matches: ChatMatch[], fromRow: number): number {
  if (!matches.length) return -1
  const i = matches.findIndex((m) => m.row >= fromRow)
  return i === -1 ? matches.length - 1 : i
}
