// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const ctl = vi.hoisted(() => ({ failTerm: false, cleared: 0, writes: [] as unknown[], search: [] as { findNext: ReturnType<typeof vi.fn>; findPrevious: ReturnType<typeof vi.fn>; clearDecorations: ReturnType<typeof vi.fn>; emit: (r: { resultIndex: number; resultCount: number }) => void }[] }))

vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    constructor() {
      if (ctl.failTerm) {
        ctl.failTerm = false
        throw new Error('boom')
      }
    }
    cols = 80
    rows = 24
    loadAddon() {}
    attachCustomKeyEventHandler() {}
    open() {}
    write(d: unknown) {
      ctl.writes.push(d)
    }
    focus() {}
    clearSelection() {
      ctl.cleared++
    }
    dispose() {}
    onData() {}
    onResize() {}
  },
}))
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { fit() {} } }))
vi.mock('@xterm/addon-web-links', () => ({ WebLinksAddon: class {} }))
vi.mock('@xterm/addon-search', () => ({
  SearchAddon: class {
    cb: (r: { resultIndex: number; resultCount: number }) => void = () => {}
    findNext = vi.fn(() => true)
    findPrevious = vi.fn(() => true)
    clearDecorations = vi.fn()
    onDidChangeResults = (cb: (r: { resultIndex: number; resultCount: number }) => void) => {
      this.cb = cb
      return { dispose() {} }
    }
    emit = (r: { resultIndex: number; resultCount: number }) => this.cb(r)
    constructor() {
      ctl.search.push(this as never)
    }
  },
}))
vi.mock('@xterm/xterm/css/xterm.css', () => ({}))
vi.mock('../lib/events', () => ({ listenProject: vi.fn(async () => () => {}) }))
vi.mock('../lib/external', () => ({ openExternal: vi.fn() }))
vi.mock('../lib/ipc', () => ({
  ptySpawn: vi.fn(async () => ({ id: 1, shell: 'zsh' })),
  ptySpawnSsh: vi.fn(async () => ({ id: 2, shell: 'ssh' })),
  ptyWrite: vi.fn(async () => {}),
  ptyResize: vi.fn(async () => {}),
  ptyKill: vi.fn(async () => {}),
  ptyPickCwd: vi.fn(async () => null),
  projectBranch: vi.fn(async () => ({ repo: '/Users/dev/app', name: 'main' })),
  gitRepos: vi.fn(async () => []),
  gitStatus: vi.fn(async () => ({ root: '/Users/dev/app', branch: 'main', upstream: null, ahead: 0, behind: 0, detached: false, merging: false, entries: [], truncated: false })),
}))

import TerminalPane from './TerminalPane.svelte'
import { onFindKey } from '../lib/find/zones'
import * as ipc from '../lib/ipc'
import { projectStore } from '../lib/stores/project.svelte'
import { terminals } from '../lib/stores/terminals.svelte'
import { git } from '../lib/stores/git.svelte'
import { ssh } from '../lib/stores/ssh.svelte'

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} })
  vi.mocked(ipc.ptySpawn).mockClear()
  vi.mocked(ipc.ptySpawnSsh).mockClear()
  vi.mocked(ipc.projectBranch).mockClear()
  projectStore.project = { id: 'p1', name: 'demo', folders: ['/Users/dev/app'] } as never
  terminals.requests = []
  terminals.visible = false
  git.status = {}
})
afterEach(() => {
  cleanup()
  projectStore.project = null
})

const tabs = () => screen.queryAllByRole('tab')

