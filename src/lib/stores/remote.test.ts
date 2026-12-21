// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'

type Status = { state: string; url: string | null; error: string | null }
const ipc = vi.hoisted(() => ({
  convRemoteControl: vi.fn(async (_s: string, on: boolean): Promise<Status> => ({ state: on ? 'connecting' : 'off', url: null, error: null })),
  convRemoteStates: vi.fn(async (): Promise<[string, Status][]> => []),
}))
vi.mock('../ipc', () => ipc)
const ev = vi.hoisted(() => ({ handler: null as null | ((e: { payload: Status & { sessionId: string } }) => void) }))
vi.mock('../events', () => ({ listenProject: vi.fn(async (_n: string, _p: string, h: typeof ev.handler) => ((ev.handler = h), () => {})) }))
const notices = vi.hoisted(() => [] as [string, string][])
vi.mock('./chat.svelte', () => ({ chat: { addNotice: (s: string, t: string) => notices.push([s, t]) } }))

import { RemoteStore } from './remote.svelte'

const push = (sessionId: string, s: Partial<Status>) => ev.handler!({ payload: { sessionId, state: 'connecting', url: null, error: null, ...s } })

beforeEach(() => {
  notices.length = 0
  ipc.convRemoteControl.mockClear()
})

describe('RemoteStore', () => {
  it('mostra lo stato che manda il core; il link compare una volta come avviso', async () => {
    const r = new RemoteStore()
    await r.init('p1')
    await r.set('s1', true)
    expect(ipc.convRemoteControl).toHaveBeenCalledWith('s1', true)
    expect(r.states.s1).toEqual({ state: 'connecting', url: null })
    push('s1', { url: 'https://claude.ai/code/session_01x' })
    push('s1', { state: 'connected', url: 'https://claude.ai/code/session_01x' })
    expect(r.states.s1).toEqual({ state: 'connected', url: 'https://claude.ai/code/session_01x' })
    expect(notices.filter(([, t]) => t.includes('session_01x'))).toHaveLength(1)
  })

  it('spenta dal core (rifiuto o processo chiuso): via l\'etichetta e il motivo nella chat', async () => {
    const r = new RemoteStore()
    await r.init('p1')
    push('s1', { state: 'connected' })
    push('s1', { state: 'off', error: 'La conversazione si è chiusa' })
    expect(r.states.s1).toBeUndefined()
    expect(notices.at(-1)?.[1]).toContain('si è chiusa')
  })

  it('spegnimento rifiutato: resta accesa e lo dice', async () => {
    const r = new RemoteStore()
    await r.init('p1')
    push('s1', { state: 'connected' })
    push('s1', { state: 'connected', error: 'nope' })
    expect(r.states.s1.state).toBe('connected')
    expect(notices.at(-1)?.[1]).toContain('nope')
  })

  it('un errore del core lo dice nella chat; con il link già pronto lo ripete senza chiamare il core', async () => {
    const r = new RemoteStore()
    await r.init('p1')
    ipc.convRemoteControl.mockRejectedValueOnce('progetto non fidato')
    await r.set('s1', true)
    expect(notices.at(-1)?.[1]).toContain('progetto non fidato')
    push('s1', { state: 'connected', url: 'https://claude.ai/code/session_02' })
    ipc.convRemoteControl.mockClear()
    await r.set('s1', true)
    expect(ipc.convRemoteControl).not.toHaveBeenCalled()
    expect(notices.at(-1)?.[1]).toContain('già attivo')
  })

  it('alla ripartenza della pagina rilegge le conversazioni con Remote Control acceso', async () => {
    ipc.convRemoteStates.mockResolvedValueOnce([['s9', { state: 'connected', url: 'https://claude.ai/code/session_09', error: null }]])
    const r = new RemoteStore()
    await r.init('p1')
    expect(r.states.s9).toEqual({ state: 'connected', url: 'https://claude.ai/code/session_09' })
  })
})
