import { ERROR_LABEL, type ChatItem, type ClaudeEvent, type Todo } from '../types'

/** Un todo ricostruito dai `todoDelta`: l'id serve per fondere le variazioni. */
export type TodoItem = Todo & { id: string }
/** Un agente lanciato da Claude (righe `system/task_*`), ricostruito fondendo avvio, avanzamenti e fine. */
export type AgentTask = {
  id: string
  /** Id dello strumento `Agent` che lo ha lanciato (i suoi passi hanno questo `parentId`). */
  toolUseId: string | null
  description: string
  agentType: string | null
  /** Passo in corso secondo la CLI (es. "Running Print contents of uno.txt"). */
  activity: string | null
  lastTool: string | null
  tokens: number | null
  toolUses: number | null
  durationMs: number | null
  /** `running`, poi quello finale (`completed`, `failed`, `killed`…). */
  status: string
  background: boolean
  /** Avvio in ms Unix (dal `written_at` della CLI), per il tempo trascorso dal vivo. */
  startedAt: number | null
}
export type ChatState = { items: ChatItem[]; todos: TodoItem[]; tasks: AgentTask[]; contextUsedPct: number | null }

export const initialState = (history: ChatItem[]): ChatState => ({ items: history, todos: [], tasks: [], contextUsedPct: null })

const parseAt = (at: string | null): number | null => {
  const ms = at ? Date.parse(at) : NaN
  return Number.isFinite(ms) ? ms : null
}

/** Finiti tutti gli agenti, la lista si svuota: un agente finito resta visibile solo finché un altro lavora ancora. */
const settleTasks = (tasks: AgentTask[]): AgentTask[] => (tasks.some((t) => t.status === 'running') ? tasks : [])

const STATUSES: Todo['status'][] = ['pending', 'in_progress', 'completed']
const asStatus = (s: string): Todo['status'] => (STATUSES.includes(s as Todo['status']) ? (s as Todo['status']) : 'pending')

/** Percorso del file toccato da uno strumento, se l'input ne ha uno. */
export function filePathOf(input: unknown): string | null {
  if (!input || typeof input !== 'object') return null
  const o = input as Record<string, unknown>
  for (const k of ['file_path', 'notebook_path']) if (typeof o[k] === 'string' && o[k]) return o[k] as string
  return null
}

function indexOfItem(items: ChatItem[], pred: (i: ChatItem) => boolean): number {
  for (let i = items.length - 1; i >= 0; i--) if (pred(items[i])) return i
  return -1
}

