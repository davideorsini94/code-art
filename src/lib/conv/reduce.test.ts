import { describe, expect, it } from 'vitest'
import { answerAsk, appendUser, buildRows, initialState, queuedMessages, reconcile, reduce, reduceAll, rewindTo } from './reduce'
import type { ChatItem, ClaudeEvent } from '../types'

const run = (evs: ClaudeEvent[], history: ChatItem[] = []) => reduceAll(initialState(history), evs)
const tool = (id: string, name = 'Read', parentId: string | null = null, input: unknown = { file_path: '/Users/dev/p/a.txt' }): ClaudeEvent => ({
  kind: 'toolStart', id, name, input, parentId,
})

describe('reduce', () => {
  it('text_deltas_merge_by_id', () => {
    const s = run([
      { kind: 'textDelta', id: 'm:0', text: 'ciao ' },
      { kind: 'textDelta', id: 'm:0', text: 'mondo' },
      { kind: 'textDelta', id: 'm:1', text: 'altro' },
    ])
    expect(s.items).toEqual([
      { kind: 'assistant', id: 'm:0', text: 'ciao mondo' },
      { kind: 'assistant', id: 'm:1', text: 'altro' },
    ])
  })

  it('thinking_accumulates_by_id_even_when_empty', () => {
    const s = run([{ kind: 'thinking', id: 't', text: '' }, { kind: 'thinking', id: 't', text: 'hmm' }])
    expect(s.items).toEqual([{ kind: 'thinking', id: 't', text: 'hmm' }])
  })

  it('tool_end_completes_matching_tool', () => {
    const s = run([tool('a'), tool('b'), { kind: 'toolEnd', id: 'a', ok: true, result: 'fatto' }])
    const [a, b] = s.items
    expect(a).toMatchObject({ kind: 'tool', id: 'a', ok: true, result: 'fatto', filePath: '/Users/dev/p/a.txt' })
    expect(b).toMatchObject({ kind: 'tool', id: 'b', ok: null, result: null })
  })

  it('tool_end_for_missing_id_is_ignored', () => {
    const before = run([tool('a')])
    const after = reduce(before, { kind: 'toolEnd', id: 'zzz', ok: false, result: 'x' })
    expect(after.items).toEqual(before.items)
  })

  it('tool_start_duplicate_id_is_ignored (storia + evento)', () => {
    const s = run([tool('a')], [
      { kind: 'tool', id: 'a', name: 'Read', input: {}, result: 'r', ok: true, parentId: null, filePath: null },
    ])
    expect(s.items).toHaveLength(1)
    expect(s.items[0]).toMatchObject({ result: 'r', ok: true })
  })

  it('ask_then_answer_marks_answered', () => {
    const s = run([{ kind: 'ask', requestId: 'r1', askType: 'permission', prompt: 'Bash: ls', options: [], questions: [], toolName: 'Bash', input: {} }])
    expect(s.items[0]).toMatchObject({ kind: 'ask', requestId: 'r1', answered: false })
    const s2 = answerAsk(s, 'r1')
    expect(s2.items[0]).toMatchObject({ answered: true })
    expect(s.items[0]).toMatchObject({ answered: false }) // immutabile
  })

  it('ask_cancelled_marks_answered_and_unknown_request_is_ignored', () => {
    let s = run([{ kind: 'ask', requestId: 'r1', askType: 'plan', prompt: '# Piano', options: [], questions: [], toolName: 'ExitPlanMode', input: {} }])
    s = reduce(s, { kind: 'askCancelled', requestId: 'nope' })
    expect(s.items[0]).toMatchObject({ answered: false })
    s = reduce(s, { kind: 'askCancelled', requestId: 'r1' })
    expect(s.items[0]).toMatchObject({ answered: true })
  })

  it('todo_deltas_merge_by_id', () => {
    let s = run([
      { kind: 'todoDelta', id: '1', text: 'Scrivi intro', status: 'pending' },
      { kind: 'todoDelta', id: '2', text: 'Test', status: 'pending' },
      { kind: 'todoDelta', id: '1', text: null, status: 'in_progress' },
    ])
    expect(s.todos).toEqual([
      { id: '1', text: 'Scrivi intro', status: 'in_progress' },
      { id: '2', text: 'Test', status: 'pending' },
    ])
    s = reduce(s, { kind: 'todoDelta', id: '2', text: null, status: 'completed' })
    expect(s.todos[1].status).toBe('completed')
    // stato sconosciuto -> pending; "deleted" rimuove
    s = reduce(s, { kind: 'todoDelta', id: '3', text: 'x', status: 'boh' })
    expect(s.todos[2].status).toBe('pending')
    s = reduce(s, { kind: 'todoDelta', id: '3', text: null, status: 'deleted' })
    expect(s.todos.map((t) => t.id)).toEqual(['1', '2'])
  })

  it('unknown_becomes_raw_item', () => {
    const s = run([{ kind: 'unknown', label: 'system/foo', json: '{"a":1}' }, { kind: 'unknown', label: 'system/foo', json: '{"a":2}' }])
    expect(s.items).toHaveLength(2)
    expect(s.items[0]).toMatchObject({ kind: 'raw', label: 'system/foo', json: '{"a":1}' })
    expect(new Set(s.items.map((i) => i.id)).size).toBe(2)
  })

  it('turn_end_sets_context_and_init_and_control_response_are_ignored', () => {
    const s = run([
      { kind: 'init', sessionId: 's', model: 'm', slashCommands: [], tools: [], permissionMode: 'default' },
      { kind: 'controlResponse', requestId: 'x', ok: true, payload: {} },
      { kind: 'turnEnd', contextUsedPct: 41.5, isError: false },
    ])
    expect(s.items).toEqual([])
    expect(s.contextUsedPct).toBe(41.5)
  })

  it('replaying a simple turn yields one user and one assistant', () => {
    const s = reduceAll(
      appendUser(initialState([]), 'u1', 'Di ciao', []),
      [
        { kind: 'init', sessionId: 's', model: 'm', slashCommands: [], tools: [], permissionMode: 'default' },
        { kind: 'textDelta', id: 'msg:0', text: 'cia' },
        { kind: 'textDelta', id: 'msg:0', text: 'o' },
        { kind: 'turnEnd', contextUsedPct: 3, isError: false },
      ],
    )
    expect(s.items.map((i) => i.kind)).toEqual(['user', 'assistant'])
    expect(s.items[1]).toMatchObject({ text: 'ciao' })
  })

  it('reduce does not mutate its input', () => {
    const s0 = initialState([])
    const snap = JSON.stringify(s0)
    reduce(s0, { kind: 'textDelta', id: 'a', text: 'x' })
    expect(JSON.stringify(s0)).toBe(snap)
  })
})

