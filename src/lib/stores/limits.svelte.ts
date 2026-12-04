import type { UnlistenFn } from '@tauri-apps/api/event'
import { listenProject } from '../events'
import { limitsResume, limitsRuleClear, limitsState } from '../ipc'
import { toRateWindows } from '../conv/limits'
import type { LimitsState } from '../types'
import { chat } from './chat.svelte'
import { usage } from './usage.svelte'

/** Soglie dei limiti d'uso: la regola di ogni conversazione (la fa rispettare il core, `src-tauri/src/limits/`),
 *  gli avvisi di Code Art nella chat e le ultime letture di `/usage` per la riga dei limiti. */
class LimitsStore {
  states = $state<Record<string, LimitsState>>({})
  private unlisten: UnlistenFn[] = []
  private generation = 0
  private loading = new Map<string, Promise<void>>()

  async start(projectId: string) {
    this.stop()
    const gen = ++this.generation
    const subs = await Promise.all([
      listenProject<LimitsState>('limits:state', projectId, (ev) => this.apply(ev.payload)),
      listenProject<{ sessionId: string; text: string }>('limits:notice', projectId, (ev) => chat.addNotice(ev.payload.sessionId, ev.payload.text)),
    ])
    if (gen !== this.generation) return subs.forEach((u) => u())
    this.unlisten = subs
  }

  stop() {
    this.generation++
    this.unlisten.forEach((u) => u())
    this.unlisten = []
  }

  private apply(s: LimitsState) {
    this.states = { ...this.states, [s.sessionId]: s }
    if (s.usage) usage.set(toRateWindows(s.usage))
  }

  /** Stato della conversazione dal core, una volta (poi lo aggiornano gli eventi `limits:state`). */
  ensure(sessionId: string): Promise<void> {
    if (this.states[sessionId]) return Promise.resolve()
    let p = this.loading.get(sessionId)
    if (!p) {
      p = Promise.resolve()
        .then(() => limitsState(sessionId))
        .then((s) => this.apply(s))
        .catch(() => {})
        .finally(() => this.loading.delete(sessionId))
      this.loading.set(sessionId, p)
    }
    return p
  }

  clear = (sessionId: string) => limitsRuleClear(sessionId)
  resume = (sessionId: string) => limitsResume(sessionId)
}

export const limits = new LimitsStore()
