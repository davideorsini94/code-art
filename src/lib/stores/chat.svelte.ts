import { remote } from './remote.svelte'
import type { UnlistenFn } from '@tauri-apps/api/event'
import { convAnswer, convEdit, convHistory, convPending } from '../ipc'
import { listenProject } from '../events'
import { errorText } from '../errors'
import { answerAsk, appendUser, initialState, reconcile, reduceAll, rewindTo, type ChatState } from '../conv/reduce'
import { conversations } from './conversations.svelte'
import { usage } from './usage.svelte'
import { models, sanitizeModels } from './models.svelte'
import { APP_PREFIX, isAppNotice } from '../conv/limits'
import type { ClaudeEvent, ConvEventPayload } from '../types'

/** Quante conversazioni tengono lo stato in memoria (le ultime viste). */
export const CACHE_SIZE = 5

/** Un frame; a finestra nascosta i frame non partono, quindi si ripiega su un timer. */
const frame = (cb: () => void) =>
  typeof requestAnimationFrame === 'function' && !(typeof document !== 'undefined' && document.hidden) ? requestAnimationFrame(cb) : setTimeout(cb, 16)

/**
 * Stato delle conversazioni aperte di recente: storia (`conv_history`) + eventi `conv:event`.
 * - sessione in cache: gli eventi si accumulano e si applicano al massimo una volta per frame;
 * - sessione in caricamento: gli eventi si tengono da parte e si applicano sopra la storia appena letta;
 * - altre sessioni: gli eventi si scartano (alla prossima apertura la storia dal file li contiene già).
 * - a fine turno la storia si rilegge e sostituisce lo stato (`reconcile`): risolve duplicati e messaggi tagliati.
 * - le richieste ancora aperte (`conv_pending`) si applicano dopo la storia, anche per chi apre la scheda in ritardo.
 * - una conversazione appena avviata (file di sessione non ancora scritto) parte da uno stato vuoto, mai da un errore.
 * Si avvia una volta per finestra (App), non con il pannello: gli eventi arrivano anche a colonna chiusa.
 */
class ChatStore {
  states = $state.raw<Record<string, ChatState>>({})
  /** Errore di caricamento per sessione. */
  errors = $state.raw<Record<string, string>>({})

  private order: string[] = [] // dalla più recente
  private buffering = new Map<string, ClaudeEvent[]>()
  private queue = new Map<string, ClaudeEvent[]>()
  private scheduled = false
  private unlisten: UnlistenFn | null = null
  private unlistenRemoved: UnlistenFn | null = null
  private generation = 0

  get(sessionId: string | null): ChatState | undefined {
    return sessionId ? this.states[sessionId] : undefined
  }

  /** In ascolto degli eventi del progetto della finestra. */
  async start(projectId: string) {
    this.stop()
    const gen = ++this.generation
    const un = await listenProject<ConvEventPayload>('conv:event', projectId, (ev) => this.onEvent(ev.payload))
    if (gen !== this.generation) return un()
    this.unlisten = un
    const unRemoved = await listenProject<{ sessionId: string }>('conv:removed', projectId, (ev) => this.drop(ev.payload.sessionId))
    if (gen !== this.generation) return unRemoved()
    this.unlistenRemoved = unRemoved
  }

  stop() {
    this.generation++
    this.unlisten?.()
    this.unlisten = null
    this.unlistenRemoved?.()
    this.unlistenRemoved = null
  }

  /** Conversazione eliminata: via lo stato in cache, gli eventi in attesa e gli errori. */
  drop(sessionId: string) {
    this.order = this.order.filter((s) => s !== sessionId)
    this.queue.delete(sessionId)
    this.buffering.delete(sessionId)
    if (sessionId in this.states) {
      const { [sessionId]: _drop, ...rest } = this.states
      this.states = rest
    }
    this.setError(sessionId, null)
  }

  errorFor(sessionId: string | null): string | null {
    return sessionId ? (this.errors[sessionId] ?? null) : null
  }