describe('buildRows', () => {
  it('nests children under their parent and keeps orphans at top level', () => {
    const s = run([
      tool('p', 'Agent', null, { description: 'd' }),
      tool('c1', 'Read', 'p'),
      { kind: 'textDelta', id: 'x', text: 'ok' },
      tool('o', 'Read', 'missing'),
    ])
    const rows = buildRows(s.items)
    expect(rows.map((r) => r.item.id)).toEqual(['p', 'x', 'o'])
    expect(rows[0].children.map((c) => c.id)).toEqual(['c1'])
  })

  it('reasoning is not a row (the activity line shows it while Claude works)', () => {
    const s = run([{ kind: 'thinking', id: 't', text: 'penso' }, { kind: 'textDelta', id: 'x', text: 'ok' }])
    expect(buildRows(s.items).map((r) => r.item.id)).toEqual(['x'])
  })
})

describe('reconcile', () => {
  const hist: ChatItem[] = [
    { kind: 'user', id: 'u', text: 'ciao', images: [] },
    { kind: 'assistant', id: 'uuid-1', text: 'ciao a te' },
  ]
  const live = () =>
    reduceAll(initialState([]), [
      { kind: 'textDelta', id: 'msg:0', text: 'ciao a' }, // taglio: la storia ha il testo completo
      { kind: 'todoDelta', id: '1', text: 'Fai', status: 'pending' },
      { kind: 'ask', requestId: 'r1', askType: 'permission', prompt: 'x', options: [], questions: [], toolName: 'Bash', input: {} },
      { kind: 'turnEnd', contextUsedPct: 12, isError: false },
    ])

  it('gli avvisi di Code Art (non nel file) restano dove erano comparsi', () => {
    const notice = { kind: 'user' as const, id: 'notice:1', text: '[Code Art] Remote Control attivo', images: [] }
    const before = { ...initialState([hist[0]]) }
    const withNotice = { ...before, items: [...before.items, notice, { kind: 'assistant' as const, id: 'msg:0', text: 'ciao a' }] }
    const r = reconcile(withNotice, hist)
    expect(r.items.map((i) => i.id)).toEqual(['u', 'notice:1', 'uuid-1'])
    // senza nulla prima che sia nel file: in cima
    const first = reconcile({ ...initialState([]), items: [notice] }, hist)
    expect(first.items.map((i) => i.id)).toEqual(['notice:1', 'u', 'uuid-1'])
  })

  it('replaces items with history, no duplicated or cut text', () => {
    const r = reconcile(live(), hist)
    expect(r.items.filter((i) => i.kind === 'assistant')).toEqual([{ kind: 'assistant', id: 'uuid-1', text: 'ciao a te' }])
  })
  it('keeps todos, context and unanswered asks', () => {
    const r = reconcile(live(), hist)
    expect(r.todos).toHaveLength(1)
    expect(r.contextUsedPct).toBe(12)
    expect(r.items.filter((i) => i.kind === 'ask')).toHaveLength(1)
  })
  it('drops answered asks and does not duplicate asks already in history', () => {
    const answered = answerAsk(live(), 'r1')
    expect(reconcile(answered, hist).items.some((i) => i.kind === 'ask')).toBe(false)
    const withAsk: ChatItem[] = [...hist, { kind: 'ask', id: 'h', requestId: 'r1', askType: 'permission', prompt: 'x', options: [], questions: [], answered: false }]
    expect(reconcile(live(), withAsk).items.filter((i) => i.kind === 'ask')).toHaveLength(1)
  })
  it('pending asks applied afterwards are deduplicated by requestId', () => {
    const ask: ClaudeEvent = { kind: 'ask', requestId: 'r1', askType: 'permission', prompt: 'x', options: [], questions: [], toolName: 'Bash', input: {} }
    const r = reduceAll(reconcile(live(), hist), [ask])
    expect(r.items.filter((i) => i.kind === 'ask')).toHaveLength(1)
  })
})