describe('TerminalPane', () => {
  it('opens a remote tab through ptySpawnSsh with the server name in the title', async () => {
    ssh.servers = [{ id: 's1', name: 'Dev', host: 'example.test', source: 'saved', hasPassword: false }] as never
    terminals.openRemote('s1', '/home/dev/app')
    render(TerminalPane, { visible: true })
    await waitFor(() => expect(ipc.ptySpawnSsh).toHaveBeenCalledTimes(1))
    expect(vi.mocked(ipc.ptySpawnSsh).mock.calls[0].slice(0, 2)).toEqual(['s1', '/home/dev/app'])
    expect(ipc.ptySpawn).not.toHaveBeenCalled()
    await waitFor(() => expect(tabs()).toHaveLength(1))
    expect(tabs()[0].textContent).toContain('Dev:app')
    expect(ipc.projectBranch).not.toHaveBeenCalled()
  })

  it('opens a default tab in the primary folder when first shown', async () => {
    render(TerminalPane, { visible: true })
    await waitFor(() => expect(ipc.ptySpawn).toHaveBeenCalledTimes(1))
    expect(vi.mocked(ipc.ptySpawn).mock.calls[0][0]).toBe('/Users/dev/app')
    await waitFor(() => expect(tabs()[0].textContent).toContain('app · main'))
  })

  it('opens one tab per store request, without an extra default tab', async () => {
    terminals.open('/Users/dev/app/api')
    terminals.open('/Users/dev/app/web')
    render(TerminalPane, { visible: true })
    await waitFor(() => expect(ipc.ptySpawn).toHaveBeenCalledTimes(2))
    expect(vi.mocked(ipc.ptySpawn).mock.calls.map((c) => c[0])).toEqual(['/Users/dev/app/api', '/Users/dev/app/web'])
    expect(terminals.requests).toHaveLength(0)
    await waitFor(() => expect(tabs()).toHaveLength(2))
  })

  it('renames on double click: Enter commits, Escape cancels, empty restores the automatic title', async () => {
    render(TerminalPane, { visible: true })
    await waitFor(() => expect(tabs()[0].textContent).toContain('app · main'))
    await fireEvent.dblClick(tabs()[0])
    let input = screen.getByLabelText('Nome del terminale') as HTMLInputElement
    await fireEvent.input(input, { target: { value: 'server' } })
    await fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => expect(tabs()[0].textContent).toContain('server'))

    await fireEvent.dblClick(tabs()[0])
    input = screen.getByLabelText('Nome del terminale') as HTMLInputElement
    await fireEvent.input(input, { target: { value: 'altro' } })
    await fireEvent.keyDown(input, { key: 'Escape' })
    await waitFor(() => expect(tabs()[0].textContent).toContain('server'))

    await fireEvent.dblClick(tabs()[0])
    input = screen.getByLabelText('Nome del terminale') as HTMLInputElement
    await fireEvent.input(input, { target: { value: '  ' } })
    await fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => expect(tabs()[0].textContent).toContain('app · main'))
  })

  it('the automatic title follows the branch in git.status; a renamed title stays', async () => {
    const st = (branch: string | null) => ({ branch, detached: branch === null, ahead: 0, behind: 0, entries: [] }) as never
    git.status = { '/Users/dev/app': st('main') }
    render(TerminalPane, { visible: true })
    await waitFor(() => expect(tabs()[0].textContent).toContain('app · main'))
    git.status = { '/Users/dev/app': st('dev') }
    await waitFor(() => expect(tabs()[0].textContent).toContain('app · dev'))
    await fireEvent.dblClick(tabs()[0])
    const input = screen.getByLabelText('Nome del terminale') as HTMLInputElement
    await fireEvent.input(input, { target: { value: 'server' } })
    await fireEvent.keyDown(input, { key: 'Enter' })
    git.status = { '/Users/dev/app': st('feat') }
    await waitFor(() => expect(tabs()[0].textContent).toContain('server'))
    expect(tabs()[0].textContent).not.toContain('feat')
  })

  it('a detached HEAD shows only the folder name', async () => {
    git.status = { '/Users/dev/app': { branch: null, detached: true, ahead: 0, behind: 0, entries: [] } as never }
    render(TerminalPane, { visible: true })
    await waitFor(() => expect(tabs()).toHaveLength(1))
    expect(tabs()[0].textContent).toContain('app')
    expect(tabs()[0].textContent).not.toContain('main')
    expect(tabs()[0].textContent).not.toContain('·')
  })

  it('the plus button opens straight into the primary folder when it is the only choice', async () => {
    render(TerminalPane, { visible: true })
    await waitFor(() => expect(tabs()).toHaveLength(1))
    await fireEvent.click(screen.getByLabelText('Nuovo terminale'))
    await waitFor(() => expect(tabs()).toHaveLength(2))
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('reorders tabs by drag and drop', async () => {
    terminals.open('/Users/dev/app/api')
    terminals.open('/Users/dev/app/web')
    render(TerminalPane, { visible: true })
    await waitFor(() => expect(tabs()).toHaveLength(2))
    const [a, b] = tabs()
    const rect = (left: number, width: number) => () => ({ left, width, right: left + width, top: 0, bottom: 20, height: 20, x: left, y: 0, toJSON() {} }) as DOMRect
    a.getBoundingClientRect = rect(0, 100)
    b.getBoundingClientRect = rect(100, 100)
    ;[a, b].forEach((t, i) => Object.defineProperties(t, { offsetLeft: { value: i * 100 }, offsetWidth: { value: 100 } }))
    screen.getByRole('tablist').getBoundingClientRect = rect(0, 300)
    await fireEvent.pointerDown(a, { button: 0, clientX: 50, clientY: 5 })
    await fireEvent.pointerMove(window, { clientX: 280, clientY: 5 }) // anche nello spazio vuoto dopo l'ultima
    await fireEvent.pointerUp(window, { clientX: 280, clientY: 5 })
    await waitFor(() => expect(tabs().map((t) => t.textContent)).toEqual([expect.stringContaining('web'), expect.stringContaining('api')]))
  })

  it('keeps serving later requests after one tab fails to open', async () => {
    ctl.failTerm = true
    terminals.open('/Users/dev/app/api')
    render(TerminalPane, { visible: true })
    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy())
    terminals.open('/Users/dev/app/web')
    await waitFor(() => expect(tabs()).toHaveLength(1))
    expect(vi.mocked(ipc.ptySpawn).mock.calls.map((c) => c[0])).toEqual(['/Users/dev/app/web'])
  })

  it('kills the PTY when the tab is closed while the shell is still starting', async () => {
    let resolve!: (v: { id: number; shell: string }) => void
    vi.mocked(ipc.ptySpawn).mockImplementationOnce(() => new Promise((r) => (resolve = r)))
    vi.mocked(ipc.ptyKill).mockClear()
    render(TerminalPane, { visible: true })
    await waitFor(() => expect(tabs()).toHaveLength(1))
    await waitFor(() => expect(ipc.ptySpawn).toHaveBeenCalled())
    ctl.writes.length = 0
    await fireEvent.click(screen.getByLabelText(/^Chiudi/))
    await waitFor(() => expect(tabs()).toHaveLength(0))
    resolve({ id: 42, shell: 'zsh' })
    await waitFor(() => expect(ipc.ptyKill).toHaveBeenCalledWith(42))
    expect(ctl.writes).toEqual([])
  })

  it('closing the last terminal hides the panel instead of opening a new one', async () => {
    terminals.visible = true
    render(TerminalPane, { visible: true })
    await waitFor(() => expect(tabs()).toHaveLength(1))
    await waitFor(() => expect(ipc.ptySpawn).toHaveBeenCalledTimes(1))
    await fireEvent.click(screen.getByLabelText(/^Chiudi/))
    await waitFor(() => expect(tabs()).toHaveLength(0))
    expect(terminals.visible).toBe(false)
    expect(ipc.ptySpawn).toHaveBeenCalledTimes(1)
  })

  it('closing one of two terminals keeps the panel open on the other', async () => {
    terminals.open('/Users/dev/app/api')
    terminals.open('/Users/dev/app/web')
    render(TerminalPane, { visible: true })
    await waitFor(() => expect(tabs()).toHaveLength(2))
    await fireEvent.click(screen.getAllByLabelText(/^Chiudi/)[0])
    await waitFor(() => expect(tabs()).toHaveLength(1))
    expect(terminals.visible).toBe(true)
  })
})