  private setError(sessionId: string, msg: string | null) {
    const { [sessionId]: _old, ...rest } = this.errors
    this.errors = msg === null ? rest : { ...rest, [sessionId]: msg }
  }

  private async fetch(sessionId: string) {
    const [history, pending] = await Promise.all([convHistory(sessionId), convPending(sessionId).catch(() => [])])
    return { history, pending }
  }

  /** Conversazione avviata da noi e senza turni: il file di sessione può non esistere ancora. */
  private isFresh(sessionId: string): boolean {
    const c = conversations.all.find((x) => x.sessionId === sessionId)
    return !!c && c.owned && c.turnCount === 0
  }

  /** Porta in primo piano la sessione; se non è in cache ne legge la storia e le richieste aperte. */
  async open(sessionId: string): Promise<void> {
    this.order = [sessionId, ...this.order.filter((s) => s !== sessionId)]
    this.evict()
    if (this.states[sessionId] || this.buffering.has(sessionId)) return
    const gen = this.generation
    this.buffering.set(sessionId, [])
    this.setError(sessionId, null)
    let base: ChatState
    try {
      const { history, pending } = await this.fetch(sessionId)
      base = reduceAll(initialState(history), pending)
    } catch (e) {
      if (!this.isFresh(sessionId)) {
        this.buffering.delete(sessionId)
        this.setError(sessionId, errorText(e))
        return
      }
      base = initialState([])
    }
    const early = this.buffering.get(sessionId) ?? []
    this.buffering.delete(sessionId)
    if (gen !== this.generation || !this.order.includes(sessionId)) return
    this.states = { ...this.states, [sessionId]: reduceAll(base, early) }
  }

  /** Il pannello torna a mostrare la sessione (anche dopo essere stato chiuso): se è in cache rilegge le
   *  richieste aperte (nessuna si perde), altrimenti la apre. */
  async refresh(sessionId: string): Promise<void> {
    if (!this.states[sessionId] || this.buffering.has(sessionId)) return this.open(sessionId)
    this.order = [sessionId, ...this.order.filter((s) => s !== sessionId)]
    const pending = await convPending(sessionId).catch(() => null)
    if (!pending?.length) return
    this.flush()
    this.update(sessionId, (s) => reduceAll(s, pending))
  }

  /** Fine turno: rilegge la storia e la fonde con lo stato live (todo e richieste aperte restano). */
  private async resync(sessionId: string) {
    if (this.buffering.has(sessionId) || !this.states[sessionId]) return
    const gen = this.generation
    this.flush()
    this.buffering.set(sessionId, [])
    let fetched: Awaited<ReturnType<ChatStore['fetch']>> | null = null
    try {
      fetched = await this.fetch(sessionId)
    } catch (e) {
      // conversazione appena avviata: il file può non esserci ancora; lo stato live resta valido
      if (!this.isFresh(sessionId)) this.setError(sessionId, errorText(e))
    }
    const early = this.buffering.get(sessionId) ?? []
    this.buffering.delete(sessionId)
    const cur = this.states[sessionId]
    if (gen !== this.generation || !cur) return
    const base = fetched ? reduceAll(reconcile(cur, fetched.history), fetched.pending) : cur
    this.states = { ...this.states, [sessionId]: reduceAll(base, early) }
  }

  private evict() {
    for (const gone of this.order.splice(CACHE_SIZE)) {
      this.queue.delete(gone)
      if (gone in this.states) {
        const { [gone]: _drop, ...rest } = this.states
        this.states = rest
      }
    }
  }