describe('error notices', () => {
  const err = (json: string): ClaudeEvent => ({ kind: 'unknown', label: 'Errore di Claude', json })
  it('shown once even if the CLI already printed the same text as a synthetic message', () => {
    const s = run([{ kind: 'textDelta', id: 'synthetic:m', text: 'API Error: 529' }, err('API Error: 529'), err('Altro errore'), err('Altro errore')])
    expect(s.items.map((i) => i.kind)).toEqual(['assistant', 'raw'])
  })
  it('survive the end-of-turn reconcile (they are not in the session file)', () => {
    const s = run([err('Not logged in')])
    expect(reconcile(s, [{ kind: 'user', id: 'u', text: 'ciao', images: [] }]).items.map((i) => i.kind)).toEqual(['user', 'raw'])
    expect(reconcile(s, [{ kind: 'assistant', id: 'a', text: 'Not logged in' }]).items.map((i) => i.kind)).toEqual(['assistant'])
  })
  it('asks keep every question', () => {
    const q = [{ question: 'A?', header: 'A', options: [], multiSelect: false }, { question: 'B?', header: 'B', options: [], multiSelect: true }]
    const s = run([{ kind: 'ask', requestId: 'r', askType: 'question', prompt: 'A?', options: [], questions: q, toolName: 'AskUserQuestion', input: {} }])
    expect((s.items[0] as Extract<ChatItem, { kind: 'ask' }>).questions).toEqual(q)
  })
})