/** Applica un evento a una bozza (`items`/`todos` già copiati dal chiamante). Gli elementi non si mutano mai: si sostituiscono. */
function apply(d: ChatState, ev: ClaudeEvent): void {
  switch (ev.kind) {
    case 'textDelta':
    case 'thinking': {
      const kind = ev.kind === 'textDelta' ? 'assistant' : 'thinking'
      const i = indexOfItem(d.items, (x) => x.kind === kind && x.id === ev.id)
      if (i >= 0) {
        const cur = d.items[i] as Extract<ChatItem, { kind: 'assistant' | 'thinking' }>
        d.items[i] = { ...cur, text: cur.text + ev.text }
      }
      else d.items.push({ kind, id: ev.id, text: ev.text })
      return
    }
    case 'toolStart': {
      if (indexOfItem(d.items, (x) => x.kind === 'tool' && x.id === ev.id) >= 0) return
      d.items.push({ kind: 'tool', id: ev.id, name: ev.name, input: ev.input, result: null, ok: null, parentId: ev.parentId, filePath: filePathOf(ev.input) })
      return
    }
    case 'toolEnd': {
      const i = indexOfItem(d.items, (x) => x.kind === 'tool' && x.id === ev.id)
      if (i >= 0) d.items[i] = { ...(d.items[i] as Extract<ChatItem, { kind: 'tool' }>), ok: ev.ok, result: ev.result }
      return
    }
    case 'ask': {
      if (indexOfItem(d.items, (x) => x.kind === 'ask' && x.requestId === ev.requestId) >= 0) return
      d.items.push({ kind: 'ask', id: `ask:${ev.requestId}`, requestId: ev.requestId, askType: ev.askType, prompt: ev.prompt, options: ev.options, questions: ev.questions ?? [], answered: false })
      return
    }
    case 'askCancelled':
      markAnswered(d, ev.requestId)
      return
    case 'todoDelta': {
      if (ev.status === 'deleted') {
        d.todos = d.todos.filter((t) => t.id !== ev.id)
        return
      }
      const i = d.todos.findIndex((t) => t.id === ev.id)
      if (i < 0) d.todos.push({ id: ev.id, text: ev.text ?? '', status: asStatus(ev.status ?? 'pending') })
      else d.todos[i] = { ...d.todos[i], text: ev.text ?? d.todos[i].text, status: ev.status ? asStatus(ev.status) : d.todos[i].status }
      return
    }
    case 'userEcho': {
      // la CLI ha preso un messaggio inviato da qui; se era in coda entra nella chat ora, nel punto in cui Claude lo
      // legge. Si cerca quello con lo stesso testo: l'eco può arrivare prima che il messaggio sia aggiunto alla chat
      // (CLI già avviata), e il messaggio resta in attesa di un'eco già passata; abbinare alla cieca il più vecchio
      // farebbe restare in coda quello giusto. Senza testo uguale (es. solo allegati) vale il più vecchio in attesa.
      const waiting = (x: ChatItem): x is Extract<ChatItem, { kind: 'user' }> => x.kind === 'user' && !!x.awaiting
      const same = d.items.findIndex((x) => waiting(x) && x.text.trim() === ev.text.trim())
      const i = same >= 0 ? same : d.items.findIndex(waiting)
      if (i < 0) return
      const { awaiting: _a, queued, ...msg } = d.items[i] as Extract<ChatItem, { kind: 'user' }>
      if (queued) {
        d.items.splice(i, 1)
        d.items.push(msg)
      } else d.items[i] = msg
      return
    }
    case 'task': {
      const i = d.tasks.findIndex((t) => t.id === ev.id)
      const cur: AgentTask = i >= 0 ? d.tasks[i] : {
        id: ev.id, toolUseId: null, description: '', agentType: null, activity: null, lastTool: null, tokens: null,
        toolUses: null, durationMs: null, status: 'running', background: false, startedAt: parseAt(ev.at),
      }
      const next: AgentTask = {
        ...cur,
        toolUseId: ev.toolUseId ?? cur.toolUseId,
        description: ev.description ?? cur.description,
        agentType: ev.agentType ?? cur.agentType,
        activity: ev.activity ?? cur.activity,
        lastTool: ev.lastTool ?? cur.lastTool,
        tokens: ev.tokens ?? cur.tokens,
        toolUses: ev.toolUses ?? cur.toolUses,
        durationMs: ev.durationMs ?? cur.durationMs,
        status: ev.status ?? cur.status,
        background: ev.background ?? cur.background,
      }
      // un avanzamento arrivato dopo la fine non riapre l'agente; uno sconosciuto che arriva già finito non si mostra
      if (i >= 0) d.tasks[i] = next
      else if (next.status === 'running') d.tasks.push(next)
      d.tasks = settleTasks(d.tasks)
      return
    }
    case 'turnEnd':
      d.contextUsedPct = ev.contextUsedPct
      // a fine turno gli agenti in primo piano sono finiti (anche se interrotti): restano solo quelli in background
      d.tasks = settleTasks(d.tasks.filter((t) => t.background))
      return
    case 'unknown':
      // lo stesso errore già mostrato come messaggio sintetico della CLI: una volta sola
      if (ev.label === ERROR_LABEL && isShownError(d.items, ev.json)) return
      d.items.push({ kind: 'raw', id: `raw:${d.items.length}:${ev.label}`, label: ev.label, json: ev.json })
      return
    case 'init':
    case 'controlResponse':
    case 'rateLimit':
    case 'permissionMode':
      return
  }
}

const isShownError = (items: ChatItem[], text: string) =>
  items.some((i) => (i.kind === 'assistant' && i.text.trim() === text.trim()) || (i.kind === 'raw' && i.label === ERROR_LABEL && i.json === text))

function markAnswered(d: ChatState, requestId: string) {
  const i = indexOfItem(d.items, (x) => x.kind === 'ask' && x.requestId === requestId)
  if (i >= 0) d.items[i] = { ...(d.items[i] as Extract<ChatItem, { kind: 'ask' }>), answered: true }
}

const draft = (s: ChatState): ChatState => ({ items: [...s.items], todos: [...s.todos], tasks: [...s.tasks], contextUsedPct: s.contextUsedPct })

