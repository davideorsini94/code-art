// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const ipc = vi.hoisted(() => ({
  browserSetBounds: vi.fn(async (..._a: unknown[]) => {}),
  browserSetVisible: vi.fn(async (..._a: unknown[]) => {}),
  browserGo: vi.fn(async (..._a: unknown[]) => {}),
  browserCreate: vi.fn(async (..._a: unknown[]) => ({})),
  browserClose: vi.fn(async (..._a: unknown[]) => {}),
  browserActivate: vi.fn(async (..._a: unknown[]) => {}),
  browserSnapshot: vi.fn(async (..._a: unknown[]) => new Uint8Array([137, 80, 78, 71])),
}))
vi.mock('../lib/ipc', () => ipc)
const openExternal = vi.fn((_h: string) => true as const)
vi.mock('../lib/external', () => ({ openExternal: (h: string) => openExternal(h), isSafeLink: () => true }))

// ResizeObserver finto: il test decide le misure del segnaposto
let resize: (() => void) | null = null
class RO {
  constructor(cb: () => void) {
    resize = cb
  }
  observe() {}
  disconnect() {}
}
let rect = { x: 300, y: 80, width: 640, height: 480 }

import BrowserPane from './BrowserPane.svelte'
import { overlays } from '../lib/browser/overlay.svelte'
import { editor, type Tab } from '../lib/stores/editor.svelte'

/** Scheda browser vera dell'editor (i pulsanti la cercano lì), con lo stato voluto. */
function tab(over: Partial<NonNullable<Tab['browser']>> = {}): Tab {
  const base = { id: 'browser-1', url: 'https://claude.ai/new', title: 'Claude', loading: false, canBack: true, canForward: false, active: false }
  const key = over.id === null ? editor.addBrowser(null) : editor.addBrowser({ ...base, ...over, id: over.id ?? base.id })
  const t = editor.tabs.find((x) => x.key === key)!
  Object.assign(t.browser!, over)
  return t
}

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', RO)
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:istantanea', revokeObjectURL: () => {} }))
  vi.stubGlobal('requestAnimationFrame', (cb: () => void) => setTimeout(cb, 0))
  rect = { x: 300, y: 80, width: 640, height: 480 }
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => ({ ...rect, top: rect.y, left: rect.x, right: rect.x + rect.width, bottom: rect.y + rect.height, toJSON: () => ({}) }) as DOMRect)
})