describe('TerminalPane: ricerca con ⌘F', () => {
  beforeEach(() => {
    ctl.search = []
    ctl.cleared = 0
    window.addEventListener('keydown', onFindKey)
  })
  afterEach(() => window.removeEventListener('keydown', onFindKey))

  const cmdF = (el: Element) => el.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', code: 'KeyF', metaKey: true, bubbles: true, cancelable: true }))

  async function openFind() {
    render(TerminalPane, { visible: true })
    await waitFor(() => expect(tabs()).toHaveLength(1))
    await waitFor(() => expect(ctl.search).toHaveLength(1))
    tabs()[0].focus()
    cmdF(tabs()[0])
    return (await screen.findByRole('searchbox', { name: 'Cerca' })) as HTMLInputElement
  }

  it('⌘F nel terminale apre la barra e cerca nella scheda attiva mentre si scrive', async () => {
    const input = await openFind()
    await fireEvent.input(input, { target: { value: 'error' } })
    const s = ctl.search[0]
    expect(s.findNext).toHaveBeenLastCalledWith('error', expect.objectContaining({ incremental: true, caseSensitive: false, decorations: expect.any(Object) }))
    s.emit({ resultIndex: 1, resultCount: 5 })
    await waitFor(() => expect(screen.getByTestId('find-count').textContent).toBe('2 di 5'))
  })

  it('Invio = successiva, ⇧Invio = precedente', async () => {
    const input = await openFind()
    await fireEvent.input(input, { target: { value: 'x' } })
    const s = ctl.search[0]
    await fireEvent.keyDown(input, { key: 'Enter' })
    expect(s.findNext).toHaveBeenLastCalledWith('x', expect.objectContaining({ incremental: false }))
    await fireEvent.keyDown(input, { key: 'Enter', shiftKey: true })
    expect(s.findPrevious).toHaveBeenLastCalledWith('x', expect.objectContaining({ caseSensitive: false }))
  })

  it('Esc chiude la barra e toglie le evidenziazioni', async () => {
    const input = await openFind()
    await fireEvent.input(input, { target: { value: 'x' } })
    await fireEvent.keyDown(input, { key: 'Escape' })
    expect(ctl.search[0].clearDecorations).toHaveBeenCalled()
    expect(screen.queryByRole('searchbox', { name: 'Cerca' })).toBeNull()
    expect(ctl.cleared).toBe(1) // la selezione dell'occorrenza non resta per ⌘C
  })

  it('testo vuoto: niente ricerca, evidenziazioni tolte', async () => {
    const input = await openFind()
    await fireEvent.input(input, { target: { value: 'x' } })
    await fireEvent.input(input, { target: { value: '' } })
    expect(ctl.search[0].findNext).toHaveBeenCalledTimes(1)
    expect(ctl.search[0].clearDecorations).toHaveBeenCalled()
  })
})