  private onEvent({ sessionId, event }: ConvEventPayload) {
    if (event.kind === 'init') conversations.setInit(sessionId, event.slashCommands, event.model)
    // Remote Control: risposte alle sue richieste e stati del collegamento, da qualunque conversazione
    remote.onEvent(sessionId, event)
    // limiti dell'account: da qualunque conversazione, anche non aperta
    if (event.kind === 'rateLimit') return usage.set(event.windows)
    // risposta di `initialize`: l'elenco dei modelli dell'account, da qualunque conversazione
    if (event.kind === 'controlResponse' && event.ok) {
      const list = sanitizeModels((event.payload as { models?: unknown } | null)?.models)
      if (list.length) models.set(list)
    }
    const early = this.buffering.get(sessionId)
    if (early) return void early.push(event)
    if (!this.states[sessionId]) return
    const q = this.queue.get(sessionId)
    if (q) q.push(event)
    else this.queue.set(sessionId, [event])
    if (!this.scheduled) {
      this.scheduled = true
      frame(() => this.flush())
    }
    if (event.kind === 'turnEnd') void this.resync(sessionId)
  }

  /** Applica gli eventi in coda (uno stato nuovo per sessione, indipendentemente da quanti eventi sono arrivati). */
  flush() {
    this.scheduled = false
    const next = { ...this.states }
    for (const [sid, evs] of this.queue) if (next[sid]) next[sid] = reduceAll(next[sid], evs)
    this.queue.clear()
    this.states = next
  }

  private update(sessionId: string, f: (s: ChatState) => ChatState) {
    const s = this.states[sessionId]
    if (s) this.states = { ...this.states, [sessionId]: f(s) }
  }

  /** Risponde a una richiesta di Claude; a risposta accettata la segna come risposta. Rilancia l'errore. */
  async answer(sessionId: string, requestId: string, choice: string): Promise<void> {
    try {
      await convAnswer(sessionId, requestId, choice)
    } catch (e) {
      if (String(e).includes('non più aperta')) this.update(sessionId, (s) => answerAsk(s, requestId))
      throw e
    }
    this.update(sessionId, (s) => answerAsk(s, requestId))
  }

  /** Per il compositore: mostra subito il messaggio inviato; `queued` se Claude stava lavorando (resta in coda
   *  finché la CLI non lo prende, evento `userEcho`). */
  addUser(sessionId: string, text: string, images: string[] = [], queued = false, files: string[] = []) {
    this.flush()
    this.update(sessionId, (s) => appendUser(s, `local:${crypto.randomUUID()}`, text, images, queued, files))
  }

  /** Avviso di Code Art (soglie dei limiti) nella conversazione, se è caricata qui; se no lo mostra la storia, che
   *  contiene i messaggi mandati a Claude. Non aspetta l'eco della CLI: quell'eco resta senza corrispondenza. */
  addNotice(sessionId: string, text: string) {
    if (!this.states[sessionId]) return
    this.flush()
    const t = isAppNotice(text) ? text : `${APP_PREFIX} ${text}`
    this.update(sessionId, (s) => ({ ...s, items: [...s.items, { kind: 'user', id: `notice:${crypto.randomUUID()}`, text: t, images: [] }] }))
  }

  /** Riscrive il messaggio `id` (uuid dal file di sessione) e riparte da lì. Se la conversazione riparte da capo in
   *  una nuova (primo messaggio), apre quella al posto della vecchia, che il core ha archiviato. Rilancia l'errore. */
  async edit(sessionId: string, id: string, text: string, restoreFiles: boolean): Promise<void> {
    const newId = await convEdit(sessionId, id, text, restoreFiles)
    this.flush()
    if (newId) {
      // la conversazione nuova parte vuota con il messaggio in attesa (gli eventi del turno si applicano sopra;
      // a fine turno la storia del file la sostituisce)
      this.order = [newId, ...this.order.filter((s) => s !== newId)]
      this.evict()
      this.states = { ...this.states, [newId]: appendUser(initialState([]), `local:${crypto.randomUUID()}`, text, []) }
      await conversations.select(newId)
      conversations.close(sessionId)
      return
    }
    this.update(sessionId, (s) => rewindTo(s, id, `local:${crypto.randomUUID()}`, text))
  }
}

export const chat = new ChatStore()
