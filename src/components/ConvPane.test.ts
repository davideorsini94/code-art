// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/svelte'
import { flushSync } from 'svelte'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(async () => () => {}) }))
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: vi.fn() }))
vi.mock('../lib/ipc', () => ({
  convHistory: vi.fn(async () => []),
  convPending: vi.fn(async () => []),
  convMarkViewed: vi.fn(async () => {}),
  convAnswer: vi.fn(async () => {}),
  convList: vi.fn(async () => []),
  convStart: vi.fn(),
  convRename: vi.fn(),
  convUnlockTitle: vi.fn(),
  convArchive: vi.fn(),
}))

import ConvPane from './ConvPane.svelte'
import { chat } from '../lib/stores/chat.svelte'
import * as ipc from '../lib/ipc'
import { conversations } from '../lib/stores/conversations.svelte'
import { initialState } from '../lib/conv/reduce'
import type { Conversation } from '../lib/types'

const conv: Conversation = {
  sessionId: 's1', projectId: 'p', cwd: '/Users/dev/app', title: 'Titolo', prevTitle: null, titleChangedAt: null, titleLocked: false,
  summary: '', status: 'idle', owned: false, archived: false, lastActivity: 0, turnCount: 0, model: null, permissionMode: 'default',
  contextUsedPct: null, maybeOpenElsewhere: false,
}

beforeAll(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} })
})
afterEach(cleanup)

describe('ConvPane', () => {
  it('a states change with the same id does not re-call chat.refresh (no re-stick every frame)', async () => {
    const open = vi.spyOn(chat, 'refresh')
    conversations.all = [conv]
    conversations.activeId = 's1'
    render(ConvPane)
    flushSync()
    expect(open).toHaveBeenCalledTimes(1)
    for (let i = 0; i < 3; i++) {
      chat.states = { ...chat.states, s1: initialState([{ kind: 'assistant', id: `a${i}`, text: 'x' }]) }
      flushSync()
    }
    expect(open).toHaveBeenCalledTimes(1)
    conversations.activeId = null
  })

  it('while working shows one activity line with the latest thought; none when idle; no reasoning rows', async () => {
    conversations.all = [{ ...conv, status: 'working' }]
    conversations.activeId = 's1'
    chat.states = { ...chat.states, s1: initialState([{ kind: 'user', id: 'u', text: 'ciao', images: [] }, { kind: 'thinking', id: 't', text: '**Piano**\nLeggo il file di configurazione' }]) }
    render(ConvPane)
    flushSync()
    const st = await screen.findByRole('status', { name: /Sta pensando/ })
    expect(st.textContent).toContain('Leggo il file di configurazione')
    expect(screen.queryByText('Ragionamento')).toBeNull()
    conversations.all = [{ ...conv, status: 'idle' }]
    flushSync()
    expect(screen.queryByRole('status', { name: /Sta pensando/ })).toBeNull()
    conversations.activeId = null
  })

  it('shows the running agents even when the turn is over (background agents)', async () => {
    conversations.all = [{ ...conv, status: 'idle' }]
    conversations.activeId = 's1'
    const s = initialState([])
    chat.states = { ...chat.states, s1: { ...s, tasks: [{ id: 'bg', toolUseId: 't', description: 'Indicizzare il progetto', agentType: 'Explore', activity: 'Running Grep', lastTool: 'Grep', tokens: null, toolUses: 1, durationMs: null, status: 'running', background: true, startedAt: null }] } }
    render(ConvPane)
    flushSync()
    const strip = await screen.findByRole('region', { name: 'Agenti in esecuzione' })
    expect(strip.textContent).toContain('Indicizzare il progetto')
    expect(screen.queryByRole('status', { name: /Sta / })).toBeNull()
    conversations.activeId = null
  })

  it('marks the conversation viewed on id or status change only, not on every upsert', () => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    vi.mocked(ipc.convMarkViewed).mockClear()
    conversations.all = [conv]
    conversations.activeId = 's1'
    render(ConvPane)
    flushSync()
    expect(ipc.convMarkViewed).toHaveBeenCalledTimes(1)
    // upsert con lo stesso stato (titolo, attività): nessuna nuova scrittura
    conversations.all = [{ ...conv, title: 'Altro', lastActivity: 5 }]
    flushSync()
    conversations.all = [{ ...conv, title: 'Altro ancora', lastActivity: 9 }]
    flushSync()
    expect(ipc.convMarkViewed).toHaveBeenCalledTimes(1)
    conversations.all = [{ ...conv, status: 'waiting' }]
    flushSync()
    expect(ipc.convMarkViewed).toHaveBeenCalledTimes(2)
    conversations.activeId = null
  })
})

