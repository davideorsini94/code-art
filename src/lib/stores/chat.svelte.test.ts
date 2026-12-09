import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatItem, ClaudeEvent, Conversation } from '../types'

const handlers = new Map<string, (ev: { payload: unknown }) => void>()
vi.mock('../events', () => ({
  listenProject: vi.fn(async (name: string, projectId: string, cb: (ev: { payload: unknown }) => void) => {
    handlers.set(`${name}:${projectId}`, cb)
    return () => handlers.delete(`${name}:${projectId}`)
  }),
}))
const convHistory = vi.fn<(id: string) => Promise<ChatItem[]>>()
const convPending = vi.fn<(id: string) => Promise<ClaudeEvent[]>>()
const convEdit = vi.fn<(...a: unknown[]) => Promise<string | null>>()
vi.mock('../ipc', () => ({
  convHistory: (id: string) => convHistory(id),
  convPending: (id: string) => convPending(id),
  convAnswer: vi.fn(async () => {}),
  convList: vi.fn(async () => []),
  convMarkViewed: vi.fn(async () => {}),
  convStart: vi.fn(),
  convRename: vi.fn(),
  convUnlockTitle: vi.fn(),
  convArchive: vi.fn(),
  convDelete: vi.fn(),
  convEdit: (...a: unknown[]) => convEdit(...a),
}))

import { chat } from './chat.svelte'
import { conversations } from './conversations.svelte'
import { usage } from './usage.svelte'
import { models } from './models.svelte'

const conv = (over: Partial<Conversation> = {}): Conversation => ({
  sessionId: 'new', projectId: 'p1', cwd: '/Users/dev/app', title: '', prevTitle: null, titleChangedAt: null, titleLocked: false,
  summary: '', status: 'idle', owned: true, archived: false, lastActivity: 0, turnCount: 0, model: null, permissionMode: 'default',
  contextUsedPct: null, maybeOpenElsewhere: false, ...over,
})
const emit = (sessionId: string, event: ClaudeEvent) => handlers.get('conv:event:p1')!({ payload: { sessionId, event } })
const ask = (requestId: string): ClaudeEvent => ({ kind: 'ask', requestId, askType: 'permission', prompt: 'Bash: ls', options: [], questions: [], toolName: 'Bash', input: {} })
const settle = () => new Promise((r) => setTimeout(r, 0))

beforeEach(async () => {
  handlers.clear()
  convHistory.mockReset()
  convPending.mockReset().mockResolvedValue([])
  for (const id of Object.keys(chat.states)) chat.drop(id)
  conversations.all = []
  await chat.start('p1')
})
afterEach(() => chat.stop())

describe('chat store: usage limits', () => {
  it('a rateLimit event from any conversation (even one not open) updates the account limits', () => {
    const windows = [{ name: 'five_hour', utilization: 0.4, resetsAt: 1796064600, status: 'allowed' }]
    emit('chiusa', { kind: 'rateLimit', windows })
    expect(usage.windows).toEqual(windows)
    expect(chat.states['chiusa']).toBeUndefined()
  })
})

describe('chat store: new conversation', () => {
  it('starts from an empty state when the session file does not exist yet, and streams the first turn', async () => {
    conversations.all = [conv()]
    convHistory.mockRejectedValueOnce('file della sessione non trovato')
    await chat.open('new')
    expect(chat.states.new).toBeDefined()
    expect(chat.errorFor('new')).toBeNull()

    chat.addUser('new', 'ciao')
    expect(chat.states.new.items.map((i) => i.kind)).toEqual(['user'])

    emit('new', { kind: 'textDelta', id: 'm:0', text: 'Ciao' })
    emit('new', { kind: 'textDelta', id: 'm:0', text: '!' })
    chat.flush()
    expect(chat.states.new.items[1]).toEqual({ kind: 'assistant', id: 'm:0', text: 'Ciao!' })

    // fine turno: la storia ora c'è e sostituisce lo stato live
    convHistory.mockResolvedValueOnce([
      { kind: 'user', id: 'u1', text: 'ciao', images: [] },
      { kind: 'assistant', id: 'a1', text: 'Ciao!' },
    ])
    emit('new', { kind: 'turnEnd', contextUsedPct: 3, isError: false })
    await settle()
    await settle()
    expect(chat.states.new.items.map((i) => i.id)).toEqual(['u1', 'a1'])
    expect(chat.states.new.contextUsedPct).toBe(3)
  })

  it('an empty history (core: owned conversation without file) is a normal empty state', async () => {
    convHistory.mockResolvedValueOnce([])
    await chat.open('new')
    expect(chat.states.new.items).toEqual([])
  })

  it('keeps the error for an imported conversation whose file is missing', async () => {
    conversations.all = [conv({ sessionId: 'old', owned: false, turnCount: 3 })]
    convHistory.mockRejectedValueOnce('untrusted_folder')
    await chat.open('old')
    expect(chat.states.old).toBeUndefined()
    expect(chat.errorFor('old')).toBe('Cartella non fidata: sola lettura, Claude e terminale disattivati')
  })
})