afterEach(() => {
  vi.useRealTimers()
  cleanup()
  for (const t of [...editor.tabs]) editor.close(t.key)
  vi.clearAllMocks()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const tick = () => new Promise((r) => setTimeout(r, 0))

describe('BrowserPane', () => {
  it('has the toolbar a browser needs, following the page state', () => {
    render(BrowserPane, { tab: tab(), active: true })
    expect((screen.getByRole('button', { name: 'Indietro' }) as HTMLButtonElement).disabled).toBe(false)
    expect((screen.getByRole('button', { name: 'Avanti' }) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByRole('button', { name: 'Ricarica' })).toBeTruthy()
    expect((screen.getByRole('textbox', { name: 'Indirizzo' }) as HTMLInputElement).value).toBe('https://claude.ai/new')
    expect(screen.getByRole('button', { name: 'Apri nel browser di sistema' })).toBeTruthy()
  })

  it('while loading, reload becomes stop', async () => {
    render(BrowserPane, { tab: tab({ loading: true }), active: true })
    await fireEvent.click(screen.getByRole('button', { name: 'Interrompi' }))
    expect(ipc.browserGo).toHaveBeenCalledWith('browser-1', 'stop')
  })

  it('Enter in the address bar goes to the normalized address', async () => {
    render(BrowserPane, { tab: tab(), active: true })
    const box = screen.getByRole('textbox', { name: 'Indirizzo' })
    await fireEvent.input(box, { target: { value: 'localhost:5173' } })
    await fireEvent.keyDown(box, { key: 'Enter' })
    expect(ipc.browserGo).toHaveBeenCalledWith('browser-1', 'http://localhost:5173')
  })

  it('back, forward and system browser buttons', async () => {
    render(BrowserPane, { tab: tab({ canForward: true }), active: true })
    await fireEvent.click(screen.getByRole('button', { name: 'Indietro' }))
    await fireEvent.click(screen.getByRole('button', { name: 'Avanti' }))
    expect(ipc.browserGo).toHaveBeenNthCalledWith(1, 'browser-1', 'back')
    expect(ipc.browserGo).toHaveBeenNthCalledWith(2, 'browser-1', 'forward')
    await fireEvent.click(screen.getByRole('button', { name: 'Apri nel browser di sistema' }))
    expect(openExternal).toHaveBeenCalledWith('https://claude.ai/new')
  })

  it('the page takes the place of the placeholder and shows only while the tab is in view', async () => {
    const { rerender, unmount } = render(BrowserPane, { tab: tab(), active: true })
    resize?.()
    await tick()
    expect(ipc.browserSetBounds).toHaveBeenLastCalledWith('browser-1', 300, 80, 640, 480)
    expect(ipc.browserSetVisible).toHaveBeenLastCalledWith('browser-1', true)
    rect = { x: 300, y: 80, width: 500, height: 300 }
    resize?.()
    await tick()
    expect(ipc.browserSetBounds).toHaveBeenLastCalledWith('browser-1', 300, 80, 500, 300)
    await rerender({ tab: tab(), active: false })
    await tick()
    expect(ipc.browserSetVisible).toHaveBeenLastCalledWith('browser-1', false)
    await rerender({ tab: tab(), active: true })
    await tick()
    expect(ipc.browserSetVisible).toHaveBeenLastCalledWith('browser-1', true)
    // colonna dell'editor nascosta: il segnaposto non ha misure
    rect = { x: 0, y: 0, width: 0, height: 0 }
    resize?.()
    await tick()
    expect(ipc.browserSetVisible).toHaveBeenLastCalledWith('browser-1', false)
    unmount()
    await tick()
    expect(ipc.browserSetVisible).toHaveBeenLastCalledWith('browser-1', false)
  })

  it('something of the app drawn over the page swaps it for a snapshot, then the page comes back', async () => {
    render(BrowserPane, { tab: tab(), active: true })
    resize?.()
    await tick()
    expect(ipc.browserSetVisible).toHaveBeenLastCalledWith('browser-1', true)
    const menu = document.createElement('div')
    menu.getBoundingClientRect = () => ({ x: 400, y: 100, width: 200, height: 100, left: 400, top: 100, right: 600, bottom: 200, toJSON: () => ({}) }) as DOMRect
    document.body.append(menu)
    const release = overlays.add(menu)
    await tick()
    await tick()
    expect(ipc.browserSnapshot).toHaveBeenCalledWith('browser-1')
    expect(ipc.browserSetVisible).toHaveBeenLastCalledWith('browser-1', false)
    expect((screen.getByRole('img', { name: 'Istantanea della pagina' }) as HTMLImageElement).src).toBe('blob:istantanea')
    release()
    await tick()
    await tick()
    expect(ipc.browserSetVisible).toHaveBeenLastCalledWith('browser-1', true)
    expect(screen.queryByRole('img', { name: 'Istantanea della pagina' })).toBeNull()
    menu.remove()
  })

  it('an overlay that goes away before the snapshot is ready never leaves the page hidden', async () => {
    let finish: (b: Uint8Array<ArrayBuffer>) => void = () => {}
    ipc.browserSnapshot.mockImplementationOnce(() => new Promise<Uint8Array<ArrayBuffer>>((r) => (finish = r)))
    render(BrowserPane, { tab: tab(), active: true })
    resize?.()
    await tick()
    const tip = document.createElement('div')
    tip.getBoundingClientRect = () => ({ x: 400, y: 100, width: 80, height: 20, left: 400, top: 100, right: 480, bottom: 120, toJSON: () => ({}) }) as DOMRect
    const release = overlays.add(tip)
    await tick()
    await tick()
    release()
    await tick()
    await tick()
    finish(new Uint8Array([137, 80, 78, 71]))
    await tick()
    await tick()
    expect(ipc.browserSetVisible).toHaveBeenLastCalledWith('browser-1', true)
    expect(screen.queryByRole('img', { name: 'Istantanea della pagina' })).toBeNull()
  })

  it('a snapshot that does not come back in time does not keep the page over the overlay', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    ipc.browserSnapshot.mockImplementationOnce(() => new Promise<Uint8Array<ArrayBuffer>>(() => {}))
    render(BrowserPane, { tab: tab(), active: true })
    resize?.()
    await vi.advanceTimersByTimeAsync(10)
    const menu = document.createElement('div')
    menu.getBoundingClientRect = () => ({ x: 400, y: 100, width: 200, height: 100, left: 400, top: 100, right: 600, bottom: 200, toJSON: () => ({}) }) as DOMRect
    const release = overlays.add(menu)
    await vi.advanceTimersByTimeAsync(500)
    expect(ipc.browserSetVisible).toHaveBeenLastCalledWith('browser-1', false)
    release()
    vi.useRealTimers()
  })

  it('an overlay elsewhere (a menu over the sidebar) leaves the page alone', async () => {
    render(BrowserPane, { tab: tab(), active: true })
    resize?.()
    await tick()
    const menu = document.createElement('div')
    menu.getBoundingClientRect = () => ({ x: 10, y: 100, width: 150, height: 100, left: 10, top: 100, right: 160, bottom: 200, toJSON: () => ({}) }) as DOMRect
    const release = overlays.add(menu)
    await tick()
    await tick()
    expect(ipc.browserSnapshot).not.toHaveBeenCalled()
    expect(ipc.browserSetVisible).toHaveBeenLastCalledWith('browser-1', true)
    release()
  })

  it('an empty tab is just the address bar, ready to type', async () => {
    render(BrowserPane, { tab: tab({ id: null, url: '', title: '' }), active: true })
    await tick()
    const box = screen.getByRole('textbox', { name: 'Indirizzo' }) as HTMLInputElement
    expect(box.value).toBe('')
    expect(document.activeElement).toBe(box)
    expect((screen.getByRole('button', { name: 'Indietro' }) as HTMLButtonElement).disabled).toBe(true)
    expect(ipc.browserSetVisible).not.toHaveBeenCalled()
  })

  it('shows the error of the tab', () => {
    const t = tab()
    editor.browserError(t.key, 'indirizzo non ammesso: file:///x')
    render(BrowserPane, { tab: t, active: true })
    expect(screen.getByRole('alert').textContent).toContain('indirizzo non ammesso')
  })
})
