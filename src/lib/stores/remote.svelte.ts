import { convRemoteControl } from '../ipc'
import { errorText } from '../errors'
import { bridgeView, claudeUrl, type RemoteState } from '../conv/remote'
import type { ClaudeEvent } from '../types'
import { chat } from './chat.svelte'

export type RemoteView = { state: RemoteState; url: string | null }
type Pending = { sid: string; enabled: boolean }

/** Remote Control per conversazione: vive con il processo della CLI (chiusa l'app è spento). La risposta con il link
 *  arriva come `controlResponse` con l'id restituito dal core; può arrivare anche prima di quell'id. */
export class RemoteStore {
  states = $state<Record<string, RemoteView>>({})
  private pending = new Map<string, Pending>()
  /** Risposte arrivate prima che il core restituisse il loro id (ultime poche). */
  private early = new Map<string, ClaudeEvent & { kind: 'controlResponse' }>()

  async set(sid: string, enabled: boolean) {
    const cur = this.states[sid]
    if (enabled && cur?.url) {
      chat.addNotice(sid, `Remote Control è già attivo: ${cur.url}`)
      return
    }
    if (enabled) this.states[sid] = { state: 'connecting', url: null }
    else delete this.states[sid]
    let id: string | null
    try {
      id = await convRemoteControl(sid, enabled)
    } catch (e) {
      if (enabled) {
        delete this.states[sid]
        chat.addNotice(sid, `Remote Control non attivato: ${errorText(e)}`)
      }
      return
    }
    if (!id) return
    const ev = this.early.get(id)
    this.early.delete(id)
    if (ev) this.answer({ sid, enabled }, ev)
    else this.pending.set(id, { sid, enabled })
  }

  onEvent(sid: string, ev: ClaudeEvent) {
    if (ev.kind === 'bridge') {
      const cur = this.states[sid]
      if (cur) this.states[sid] = { ...cur, state: bridgeView(ev.state) }
      return
    }
    if (ev.kind !== 'controlResponse') return
    const p = this.pending.get(ev.requestId)
    if (p) {
      this.pending.delete(ev.requestId)
      return this.answer(p, ev)
    }
    this.early.set(ev.requestId, ev)
    if (this.early.size > 20) this.early.delete(this.early.keys().next().value!)
  }

  private answer(p: Pending, ev: ClaudeEvent & { kind: 'controlResponse' }) {
    if (!p.enabled) return
    const cur = this.states[p.sid]
    if (!cur) return // spenta nel frattempo
    if (!ev.ok) {
      delete this.states[p.sid]
      const err = (ev.payload as { error?: unknown } | null)?.error
      chat.addNotice(p.sid, `Remote Control non attivato: ${typeof err === 'string' && err ? err : 'la CLI ha rifiutato la richiesta'}`)
      return
    }
    const url = claudeUrl((ev.payload as { session_url?: unknown } | null)?.session_url)
    this.states[p.sid] = { ...cur, url }
    chat.addNotice(p.sid, url ? `Remote Control attivo: ${url}` : 'Remote Control attivo')
  }
}

export const remote = new RemoteStore()
