import type { ChatItem } from '../types'

/** Artifact pubblicato su claude.ai citato in una conversazione. */
export type Artifact = { id: string; url: string; title: string | null }

const URL_RE = /https:\/\/claude\.ai\/artifact\/([A-Za-z0-9_-]+)/g
// solo ciò che lo strumento ha appena pubblicato: gli altri link nei risultati (tipi di artifact, letture) no
const PUBLISHED_RE = /(?:Created a new Artifact at|Updated the Artifact at) https:\/\/claude\.ai\/artifact\/([A-Za-z0-9_-]+)/g
const MD_LINK_RE = /\[([^\]\n]{1,200})\]\(https:\/\/claude\.ai\/artifact\/([A-Za-z0-9_-]+)\)/g

const isArtifactsTool = (name: string) => name.startsWith('mcp__claude-artifacts__')

/** Artifact di claude.ai citati nella conversazione (pubblicati dagli strumenti o linkati da Claude): uno per id, il
 *  più recente in alto. Titolo: quello dato allo strumento di pubblicazione (l'ultimo), se no il testo del link. */
export function conversationArtifacts(items: ChatItem[]): Artifact[] {
  const last = new Map<string, number>()
  const toolTitle = new Map<string, string>()
  const linkTitle = new Map<string, string>()
  let pos = 0
  const seen = (id: string) => last.set(id, pos++)
  for (const it of items) {
    if (it.kind === 'tool' && isArtifactsTool(it.name) && it.result) {
      const title = (it.input as { title?: unknown } | null)?.title
      for (const m of it.result.matchAll(PUBLISHED_RE)) {
        seen(m[1])
        if (typeof title === 'string' && title.trim()) toolTitle.set(m[1], title.trim())
      }
    } else if (it.kind === 'assistant') {
      for (const m of it.text.matchAll(MD_LINK_RE)) linkTitle.set(m[2], m[1].trim())
      for (const m of it.text.matchAll(URL_RE)) seen(m[1])
    }
  }
  return [...last.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([id]) => ({ id, url: `https://claude.ai/artifact/${id}`, title: toolTitle.get(id) ?? linkTitle.get(id) ?? null }))
}
