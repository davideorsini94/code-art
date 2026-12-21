// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'

const ipc = vi.hoisted(() => ({ convRemoteControl: vi.fn(async (_s: string, on: boolean): Promise<string | null> => (on ? 'host_req_1' : 'host_req_2')) }))
vi.mock('../ipc', () => ipc)
const notices = vi.hoisted(() => [] as [string, string][])
vi.mock('./chat.svelte', () => ({ chat: { addNotice: (s: string, t: string) => notices.push([s, t]) } }))

import { RemoteStore } from './remote.svelte'
import type { ClaudeEvent } from '../types'

const ok = (requestId: string, payload: unknown): ClaudeEvent => ({ kind: 'controlResponse', requestId, ok: true, payload })
const fail = (requestId: string, error: string): ClaudeEvent => ({ kind: 'controlResponse', requestId, ok: false, payload: { error } })

beforeEach(() => {
  notices.length = 0
  ipc.convRemoteControl.mockClear()
})

describe('RemoteStore', () => {
  it('accende: in collegamento, poi link dalla risposta e «collegata» dalla CLI', async () => {
    const r = new RemoteStore()
    await r.set('s1', true)
    expect(ipc.convRemoteControl).toHaveBeenCalledWith('s1', true)
    expect(r.states.s1).toEqual({ state: 'connecting', url: null })
    r.onEvent('s1', ok('host_req_1', { session_url: 'https://claude.ai/code/session_01x' }))
    expect(r.states.s1.url).toBe('https://claude.ai/code/session_01x')
    r.onEvent('s1', { kind: 'bridge', state: 'connected' })
    expect(r.states.s1.state).toBe('connected')
    expect(notices.at(-1)?.[1]).toContain('https://claude.ai/code/session_01x')
  })

  it('la risposta può arrivare prima dell\'id della richiesta', async () => {
    const r = new RemoteStore()
    let resolve!: (v: string) => void
    ipc.convRemoteControl.mockImplementationOnce(() => new Promise<string>((res) => (resolve = res)))
    const p = r.set('s1', true)
    r.onEvent('s1', ok('host_req_9', { session_url: 'https://claude.ai/code/session_02y' }))
    resolve('host_req_9')
    await p
    expect(r.states.s1.url).toBe('https://claude.ai/code/session_02y')
  })

  it('un rifiuto della CLI spegne e lo dice nella chat', async () => {
    const r = new RemoteStore()
    await r.set('s1', true)
    r.onEvent('s1', fail('host_req_1', 'Remote Control requires a claude.ai subscription'))
    expect(r.states.s1).toBeUndefined()
    expect(notices.at(-1)?.[1]).toContain('claude.ai subscription')
  })

  it('un errore del core spegne e lo dice nella chat', async () => {
    const r = new RemoteStore()
    ipc.convRemoteControl.mockRejectedValueOnce('progetto non fidato')
    await r.set('s1', true)
    expect(r.states.s1).toBeUndefined()
    expect(notices.at(-1)?.[1]).toContain('progetto non fidato')
  })

  it('di nuovo /remote-control con il link già pronto: lo ripete senza una nuova richiesta', async () => {
    const r = new RemoteStore()
    await r.set('s1', true)
    r.onEvent('s1', ok('host_req_1', { session_url: 'https://claude.ai/code/session_01x' }))
    ipc.convRemoteControl.mockClear()
    await r.set('s1', true)
    expect(ipc.convRemoteControl).not.toHaveBeenCalled()
    expect(notices.at(-1)?.[1]).toContain('già attivo')
  })

  it('spegne; gli stati della CLI di altre conversazioni non creano nulla; link non claude.ai ignorato', async () => {
    const r = new RemoteStore()
    await r.set('s1', true)
    r.onEvent('s1', ok('host_req_1', { session_url: 'https://evil.example/x' }))
    expect(r.states.s1.url).toBeNull()
    await r.set('s1', false)
    expect(ipc.convRemoteControl).toHaveBeenLastCalledWith('s1', false)
    expect(r.states.s1).toBeUndefined()
    r.onEvent('s2', { kind: 'bridge', state: 'connected' })
    expect(r.states.s2).toBeUndefined()
  })
})