describe('agents (task events)', () => {
  const task = (over: Partial<Extract<ClaudeEvent, { kind: 'task' }>>): ClaudeEvent => ({
    kind: 'task', id: 'a1', toolUseId: null, description: null, agentType: null, activity: null, lastTool: null, tokens: null,
    toolUses: null, durationMs: null, status: null, background: null, at: null, ...over,
  })
  const started = (id: string, over: Partial<Extract<ClaudeEvent, { kind: 'task' }>> = {}) =>
    task({ id, toolUseId: `tu-${id}`, description: `Leggere ${id}`, agentType: 'general-purpose', status: 'running', background: false, at: '2026-12-01T10:09:18.592Z', ...over })

  it('merges start, progress and end; progress keeps the description and status', () => {
    let s = reduceAll(initialState([]), [started('a1'), task({ id: 'a1', activity: 'Running Print contents of uno.txt', lastTool: 'Bash', tokens: 39796, toolUses: 2, durationMs: 4537 })])
    expect(s.tasks).toEqual([{
      id: 'a1', toolUseId: 'tu-a1', description: 'Leggere a1', agentType: 'general-purpose', activity: 'Running Print contents of uno.txt',
      lastTool: 'Bash', tokens: 39796, toolUses: 2, durationMs: 4537, status: 'running', background: false, startedAt: Date.parse('2026-12-01T10:09:18.592Z'),
    }])
    s = reduce(s, task({ id: 'a1', status: 'completed' }))
    expect(s.tasks).toEqual([]) // l'ultimo che finisce svuota la lista
  })

  it('a finished agent stays listed while another still runs, then all go', () => {
    let s = reduceAll(initialState([]), [started('a1'), started('a2'), task({ id: 'a1', status: 'completed' })])
    expect(s.tasks.map((t) => [t.id, t.status])).toEqual([['a1', 'completed'], ['a2', 'running']])
    s = reduce(s, task({ id: 'a1', activity: 'tardivo' })) // un avanzamento dopo la fine non lo riapre
    expect(s.tasks[0].status).toBe('completed')
    s = reduce(s, task({ id: 'a2', status: 'failed' }))
    expect(s.tasks).toEqual([])
  })

  it('an unknown agent arriving already finished is not shown', () => {
    expect(reduce(initialState([]), task({ id: 'x', status: 'completed', description: 'vecchio' })).tasks).toEqual([])
  })

  it('turn end drops foreground agents (finished or interrupted) and keeps background ones', () => {
    let s = reduceAll(initialState([]), [started('a1'), started('bg', { background: true })])
    s = reduce(s, { kind: 'turnEnd', contextUsedPct: 1, isError: false })
    expect(s.tasks.map((t) => t.id)).toEqual(['bg'])
    s = reduce(initialState([]), started('a1'))
    expect(reduce(s, { kind: 'turnEnd', contextUsedPct: 1, isError: true }).tasks).toEqual([])
  })

  it('reconcile keeps the live agents', () => {
    const live = reduce(initialState([]), started('bg', { background: true }))
    expect(reconcile(live, []).tasks.map((t) => t.id)).toEqual(['bg'])
  })
})

describe('rewindTo (messaggio riscritto)', () => {
  it('drops the message and everything after it, then waits for the echo of the new text', () => {
    const history: ChatItem[] = [
      { kind: 'user', id: 'u1', text: 'uno', images: [] },
      { kind: 'assistant', id: 'a1', text: 'risposta uno' },
      { kind: 'user', id: 'u2', text: 'due', images: [] },
      { kind: 'assistant', id: 'a2', text: 'risposta due' },
    ]
    const s = { ...initialState(history), tasks: [{ id: 'x' } as never] }
    const r = rewindTo(s, 'u2', 'local:9', 'due, riscritto')
    expect(r.items.map((i) => i.id)).toEqual(['u1', 'a1', 'local:9'])
    expect(r.items[2]).toEqual({ kind: 'user', id: 'local:9', text: 'due, riscritto', images: [], awaiting: true })
    expect(r.tasks).toEqual([])
    expect(s.items).toHaveLength(4) // puro
    expect(rewindTo(s, 'a1', 'local:9', 'x')).toBe(s) // solo messaggi dell'utente
  })
})