describe('chat store: events while no pane is mounted', () => {
  it('an ask for a cached conversation arriving with the pane closed is there when it reopens', async () => {
    convHistory.mockResolvedValue([])
    await chat.open('s1')
    emit('s1', ask('r1'))
    chat.flush()
    await chat.refresh('s1')
    expect(chat.states.s1.items.some((i) => i.kind === 'ask' && i.requestId === 'r1' && !i.answered)).toBe(true)
  })

  it('refresh re-reads pending asks of a cached conversation (missed while away)', async () => {
    convHistory.mockResolvedValue([])
    await chat.open('s1')
    convPending.mockResolvedValueOnce([ask('r2')])
    await chat.refresh('s1')
    expect(chat.states.s1.items.filter((i) => i.kind === 'ask').map((i) => (i as { requestId: string }).requestId)).toEqual(['r2'])
  })

  it('refresh of a conversation not in cache opens it with its pending asks', async () => {
    convHistory.mockResolvedValue([])
    convPending.mockResolvedValueOnce([ask('r3')])
    await chat.refresh('s2')
    expect(chat.states.s2.items.some((i) => i.kind === 'ask' && i.requestId === 'r3')).toBe(true)
  })
})

describe('chat store: edit', () => {
  const history: ChatItem[] = [
    { kind: 'user', id: 'u1', text: 'uno', images: [] },
    { kind: 'assistant', id: 'a1', text: 'risposta uno' },
    { kind: 'user', id: 'u2', text: 'due', images: [] },
    { kind: 'assistant', id: 'a2', text: 'risposta due' },
  ]

  it('rewrites a message in place: the chat restarts from there with the new text waiting', async () => {
    conversations.all = [conv({ sessionId: 's', turnCount: 2 })]
    convHistory.mockResolvedValueOnce(history)
    await chat.open('s')
    convEdit.mockResolvedValueOnce(null)
    await chat.edit('s', 'u2', 'due, riscritto', true)
    expect(convEdit).toHaveBeenCalledWith('s', 'u2', 'due, riscritto', true)
    expect(chat.states.s.items.map((i) => (i.kind === 'user' || i.kind === 'assistant' ? i.text : i.kind))).toEqual(['uno', 'risposta uno', 'due, riscritto'])
  })

  it('the first message restarts in a new conversation, which opens in place of the old one', async () => {
    conversations.all = [conv({ sessionId: 's', turnCount: 2 })]
    convHistory.mockResolvedValueOnce(history)
    await chat.open('s')
    conversations.tabs = ['s']
    conversations.activeId = 's'
    convEdit.mockResolvedValueOnce('nuova')
    await chat.edit('s', 'u1', 'uno, riscritto', false)
    expect(chat.states.nuova.items).toEqual([expect.objectContaining({ kind: 'user', text: 'uno, riscritto', awaiting: true })])
    expect(conversations.activeId).toBe('nuova')
    expect(conversations.tabs).not.toContain('s')
  })

  it('an error leaves the chat as it was', async () => {
    conversations.all = [conv({ sessionId: 's', turnCount: 2 })]
    convHistory.mockResolvedValueOnce(history)
    await chat.open('s')
    convEdit.mockRejectedValueOnce('Claude sta lavorando')
    await expect(chat.edit('s', 'u2', 'x', false)).rejects.toBe('Claude sta lavorando')
    expect(chat.states.s.items).toEqual(history)
  })
})

describe('chat store: Code Art notices', () => {
  it('a notice joins an open conversation as a Code Art message, never as one waiting for the CLI', async () => {
    convHistory.mockResolvedValueOnce([{ kind: 'user', id: 'u1', text: 'ciao', images: [] }])
    await chat.open('s1')
    chat.addNotice('s1', '[Code Art] Il limite settimanale si è azzerato: riprendi il lavoro.')
    chat.addNotice('s1', 'In pausa all\'81% del limite settimanale.')
    const [, a, b] = chat.states.s1.items
    expect(a).toMatchObject({ kind: 'user', text: '[Code Art] Il limite settimanale si è azzerato: riprendi il lavoro.' })
    expect(b).toMatchObject({ kind: 'user', text: "[Code Art] In pausa all'81% del limite settimanale." })
    expect(a).not.toHaveProperty('awaiting')
    // l'eco della CLI dello stesso testo (messaggio mandato dal core) non aggiunge un secondo elemento
    emit('s1', { kind: 'userEcho', text: '[Code Art] Il limite settimanale si è azzerato: riprendi il lavoro.' })
    expect(chat.states.s1.items).toHaveLength(3)
  })

  it('a notice for a conversation not loaded here is dropped (its history has the message)', () => {
    chat.addNotice('chiusa', '[Code Art] x')
    expect(chat.states.chiusa).toBeUndefined()
  })
})

describe('chat store: models offered by the CLI', () => {
  it('the handshake answer of any conversation brings the full model list (sanitised)', () => {
    models.set([])
    const list = [
      { value: 'default', resolvedModel: 'claude-opus-5-5', displayName: 'Default (recommended)', description: 'Opus 5.5', supportedEffortLevels: ['low'] },
      { value: 'claude-opus-4-8', resolvedModel: 'claude-opus-4-8', displayName: 'Opus 4.8', description: 'x' },
      { value: 7, displayName: 'rotto' },
    ]
    emit('chiusa', { kind: 'controlResponse', requestId: 'r1', ok: true, payload: { commands: [], models: list } })
    expect(models.list.map((m) => m.value)).toEqual(['default', 'claude-opus-4-8'])
    // altre risposte di controllo non toccano l'elenco
    emit('chiusa', { kind: 'controlResponse', requestId: 'r2', ok: true, payload: {} })
    expect(models.list).toHaveLength(2)
    models.set([])
  })
})