/** Funzione pura: lo stato in ingresso non viene modificato. Un evento che riferisce un id inesistente non fa nulla. */
export function reduce(state: ChatState, ev: ClaudeEvent): ChatState {
  const d = draft(state)
  apply(d, ev)
  return d
}

/** Applica più eventi con una sola copia (usato per unire gli eventi arrivati nello stesso frame). */
export function reduceAll(state: ChatState, evs: ClaudeEvent[]): ChatState {
  const d = draft(state)
  for (const ev of evs) apply(d, ev)
  return d
}

/** Segna come risposta una richiesta (dopo `convAnswer` riuscito). */
export function answerAsk(state: ChatState, requestId: string): ChatState {
  const d = draft(state)
  markAnswered(d, requestId)
  return d
}

/** Aggiunge un messaggio inviato da qui, in attesa dell'eco della CLI; `queued` se Claude stava lavorando. */
/** `files`: nomi degli allegati che non sono immagini (PDF e altri file), solo da mostrare. */
export function appendUser(state: ChatState, id: string, text: string, images: string[], queued = false, files: string[] = []): ChatState {
  const d = draft(state)
  const item: Extract<ChatItem, { kind: 'user' }> = { kind: 'user', id, text, images, awaiting: true }
  if (files.length) item.files = files
  if (queued) item.queued = true
  d.items.push(item)
  return d
}

/** Messaggio riscritto: la chat riparte dal punto prima del messaggio `id` (ciò che seguiva sparisce) con il testo
 *  nuovo, in attesa dell'eco della CLI. Gli agenti del turno vecchio non contano più. Id inesistente: niente cambia. */
export function rewindTo(state: ChatState, id: string, newId: string, text: string): ChatState {
  const i = state.items.findIndex((x) => x.kind === 'user' && x.id === id)
  if (i < 0) return state
  const items: ChatItem[] = [...state.items.slice(0, i), { kind: 'user', id: newId, text, images: [], awaiting: true }]
  return { ...state, items, tasks: [] }
}

/** Messaggi inviati mentre Claude lavorava e non ancora presi dalla CLI. */
export const queuedMessages = (items: ChatItem[]) => items.filter((i): i is Extract<ChatItem, { kind: 'user' }> => i.kind === 'user' && !!i.queued)

export type Row = { item: ChatItem; children: ChatItem[] }

/** Lista piatta -> righe di primo livello; gli strumenti con `parentId` si annidano sotto il padre (se esiste).
 *  Il ragionamento non è una riga: lo mostra, mentre Claude lavora, la riga di attività (`ActivityLine`). */
export function buildRows(items: ChatItem[]): Row[] {
  const rows: Row[] = []
  const byId = new Map<string, Row>()
  for (const it of items) if (it.kind === 'tool') byId.set(it.id, { item: it, children: [] })
  for (const it of items) {
    if (it.kind === 'thinking' || (it.kind === 'user' && it.queued)) continue
    if (it.kind === 'tool' && it.parentId) {
      const parent = byId.get(it.parentId)
      if (parent && parent !== byId.get(it.id)) {
        parent.children.push(it)
        continue
      }
    }
    rows.push(it.kind === 'tool' ? byId.get(it.id)! : { item: it, children: [] })
  }
  return rows
}

/**
 * Fine turno: sostituisce lo stato con la storia riletta dal file (risolve duplicati e messaggi tagliati tra
 * storia e eventi live), mantenendo ciò che la storia non porta: todo, agenti, contesto, messaggi in coda e richieste
 * ancora senza risposta.
 */
export function reconcile(live: ChatState, history: ChatItem[]): ChatState {
  const known = new Set(history.filter((i) => i.kind === 'ask').map((i) => (i as Extract<ChatItem, { kind: 'ask' }>).requestId))
  const asks = live.items.filter((i) => i.kind === 'ask' && !i.answered && !known.has(i.requestId))
  // gli avvisi d'errore non sono nel file: restano, a meno che il file non ne porti già il testo
  const errors = live.items.filter((i) => i.kind === 'raw' && i.label === ERROR_LABEL && !isShownError(history, i.json))
  // i messaggi ancora in coda non sono nel file: la CLI li leggerà al prossimo turno
  const queued = queuedMessages(live.items)
  return { items: [...history, ...errors, ...asks, ...queued], todos: live.todos, tasks: live.tasks, contextUsedPct: live.contextUsedPct }
}
