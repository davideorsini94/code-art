import { convRemoteControl, convRemoteStates } from '../ipc'
import { listenProject } from '../events'
import { errorText } from '../errors'
import { claudeUrl, type RemoteState } from '../conv/remote'
import { chat } from './chat.svelte'

export type RemoteView = { state: RemoteState; url: string | null }
/** Stato di Remote Control come lo manda il core (`conv:remote`): `off` = spento. */
export type RemoteStatus = { state: RemoteState | 'off'; url: string | null; error: string | null }

/** Remote Control per conversazione, specchio dello stato che tiene il core per ogni processo della CLI (il core sa
 *  quali risposte sono sue, cosa dice la CLI e quando il processo finisce). */
export class RemoteStore {
  states = $state<Record<string, RemoteView>>({})
  private unlisten: (() => void) | undefined
  private project: string | null = null

  async init(projectId: string) {
    if (this.project === projectId) return
    this.unlisten?.()
    this.project = projectId
    this.states = {}
    try {
      this.unlisten = await listenProject<RemoteStatus & { sessionId: string }>('conv:remote', projectId, (e) => this.apply(e.payload.sessionId, e.payload))
    } catch {
      /* senza eventi resta lo stato restituito dai comandi */
    }
    try {
      for (const [sid, st] of await convRemoteStates()) this.apply(sid, st, true)
    } catch {
      /* nessuno stato da rileggere */
    }
  }

  async set(sid: string, enabled: boolean) {
    const cur = this.states[sid]
    if (enabled && cur?.url) {
      chat.addNotice(sid, `Remote Control è già attivo: ${cur.url}`)
      return
    }
    try {
      this.apply(sid, await convRemoteControl(sid, enabled))
    } catch (e) {
      chat.addNotice(sid, `Remote Control ${enabled ? 'non attivato' : 'non spento'}: ${errorText(e)}`)
    }
  }

  /** `quiet` = stato riletto, senza avvisi nella chat. */
  apply(sid: string, st: RemoteStatus, quiet = false) {
    const prev = this.states[sid]
    if (st.state === 'off') {
      delete this.states[sid]
      if (st.error && !quiet) chat.addNotice(sid, `Remote Control spento: ${st.error}`)
      return
    }
    const url = claudeUrl(st.url)
    this.states[sid] = { state: st.state, url }
    if (quiet) return
    if (st.error) chat.addNotice(sid, `Remote Control: spegnimento non riuscito (${st.error})`)
    else if (url && url !== prev?.url) chat.addNotice(sid, `Remote Control attivo: ${url}`)
  }
}

export const remote = new RemoteStore()
