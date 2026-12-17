// @vitest-environment jsdom
import { cleanup, createEvent, fireEvent, render, screen, waitFor } from '@testing-library/svelte'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../lib/events', () => ({ listenSshState: vi.fn(async () => () => {}), listenProject: vi.fn(async () => () => {}) }))
vi.mock('../../lib/ipc', () => ({
  sshList: vi.fn(async (_id: string, dir: string) => ({
    entries:
      dir === '/home/dev'
        ? [
            { name: 'src', path: '/home/dev/src', isDir: true, isLink: false },
            { name: 'a.ts', path: '/home/dev/a.ts', isDir: false, isLink: false },
          ]
        : [],
    truncated: false,
  })),
  sshUpload: vi.fn(async () => 't1'),
  sshWrite: vi.fn(),
  sshMkdir: vi.fn(),
  sshRename: vi.fn(),
  sshDelete: vi.fn(),
  sshDownload: vi.fn(),
  sshClipboardWrite: vi.fn(async () => {}),
  sshClipboardState: vi.fn(async () => ({ serverId: null, paths: [], cut: false, files: false })),
  sshPaste: vi.fn(async () => ({ items: [], error: null })),
  sshDuplicate: vi.fn(async () => ({ items: [], error: null })),
  editKeysClaim: vi.fn(async () => {}),
  asFsError: (e: unknown) => (e && typeof e === 'object' && 'code' in e ? e : { code: 'io', message: String(e) }),
}))
vi.mock('../../lib/stores/project.svelte', () => ({ projectStore: { project: { id: 'p1', folders: ['/Users/dev/app'] } } }))
const editorMock = vi.hoisted(() => ({ openRemote: vi.fn(), repathRemote: vi.fn(), markRemoteRemoved: vi.fn() }))
vi.mock('../../lib/stores/editor.svelte', () => ({ editor: editorMock }))

const termMock = vi.hoisted(() => ({ openRemote: vi.fn() }))
vi.mock('../../lib/stores/terminals.svelte', () => ({ terminals: termMock }))

import * as ipc from '../../lib/ipc'
import RemoteTree from './RemoteTree.svelte'

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('RemoteTree', () => {
  it('opens a remote terminal in the folder, or in the parent of a file', async () => {
    render(RemoteTree, { serverId: 's1', root: '/home/dev' })
    const dir = (await screen.findByText('src')).closest('[role="treeitem"]')!
    await fireEvent.contextMenu(dir)
    await fireEvent.click(await screen.findByText('Apri terminale qui'))
    expect(termMock.openRemote).toHaveBeenLastCalledWith('s1', '/home/dev/src')
    await fireEvent.contextMenu(screen.getByText('a.ts').closest('[role="treeitem"]')!)
    await fireEvent.click(await screen.findByText('Apri terminale qui'))
    expect(termMock.openRemote).toHaveBeenLastCalledWith('s1', '/home/dev')
  })

  it('opens a file in the editor on double click, not a folder', async () => {
    render(RemoteTree, { serverId: 's1', root: '/home/dev' })
    const file = (await screen.findByText('a.ts')).closest('[role="treeitem"]')!
    await fireEvent.dblClick(file)
    expect(editorMock.openRemote).toHaveBeenCalledWith('s1', '/home/dev/a.ts')
    await fireEvent.dblClick(screen.getByText('src').closest('[role="treeitem"]')!)
    expect(editorMock.openRemote).toHaveBeenCalledTimes(1)
  })

  it('uploads local paths dropped on a remote folder', async () => {
    render(RemoteTree, { serverId: 's1', root: '/home/dev' })
    const dir = (await screen.findByText('src')).closest('[role="treeitem"]')!
    const drop = createEvent.drop(dir)
    Object.defineProperty(drop, 'dataTransfer', { value: { getData: (t: string) => (t === 'application/x-codeart-local' ? JSON.stringify(['/Users/dev/app/x.ts']) : '') } })
    await fireEvent(dir, drop)
    await waitFor(() => expect(ipc.sshUpload).toHaveBeenCalledWith('s1', ['/Users/dev/app/x.ts'], '/home/dev/src'))
  })

  const dropRemote = async (el: Element, path: string) => {
    const drop = createEvent.drop(el)
    Object.defineProperty(drop, 'dataTransfer', {
      value: { getData: (t: string) => (t === 'application/x-codeart-remote' ? JSON.stringify({ serverId: 's1', path }) : '') },
    })
    await fireEvent(el, drop)
  }

  it('moving a file onto a folder renames it on the server and repaths its open tabs', async () => {
    render(RemoteTree, { serverId: 's1', root: '/home/dev' })
    const dir = (await screen.findByText('src')).closest('[role="treeitem"]')!
    await dropRemote(dir, '/home/dev/a.ts')
    await waitFor(() => expect(ipc.sshRename).toHaveBeenCalledWith('s1', '/home/dev/a.ts', '/home/dev/src/a.ts'))
    await waitFor(() => expect(editorMock.repathRemote).toHaveBeenCalledWith('s1', '/home/dev/a.ts', '/home/dev/src/a.ts'))
  })

  it('a failed move leaves the tabs alone', async () => {
    vi.mocked(ipc.sshRename).mockRejectedValueOnce({ code: 'io', message: 'esiste già' })
    render(RemoteTree, { serverId: 's1', root: '/home/dev' })
    const dir = (await screen.findByText('src')).closest('[role="treeitem"]')!
    await dropRemote(dir, '/home/dev/a.ts')
    await waitFor(() => expect(ipc.sshRename).toHaveBeenCalled())
    await screen.findByText(/esiste già/)
    expect(editorMock.repathRemote).not.toHaveBeenCalled()
  })

  it('dropping a child of the root onto the root is not a self-rename', async () => {
    render(RemoteTree, { serverId: 's1', root: '/home/dev' })
    await screen.findByText('a.ts')
    const rootRow = screen.getAllByRole('treeitem')[0]
    await dropRemote(rootRow, '/home/dev/a.ts')
    await dropRemote(rootRow, '/home/dev')
    expect(ipc.sshRename).not.toHaveBeenCalled()
  })

  it('renaming from the menu repaths open tabs; deleting marks them removed', async () => {
    render(RemoteTree, { serverId: 's1', root: '/home/dev' })
    const file = (await screen.findByText('a.ts')).closest('[role="treeitem"]')!
    await fireEvent.contextMenu(file)
    await fireEvent.click(await screen.findByText('Rinomina'))
    const input = screen.getByLabelText('Nome') as HTMLInputElement
    await fireEvent.input(input, { target: { value: 'b.ts' } })
    await fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => expect(editorMock.repathRemote).toHaveBeenCalledWith('s1', '/home/dev/a.ts', '/home/dev/b.ts'))
    await fireEvent.contextMenu(screen.getByText('a.ts').closest('[role="treeitem"]')!)
    await fireEvent.click(await screen.findByText('Elimina'))
    await waitFor(() => expect(editorMock.markRemoteRemoved).toHaveBeenCalledWith('s1', '/home/dev/a.ts'))
  })
})