describe('ConvPane: ricerca con ⌘F', () => {
  class FakeHighlight {
    ranges: Range[]
    constructor(...r: Range[]) {
      this.ranges = r
    }
  }
  const reg = new Map<string, FakeHighlight>()

  async function setup() {
    reg.clear()
    vi.stubGlobal('Highlight', FakeHighlight)
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} })
    vi.stubGlobal('CSS', { escape: (x: string) => x, highlights: reg })
    const { onFindKey } = await import('../lib/find/zones')
    window.addEventListener('keydown', onFindKey)
    conversations.all = [conv]
    conversations.activeId = 's1'
    chat.states = {
      ...chat.states,
      s1: initialState([
        { kind: 'user', id: 'u1', text: 'Errore nel build', images: [] },
        { kind: 'tool', id: 't1', name: 'Bash', input: { command: 'make' }, result: 'errore', ok: true, parentId: null, filePath: null },
        { kind: 'assistant', id: 'a1', text: 'Ho corretto l\'**errore**. Un altro errore resta.' },
      ]),
    }
    render(ConvPane)
    flushSync()
    screen.getByRole('log').dispatchEvent(new Event('pointerdown', { bubbles: true }))
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', code: 'KeyF', metaKey: true, bubbles: true, cancelable: true }))
    const input = (await screen.findByRole('searchbox', { name: 'Cerca' })) as HTMLInputElement
    return { input, off: () => window.removeEventListener('keydown', onFindKey) }
  }
  afterEach(() => vi.unstubAllGlobals())

  it('cambiando conversazione la ricerca si chiude', async () => {
    const { off } = await setup()
    conversations.all = [conv, { ...conv, sessionId: 's2' }]
    conversations.activeId = 's2'
    flushSync()
    expect(screen.queryByRole('searchbox', { name: 'Cerca' })).toBeNull()
    off()
  })

  it('conta le occorrenze nei messaggi (non negli strumenti) ed evidenzia quella attiva', async () => {
    const { fireEvent, waitFor } = await import('@testing-library/svelte')
    const { input, off } = await setup()
    await fireEvent.input(input, { target: { value: 'errore' } })
    await waitFor(() => expect(screen.getByTestId('find-count').textContent).toBe('1 di 3'))
    await waitFor(() => expect(reg.get('ca-find')?.ranges.length).toBe(3))
    expect(reg.get('ca-find-active')?.ranges[0].toString()).toBe('Errore')
    await fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => expect(screen.getByTestId('find-count').textContent).toBe('2 di 3'))
    await waitFor(() => expect(reg.get('ca-find-active')?.ranges[0].startContainer.textContent).toBe('errore'))
    await fireEvent.keyDown(input, { key: 'Enter', shiftKey: true })
    await fireEvent.keyDown(input, { key: 'Enter', shiftKey: true })
    await waitFor(() => expect(screen.getByTestId('find-count').textContent).toBe('3 di 3'))
    await fireEvent.keyDown(input, { key: 'Escape' })
    expect(screen.queryByRole('searchbox', { name: 'Cerca' })).toBeNull()
    expect(reg.has('ca-find')).toBe(false)
    off()
  })
})
