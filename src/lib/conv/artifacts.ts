import type { ChatItem } from '../types'

/** Artifact pubblicato su claude.ai citato in una conversazione. */
export type Artifact = { id: string; url: string; title: string | null }

const ID = '([A-Za-z0-9_-]+)'
const URL_RE = new RegExp(`https://claude\\.ai/artifact/${ID}`, 'g')
// solo ciò che lo strumento ha appena pubblicato o aperto: gli altri link nei risultati (tipi di artifact) no
const DONE_RE = new RegExp(`(?:Created a new Artifact at|Updated the Artifact at|Opened the Artifact at|Published [^\\n]{0,500}? at) https://claude\\.ai/artifact/${ID}`, 'g')
const MD_LINK_RE = new RegExp(`\\[([^\\]\\n]{1,200})\\]\\(https://claude\\.ai/artifact/${ID}\\)`, 'g')
// «- **Presentazione di 10 slide:** https://claude.ai/artifact/…»
const BOLD_LABEL_RE = new RegExp(`\\*\\*([^*\\n]{2,80}?):?\\*\\*:?\\s*https://claude\\.ai/artifact/${ID}`, 'g')
const PAGE_TITLE_RE = /<title>([^<]{1,200})<\/title>/i

/** Strumento di Claude per gli artifact: quello integrato (`Artifact`) o un server MCP degli artifact. */
const isArtifactsTool = (name: string) => /artifact/i.test(name) && !/ArtifactData/i.test(name)

// fonti del titolo, dalla più affidabile
const RANK = { tool: 6, page: 5, description: 4, link: 3, file: 2, label: 1 } as const

const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null)
/** Prima frase di una descrizione: «Stato in tempo reale di X: task…» → «Stato in tempo reale di X». */
const clause = (s: string) => {
  const c = s.split(/[:.;\n]| — | - /)[0].trim()
  return c.length > 70 ? `${c.slice(0, 70).replace(/\s+\S*$/, '')}…` : c
}
/** «/…/piano_migrazione-db.html» → «Piano migrazione db». */
const fileTitle = (path: string) => {
  const base = path.split('/').pop()!.replace(/\.[a-z0-9]+$/i, '').replace(/[-_]+/g, ' ').trim()
  return base ? base[0].toUpperCase() + base.slice(1) : null
}

/** Artifact di claude.ai citati nella conversazione (pubblicati o aperti dagli strumenti, linkati da Claude): uno per
 *  id, il più recente in alto, con il titolo più affidabile trovato. */
export function conversationArtifacts(items: ChatItem[]): Artifact[] {
  const last = new Map<string, number>()
  const titles = new Map<string, { title: string; rank: number }>()
  let pos = 0
  const seen = (id: string) => last.set(id, pos++)
  const title = (id: string, t: string | null, rank: number) => {
    const cur = titles.get(id)
    if (t && (!cur || rank >= cur.rank)) titles.set(id, { title: t, rank })
  }
  for (const it of items) {
    if (it.kind === 'tool' && isArtifactsTool(it.name) && it.result) {
      const input = (it.input ?? {}) as Record<string, unknown>
      for (const m of it.result.matchAll(DONE_RE)) {
        seen(m[1])
        title(m[1], text(input.title), RANK.tool)
        const d = text(input.description)
        title(m[1], d && clause(d), RANK.description)
        const f = text(input.file_path)
        title(m[1], f && fileTitle(f), RANK.file)
      }
      // artifact letto: il titolo della sua pagina
      const read = text(input.url)?.match(new RegExp(`claude\\.ai/artifact/${ID}`))?.[1]
      const page = it.result.match(PAGE_TITLE_RE)?.[1]
      if (read && page) {
        seen(read)
        title(read, page.trim(), RANK.page)
      }
    } else if (it.kind === 'assistant') {
      for (const m of it.text.matchAll(MD_LINK_RE)) title(m[2], m[1].trim(), RANK.link)
      for (const m of it.text.matchAll(BOLD_LABEL_RE)) title(m[2], m[1].trim(), RANK.label)
      for (const m of it.text.matchAll(URL_RE)) seen(m[1])
    }
  }
  return [...last.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([id]) => ({ id, url: `https://claude.ai/artifact/${id}`, title: titles.get(id)?.title ?? null }))
}