describe('RemoteTree: operazioni come nell\'albero del progetto', () => {
  const row = async (name: string) => (await screen.findByText(name)).closest('[role="treeitem"]') as HTMLElement
  const key = (el: HTMLElement, init: KeyboardEventInit) => fireEvent.keyDown(el, init)

  it('⌘clic seleziona più righe; «Copia» le mette negli appunti remoti', async () => {
    render(RemoteTree, { serverId: 's1', root: '/home/dev' })
    const src = await row('src')
    await fireEvent.click(src)
    await fireEvent.click(await row('a.ts'), { metaKey: true })
    expect(src.getAttribute('aria-selected')).toBe('true')
    await fireEvent.contextMenu(await row('a.ts'))
    await fireEvent.click(await screen.findByText('Copia'))
    expect(ipc.sshClipboardWrite).toHaveBeenCalledWith('s1', ['/home/dev/src', '/home/dev/a.ts'], false)
  })

  it('⌘X taglia la riga con il fuoco e la sbiadisce', async () => {
    vi.mocked(ipc.sshClipboardState).mockResolvedValue({ serverId: 's1', paths: ['/home/dev/a.ts'], cut: true, files: false })
    render(RemoteTree, { serverId: 's1', root: '/home/dev' })
    const a = await row('a.ts')
    a.focus()
    await key(a, { key: 'x', code: 'KeyX', metaKey: true })
    expect(ipc.sshClipboardWrite).toHaveBeenCalledWith('s1', ['/home/dev/a.ts'], true)
    await waitFor(() => expect(a.classList.contains('cut')).toBe(true))
    vi.mocked(ipc.sshClipboardState).mockResolvedValue({ serverId: null, paths: [], cut: false, files: false })
  })

  it('⌘V incolla nella cartella (o in quella del file) e seleziona ciò che è arrivato', async () => {
    vi.mocked(ipc.sshPaste).mockResolvedValueOnce({ items: [{ from: '/x/b.ts', to: '/home/dev/src/b.ts', moved: false }], error: null })
    render(RemoteTree, { serverId: 's1', root: '/home/dev' })
    const src = await row('src')
    src.focus()
    await key(src, { key: 'v', code: 'KeyV', metaKey: true })
    expect(ipc.sshPaste).toHaveBeenCalledWith('s1', '/home/dev/src')
    await waitFor(() => expect(ipc.sshList).toHaveBeenCalledWith('s1', '/home/dev/src'))
    const a = await row('a.ts')
    a.focus()
    await key(a, { key: 'v', code: 'KeyV', metaKey: true })
    expect(ipc.sshPaste).toHaveBeenLastCalledWith('s1', '/home/dev')
  })

  it('⌘D duplica, ⌥⌘C copia il percorso, F2 rinomina', async () => {
    const write = vi.fn(async () => {})
    Object.assign(navigator, { clipboard: { writeText: write } })
    render(RemoteTree, { serverId: 's1', root: '/home/dev' })
    const a = await row('a.ts')
    a.focus()
    await key(a, { key: 'd', code: 'KeyD', metaKey: true })
    expect(ipc.sshDuplicate).toHaveBeenCalledWith('s1', ['/home/dev/a.ts'])
    await key(a, { key: 'ç', code: 'KeyC', metaKey: true, altKey: true })
    expect(write).toHaveBeenCalledWith('/home/dev/a.ts')
    await key(a, { key: 'F2' })
    expect((screen.getByLabelText('Nome') as HTMLInputElement).value).toBe('a.ts')
  })

  it('⌘⌫ elimina tutta la selezione con una sola richiesta (la conferma è del core)', async () => {
    render(RemoteTree, { serverId: 's1', root: '/home/dev' })
    await fireEvent.click(await row('src'))
    const a = await row('a.ts')
    await fireEvent.click(a, { shiftKey: true })
    a.focus()
    await key(a, { key: 'Backspace', metaKey: true })
    expect(ipc.sshDelete).toHaveBeenCalledTimes(1)
    expect(ipc.sshDelete).toHaveBeenCalledWith('s1', ['/home/dev/src', '/home/dev/a.ts'])
    await waitFor(() => expect(editorMock.markRemoteRemoved).toHaveBeenCalledTimes(2))
  })

  it('la radice non si taglia né si elimina; «Incolla» è spento se non c\'è niente da incollare', async () => {
    render(RemoteTree, { serverId: 's1', root: '/home/dev' })
    await fireEvent.contextMenu(await row('/home/dev'))
    expect(screen.queryByText('Taglia')).toBeNull()
    expect(screen.queryByText('Elimina')).toBeNull()
    await waitFor(() => expect(screen.getByText('Incolla').closest('button')!.getAttribute('aria-disabled')).toBe('true'))
  })

  it('con il fuoco su una riga chiede al core ⌘C ⌘X ⌘V (il menu «Modifica» li prenderebbe)', async () => {
    render(RemoteTree, { serverId: 's1', root: '/home/dev' })
    const a = await row('a.ts')
    await fireEvent.focusIn(a)
    await waitFor(() => expect(ipc.editKeysClaim).toHaveBeenLastCalledWith(true))
    await fireEvent.focusOut(a, { relatedTarget: null })
    await waitFor(() => expect(ipc.editKeysClaim).toHaveBeenLastCalledWith(false))
  })

  it('un trasferimento finito rilegge le cartelle una volta; aprire una cartella dopo non rilegge tutto', async () => {
    const { ssh } = await import('../../lib/stores/ssh.svelte')
    render(RemoteTree, { serverId: 's1', root: '/home/dev' })
    await row('src')
    vi.mocked(ipc.sshList).mockClear()
    ssh.reloadDir = { serverId: 's1', dir: '/home/dev', n: 1 }
    await waitFor(() => expect(ipc.sshList).toHaveBeenCalledTimes(1))
    vi.mocked(ipc.sshList).mockClear()
    await fireEvent.click(await row('src'))
    await waitFor(() => expect(ipc.sshList).toHaveBeenCalledWith('s1', '/home/dev/src'))
    await new Promise((r) => setTimeout(r, 20))
    expect(ipc.sshList).toHaveBeenCalledTimes(1)
    ssh.reloadDir = null
  })

  it('con la connessione caduta non prende ⌘C ⌘X ⌘V', async () => {
    render(RemoteTree, { serverId: 's1', root: '/home/dev', disabled: true })
    const a = await row('a.ts')
    await fireEvent.focusIn(a)
    await new Promise((r) => setTimeout(r, 10))
    expect(ipc.editKeysClaim).not.toHaveBeenCalledWith(true)
  })
})