describe('queued messages', () => {
  const ids = (s: ReturnType<typeof initialState>) => s.items.map((i) => i.id)

  it('attached file names are kept on the user item only when there are some', () => {
    const s = appendUser(appendUser(initialState([]), 'local:1', 'leggi', [], false, ['doc.pdf', 'nota.txt']), 'local:2', 'ciao', [])
    expect(s.items[0]).toEqual({ kind: 'user', id: 'local:1', text: 'leggi', images: [], files: ['doc.pdf', 'nota.txt'], awaiting: true })
    expect(s.items[1]).not.toHaveProperty('files')
  })

  it('a message sent while working stays out of the chat until the CLI takes it, then lands where Claude reads it', () => {
    let s = appendUser(initialState([]), 'local:1', 'primo', [])
    s = reduce(s, { kind: 'userEcho', text: 'primo' })
    expect(s.items[0]).toEqual({ kind: 'user', id: 'local:1', text: 'primo', images: [] })
    s = reduce(s, { kind: 'toolStart', id: 't1', name: 'Bash', input: { command: 'ls' }, parentId: null })
    s = appendUser(s, 'local:2', 'secondo', [], true)
    expect(buildRows(s.items).map((r) => r.item.id)).toEqual(['local:1', 't1'])
    expect(queuedMessages(s.items).map((m) => m.text)).toEqual(['secondo'])
    s = reduce(s, { kind: 'toolEnd', id: 't1', ok: true, result: '' })
    s = reduce(s, { kind: 'textDelta', id: 'm:0', text: 'ok' })
    s = reduce(s, { kind: 'userEcho', text: 'secondo' })
    expect(ids(s)).toEqual(['local:1', 't1', 'm:0', 'local:2'])
    expect(queuedMessages(s.items)).toEqual([])
  })

  it('echoes take the messages in order; an echo with nothing waiting does nothing', () => {
    let s = appendUser(appendUser(initialState([]), 'local:1', 'a', [], true), 'local:2', 'b', [], true)
    s = reduce(s, { kind: 'userEcho', text: 'a' })
    expect(queuedMessages(s.items).map((m) => m.id)).toEqual(['local:2'])
    s = reduce(reduce(s, { kind: 'userEcho', text: 'b' }), { kind: 'userEcho', text: 'x' })
    expect(ids(s)).toEqual(['local:1', 'local:2'])
  })

  it('an echo goes to the message with the same text, even if an older one is still waiting for an echo already gone', () => {
    // l'eco di «primo» è arrivata prima che il messaggio fosse aggiunto: «primo» resta in attesa
    let s = reduce(initialState([]), { kind: 'userEcho', text: 'primo' })
    s = appendUser(s, 'local:1', 'primo', [])
    s = appendUser(s, 'local:2', 'secondo', [], true)
    // «Invia ora»: la CLI riparte con il messaggio in coda e ne manda l'eco
    s = reduce(s, { kind: 'userEcho', text: ' secondo ' })
    expect(queuedMessages(s.items)).toEqual([])
    expect(ids(s)).toEqual(['local:1', 'local:2'])
    // senza testo uguale (es. solo allegati) vale il più vecchio in attesa
    s = reduce(s, { kind: 'userEcho', text: '' })
    expect(s.items[0]).not.toHaveProperty('awaiting')
  })

  it('an echo that arrives before its message is added is kept and matched when the message arrives', () => {
    // la CLI conferma il messaggio in coda prima che `convSend` torni e il compositore lo aggiunga alla chat
    let s = reduce(initialState([]), { kind: 'userEcho', text: 'in coda' })
    s = appendUser(s, 'local:1', 'in coda', [], true)
    expect(queuedMessages(s.items)).toEqual([])
    expect(s.items[0]).not.toHaveProperty('awaiting')
    // l'eco vale una volta sola: un altro messaggio uguale aspetta la sua
    s = appendUser(s, 'local:2', 'in coda', [], true)
    expect(queuedMessages(s.items).map((i) => i.id)).toEqual(['local:2'])
  })

  it('a queued slash command leaves the queue when the turn ends: the CLI runs it then, and never echoes it', () => {
    let s = appendUser(initialState([]), 'local:1', '/context', [], true)
    s = appendUser(s, 'local:2', 'ciao', [], true)
    // il testo entra fra un passo e l'altro, il comando aspetta la fine del turno
    s = reduce(s, { kind: 'userEcho', text: 'ciao' })
    expect(queuedMessages(s.items).map((i) => i.id)).toEqual(['local:1'])
    s = reduce(s, { kind: 'turnEnd', contextUsedPct: null, isError: false })
    expect(queuedMessages(s.items)).toEqual([])
    const cmd = s.items.find((i) => i.id === 'local:1')!
    expect(cmd).not.toHaveProperty('awaiting')
    expect(s.items.at(-1)?.id).toBe('local:1')
  })

  it('an echo without a matching text never goes to a slash command (they are never echoed)', () => {
    let s = appendUser(initialState([]), 'local:1', '/context', [], true)
    s = appendUser(s, 'local:2', 'guarda', ['/Users/dev/img.png'], true)
    // la CLI rimanda il testo in un'altra forma (es. con il segnaposto dell'immagine): niente testo uguale
    s = reduce(s, { kind: 'userEcho', text: 'guarda [Image #1]' })
    expect(queuedMessages(s.items).map((i) => i.id)).toEqual(['local:1'])
  })

  it('reconcile keeps the messages still in the queue after the history', () => {
    const live = appendUser(initialState([]), 'local:9', 'dopo', [], true)
    const r = reconcile(live, [{ kind: 'user', id: 'u1', text: 'prima', images: [] }])
    expect(ids(r)).toEqual(['u1', 'local:9'])
  })
})
