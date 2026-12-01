import type { ChatItem } from '../types'
import type { AgentTask } from './reduce'
import { toolSummary } from './tools'

/** Token in forma breve: 950 → "950", 39796 → "39,8k", 120400 → "120k". */
export function formatTokens(n: number): string {
  if (n < 1000) return String(Math.max(0, Math.round(n)))
  const k = n / 1000
  return k >= 100 ? `${Math.round(k)}k` : `${k.toFixed(1).replace(/\.0$/, '').replace('.', ',')}k`
}

/** Durata breve: "12s", "1m 05s", "1h 02m". */
export function formatElapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  if (s < 60) return `${s}s`
  const pad = (x: number) => String(x).padStart(2, '0')
  if (s < 3600) return `${Math.floor(s / 60)}m ${pad(s % 60)}s`
  return `${Math.floor(s / 3600)}h ${pad(Math.floor((s % 3600) / 60))}m`
}

/** Tempo dell'agente: dal vivo mentre lavora (dall'avvio), altrimenti la durata riportata dalla CLI. */
export function agentElapsed(t: AgentTask, now: number): number | null {
  if (t.status === 'running' && t.startedAt !== null) return Math.max(now - t.startedAt, t.durationMs ?? 0)
  return t.durationMs
}

/** Cosa sta facendo l'agente: il passo descritto dalla CLI (senza il prefisso "Running"), altrimenti il suo ultimo
 *  strumento in corso nella conversazione, altrimenti il nome dell'ultimo strumento. */
export function agentStep(t: AgentTask, items: ChatItem[]): string {
  if (t.status !== 'running') return ''
  if (t.activity && t.activity !== t.description) return t.activity.replace(/^Running\s+/, '')
  if (t.toolUseId) {
    for (let i = items.length - 1; i >= 0; i--) {
      const it = items[i]
      if (it.kind === 'tool' && it.parentId === t.toolUseId && it.ok === null) {
        const sum = toolSummary(it.name, it.input)
        return sum ? `${it.name} · ${sum}` : it.name
      }
    }
  }
  return t.lastTool ?? ''
}

/** "3 strumenti · 39,8k token · 12s" (solo le parti note). */
export function agentMeta(t: AgentTask, now: number): string {
  const parts: string[] = []
  if (t.toolUses) parts.push(`${t.toolUses} ${t.toolUses === 1 ? 'strumento' : 'strumenti'}`)
  if (t.tokens) parts.push(`${formatTokens(t.tokens)} token`)
  const el = agentElapsed(t, now)
  if (el !== null) parts.push(formatElapsed(el))
  return parts.join(' · ')
}

export const agentName = (t: AgentTask) => t.description || t.agentType || 'Agente'

const ENDED: Record<string, string> = { completed: 'completato', failed: 'non riuscito', killed: 'fermato', stopped: 'fermato', cancelled: 'annullato' }
/** Stato leggibile: "in esecuzione", "completato", "non riuscito"… */
export const agentStatusLabel = (status: string) => (status === 'running' ? 'in esecuzione' : (ENDED[status] ?? status))
