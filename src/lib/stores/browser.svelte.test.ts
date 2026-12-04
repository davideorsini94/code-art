// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserTab } from '../types'

const handlers = new Map<string, (ev: { payload: unknown }) => void>()
vi.mock('../events', () => ({
  listenProject: vi.fn(async (name: string, projectId: string, cb: (ev: { payload: unknown }) => void) => {
    handlers.set(`${name}:${projectId}`, cb)
    return () => handlers.delete(`${name}:${projectId}`)
  }),
}))
const browserCreate = vi.fn<(url: string) => Promise<BrowserTab>>()
const browserClose = vi.fn(async (_id: string) => {})
const browserGo = vi.fn(async (_id: string, _t: string) => {})
const browserActivate = vi.fn(async (_id: string | null) => {})
const browserTabs = vi.fn(async (): Promise<BrowserTab[]> => [])
vi.mock('../ipc', () => ({
  browserTabs: () => browserTabs(),
  browserActivate: (id: string | null) => browserActivate(id),
  browserCreate: (url: string) => browserCreate(url),
  browserClose: (id: string) => browserClose(id),
  browserGo: (id: string, t: string) => browserGo(id, t),
}))

import { browser } from './browser.svelte'
import { editor } from './editor.svelte'

const tab = (over: Partial<BrowserTab> = {}): BrowserTab => ({ id: 'browser-1', url: 'https://claude.ai/', title: '', loading: true, canBack: false, canForward: false, active: false, ...over })
const emit = (name: string, payload: unknown) => handlers.get(`${name}:p1`)!({ payload })
const settle = () => new Promise((r) => setTimeout(r, 0))

beforeEach(async () => {
  handlers.clear()
  browserCreate.mockReset().mockImplementation(async (url) => tab({ url }))
  await browser.start('p1')
})

afterEach(() => {
  browser.stop()
  for (const t of [...editor.tabs]) editor.close(t.key)
  vi.clearAllMocks()
})

describe('browser store', () => {
  it('opens an address in a new active tab', async () => {
    await browser.open('claude.ai')
    expect(browserCreate).toHaveBeenCalledWith('https://claude.ai')
    expect(editor.active).toBe('browser:browser-1')
    expect(editor.activeTab?.browser).toMatchObject({ id: 'browser-1', url: 'https://claude.ai', loading: true })
    expect(editor.activeTab?.name).toBe('claude.ai')
  })

  it('what the page did before the tab was in the editor is not lost (events that came too early)', async () => {
    browserTabs.mockResolvedValueOnce([tab({ title: 'Claude', loading: false, url: 'https://claude.ai/new' })])
    await browser.open('claude.ai')
    await settle()
    expect(editor.activeTab?.browser).toMatchObject({ title: 'Claude', loading: false, url: 'https://claude.ai/new' })
  })

  it('state events update the tab: title becomes its name', async () => {
    await browser.open('https://claude.ai/')
    emit('browser:state', tab({ title: 'Claude', loading: false, canBack: true, url: 'https://claude.ai/new' }))
    expect(editor.activeTab?.browser).toMatchObject({ title: 'Claude', loading: false, canBack: true, url: 'https://claude.ai/new' })
    expect(editor.activeTab?.name).toBe('Claude')
  })

  it('a page that could not load shows its error and stops spinning', async () => {
    await browser.open('localhost:5173')
    emit('browser:state', tab({ url: 'http://localhost:5173/', loading: false, error: 'impossibile aprire http://localhost:5173/: il sito non risponde' }))
    expect(editor.activeTab?.browser?.loading).toBe(false)
    expect(editor.activeTab?.message).toContain('il sito non risponde')
    emit('browser:state', tab({ url: 'http://localhost:5173/', loading: true, error: null }))
    expect(editor.activeTab?.message).toBeUndefined()
  })

  it('a tab opened by the core (Claude, target=_blank) is added without creating another', async () => {
    emit('browser:opened', tab({ id: 'browser-7', url: 'https://example.com/' }))
    expect(browserCreate).not.toHaveBeenCalled()
    expect(editor.active).toBe('browser:browser-7')
    emit('browser:opened', tab({ id: 'browser-7', url: 'https://example.com/' }))
    expect(editor.tabs.filter((t) => t.browser).length).toBe(1)
  })

  it('front brings a tab forward, closed removes it', async () => {
    emit('browser:opened', tab({ id: 'browser-2' }))
    emit('browser:opened', tab({ id: 'browser-3' }))
    emit('browser:front', { id: 'browser-2' })
    expect(editor.active).toBe('browser:browser-2')
    emit('browser:closed', { id: 'browser-2' })
    expect(editor.tabs.some((t) => t.key === 'browser:browser-2')).toBe(false)
    expect(browserClose).not.toHaveBeenCalled()
  })

  it('closing a browser tab closes its page in the core', async () => {
    await browser.open('https://claude.ai/')
    editor.requestClose('browser:browser-1')
    expect(editor.tabs.length).toBe(0)
    expect(browserClose).toHaveBeenCalledWith('browser-1')
  })

  it('an empty tab gets its page from the first address typed', async () => {
    const key = browser.newTab()
    expect(editor.active).toBe(key)
    expect(editor.activeTab?.browser?.id).toBeNull()
    await browser.submit(key, 'example.com')
    expect(browserCreate).toHaveBeenCalledWith('https://example.com')
    expect(editor.active).toBe('browser:browser-1')
    expect(editor.tabs.length).toBe(1)
    await browser.submit('browser:browser-1', 'localhost:5173')
    expect(browserGo).toHaveBeenCalledWith('browser-1', 'http://localhost:5173')
    expect(browserCreate).toHaveBeenCalledTimes(1)
  })

  it('the core always knows which browser tab is in view (for Claude\'s tools without a tab)', async () => {
    await browser.open('https://claude.ai/')
    await settle()
    expect(browserActivate).toHaveBeenLastCalledWith('browser-1')
    editor.active = null
    await settle()
    expect(browserActivate).toHaveBeenLastCalledWith(null)
  })

  it('a failed open leaves the error on the tab instead of losing it', async () => {
    browserCreate.mockRejectedValueOnce('indirizzo non ammesso: http://localhost:1420/')
    const key = browser.newTab()
    await browser.submit(key, 'localhost:1420')
    await settle()
    expect(editor.tabs.find((t) => t.key === key)?.message).toContain('indirizzo non ammesso')
  })

  it('reveal brings an already open page to the front instead of opening it again', async () => {
    await browser.open('https://claude.ai/artifact/Abc123')
    editor.addBrowser(null)
    expect(editor.active).not.toBe('browser:browser-1')
    browserCreate.mockClear()
    await browser.reveal('https://claude.ai/artifact/Abc123')
    expect(editor.active).toBe('browser:browser-1')
    expect(browserCreate).not.toHaveBeenCalled()
    // non aperta: nuova scheda
    browserCreate.mockImplementationOnce(async (url) => tab({ id: 'browser-2', url }))
    await browser.reveal('https://claude.ai/artifact/Other9')
    expect(browserCreate).toHaveBeenCalledWith('https://claude.ai/artifact/Other9')
    expect(editor.active).toBe('browser:browser-2')
  })
})
