// @vitest-environment jsdom
import { cleanup, createEvent, fireEvent, render, screen, waitFor } from '@testing-library/svelte'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const R = '/Users/dev/app'
const disk = vi.hoisted(() => ({ files: {} as Record<string, { name: string; path: string; isDir: boolean; ignored: boolean }[]> }))
vi.mock('../lib/events', () => ({ listenProject: vi.fn(async () => () => {}) }))
vi.mock('../lib/ipc', () => ({
  fsList: vi.fn(async (dir: string) => disk.files[dir] ?? []),
  fsCreate: vi.fn(async () => {}),
  fsRename: vi.fn(async () => {}),
  fsTrash: vi.fn(async () => {}),
  fsDuplicate: vi.fn(async () => ({ items: [], error: null })),
  fsPaste: vi.fn(async () => ({ items: [], error: null })),
  fsClipboardWrite: vi.fn(async () => {}),
  fsClipboardState: vi.fn(async () => ({ files: false, cut: [] as string[] })),
  fsReveal: vi.fn(async () => {}),
  editKeysClaim: vi.fn(async () => {}),
  asFsError: (e: unknown) => ({ code: 'io', message: String(e) }),
}))
const project = vi.hoisted(() => ({ project: { id: 'p1', name: 'app', folders: ['/Users/dev/app'] }, untrusted: [] as string[] }))
vi.mock('../lib/stores/project.svelte', () => ({ projectStore: project }))
vi.mock('../lib/stores/terminals.svelte', () => ({ terminals: { open: vi.fn() } }))
vi.mock('../lib/stores/ssh.svelte', () => ({ ssh: { track: () => {} } }))
const editor = vi.hoisted(() => ({ active: null, open: vi.fn(), repath: vi.fn(), closeUnder: vi.fn() }))
vi.mock('../lib/stores/editor.svelte', () => ({ editor }))
const git = vi.hoisted(() => ({ status: {} as Record<string, unknown>, busy: null, error: null as string | null, ensure: vi.fn(async () => {}), refresh: vi.fn(async () => {}), revert: vi.fn(async () => true as boolean | undefined), openDiff: vi.fn() }))
vi.mock('../lib/stores/git.svelte', () => ({ git }))
const writeText = vi.fn(async (_: string) => {})

vi.mock('../lib/stores/browser.svelte', () => ({ browser: {} }))
vi.mock('../lib/palette/state.svelte', () => ({ palette: {} }))

import * as ipc from '../lib/ipc'
import { runMenuKey } from '../lib/menukeys'
import FileTree from './FileTree.svelte'

const e = (path: string, isDir = false) => ({ name: path.split('/').pop()!, path: `${R}/${path}`, isDir, ignored: false })
// non `getByText`: il tooltip condiviso può mostrare lo stesso nome
const row = (name: string) => [...document.querySelectorAll<HTMLElement>('[role="treeitem"]')].find((r) => r.querySelector('.name')?.textContent === name)!
const selected = () => [...document.querySelectorAll('[role="treeitem"][aria-selected="true"]')].map((r) => r.querySelector('.name')!.textContent)
const key = (k: string, over: object = {}) => fireEvent.keyDown(document.activeElement!, { key: k, code: k.length === 1 ? `Key${k.toUpperCase()}` : k, ...over })
const item = (name: string | RegExp) => screen.getByRole('menuitem', { name })
async function show() {
  render(FileTree)
  await waitFor(() => expect(row('c.ts')).toBeTruthy())
}

beforeEach(() => {
  disk.files = { [R]: [e('src', true), e('a.ts'), e('b.ts'), e('c.ts')], [`${R}/src`]: [e('src/d.ts')] }
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
})
afterEach(() => {
  cleanup()
  project.untrusted = []
  git.status = {}
  git.error = null
  vi.clearAllMocks()
})

describe('FileTree: selezione', () => {
  it('clic apre e seleziona, ⌘-clic aggiunge e toglie, ⇧-clic prende l\'intervallo senza aprire', async () => {
    await show()
    await fireEvent.click(row('a.ts'))
    expect(editor.open).toHaveBeenCalledTimes(1)
    await fireEvent.click(row('c.ts'), { metaKey: true })
    expect(selected()).toEqual(['a.ts', 'c.ts'])
    await fireEvent.click(row('c.ts'), { metaKey: true })
    expect(selected()).toEqual(['a.ts'])
    await fireEvent.click(row('a.ts'))
    await fireEvent.click(row('c.ts'), { shiftKey: true })
    expect(selected()).toEqual(['a.ts', 'b.ts', 'c.ts'])
    expect(editor.open).toHaveBeenCalledTimes(2)
  })

  it('le frecce muovono, aprono e chiudono; ⇧ estende; Invio apre', async () => {
    await show()
    row('app').focus()
    await key('ArrowDown')
    expect(selected()).toEqual(['src'])
    await key('ArrowRight')
    await waitFor(() => expect(row('d.ts')).toBeTruthy())
    await key('ArrowRight')
    expect(selected()).toEqual(['d.ts'])
    await key('ArrowLeft')
    expect(selected()).toEqual(['src'])
    await key('ArrowLeft')
    expect(row('d.ts')).toBeUndefined()
    await key('ArrowDown')
    await key('ArrowDown', { shiftKey: true })
    expect(selected()).toEqual(['a.ts', 'b.ts'])
    expect(document.activeElement).toBe(row('b.ts'))
    await key('Enter')
    expect(editor.open).toHaveBeenCalledWith(`${R}/b.ts`)
  })
})

describe('FileTree: taglia, copia, incolla, duplica', () => {
  it('⌘C e ⌘V: copia la selezione e incolla nella cartella del file', async () => {
    await show()
    await fireEvent.click(row('a.ts'))
    await fireEvent.click(row('b.ts'), { metaKey: true })
    row('b.ts').focus()
    await key('c', { metaKey: true })
    expect(ipc.fsClipboardWrite).toHaveBeenCalledWith([`${R}/a.ts`, `${R}/b.ts`], false)
    vi.mocked(ipc.fsPaste).mockImplementationOnce(async () => {
      disk.files[R].push(e('a copia.ts'))
      return { items: [{ from: `${R}/a.ts`, to: `${R}/a copia.ts`, moved: false }], error: null }
    })
    await key('v', { metaKey: true })
    expect(ipc.fsPaste).toHaveBeenCalledWith(R)
    await waitFor(() => expect(selected()).toEqual(['a copia.ts']))
    expect(editor.repath).not.toHaveBeenCalled()
  })

  it('⌘X sbiadisce i file; dopo «Incolla» le schede seguono il file', async () => {
    await show()
    await fireEvent.click(row('a.ts'))
    row('a.ts').focus()
    vi.mocked(ipc.fsClipboardState).mockResolvedValue({ files: true, cut: [`${R}/a.ts`] })
    await key('x', { metaKey: true })
    expect(ipc.fsClipboardWrite).toHaveBeenCalledWith([`${R}/a.ts`], true)
    await waitFor(() => expect(row('a.ts').classList.contains('cut')).toBe(true))
    await fireEvent.contextMenu(row('src'))
    await waitFor(() => expect(item(/^Incolla/).getAttribute('aria-disabled')).toBe('false'))
    vi.mocked(ipc.fsPaste).mockResolvedValueOnce({ items: [{ from: `${R}/a.ts`, to: `${R}/src/a.ts`, moved: true }], error: '«b.ts»: già in uso' })
    vi.mocked(ipc.fsClipboardState).mockResolvedValue({ files: false, cut: [] })
    await fireEvent.click(item(/^Incolla/))
    await waitFor(() => expect(editor.repath).toHaveBeenCalledWith(`${R}/a.ts`, `${R}/src/a.ts`))
    expect(ipc.fsPaste).toHaveBeenCalledWith(`${R}/src`)
    await waitFor(() => screen.getByText('«b.ts»: già in uso'))
  })

  it('elementi di un server negli appunti: «Incolla» avvia lo scaricamento e lo segue tra i trasferimenti', async () => {
    const { ssh } = await import('../lib/stores/ssh.svelte')
    const track = vi.spyOn(ssh, 'track').mockImplementation(() => {})
    await show()
    await fireEvent.click(row('src'))
    row('src').focus()
    vi.mocked(ipc.fsPaste).mockResolvedValueOnce({ items: [], error: null, transfer: 't7' })
    await key('v', { metaKey: true })
    await waitFor(() => expect(track).toHaveBeenCalledWith('t7', { serverId: '', dir: `${R}/src`, remote: false }))
    track.mockRestore()
  })

  it('le scorciatoie non scattano mentre si scrive un nome', async () => {
    await show()
    await fireEvent.click(row('a.ts'))
    row('a.ts').focus()
    await key('F2')
    const input = screen.getByDisplayValue('a.ts') as HTMLInputElement
    expect(input.value.slice(input.selectionStart!, input.selectionEnd!)).toBe('a')
    await fireEvent.keyDown(input, { key: 'c', code: 'KeyC', metaKey: true })
    await fireEvent.keyDown(input, { key: 'Backspace', metaKey: true })
    expect(ipc.fsClipboardWrite).not.toHaveBeenCalled()
    expect(ipc.fsTrash).not.toHaveBeenCalled()
  })

  it('⌘D duplica, ⌘⌫ cestina tutta la selezione, la cartella del progetto è esclusa', async () => {
    await show()
    row('app').focus()
    await fireEvent.click(row('app'), { metaKey: true })
    await key('d', { metaKey: true })
    await key('x', { metaKey: true })
    await key('Backspace', { metaKey: true })
    expect(ipc.fsDuplicate).not.toHaveBeenCalled()
    expect(ipc.fsClipboardWrite).not.toHaveBeenCalled()
    await fireEvent.click(row('a.ts'))
    await fireEvent.click(row('b.ts'), { shiftKey: true })
    row('b.ts').focus()
    await key('d', { metaKey: true })
    expect(ipc.fsDuplicate).toHaveBeenCalledWith([`${R}/a.ts`, `${R}/b.ts`])
    await key('Backspace', { metaKey: true })
    await waitFor(() => expect(vi.mocked(ipc.fsTrash).mock.calls).toEqual([[`${R}/a.ts`], [`${R}/b.ts`]]))
    expect(editor.closeUnder).toHaveBeenCalledTimes(2)
  })

  it('percorso assoluto e relativo, uno per riga; Finder', async () => {
    await show()
    await fireEvent.click(row('a.ts'))
    await fireEvent.click(row('b.ts'), { metaKey: true })
    row('b.ts').focus()
    await key('ç', { code: 'KeyC', metaKey: true, altKey: true })
    expect(writeText).toHaveBeenLastCalledWith(`${R}/a.ts\n${R}/b.ts`)
    await key('Ç', { code: 'KeyC', metaKey: true, altKey: true, shiftKey: true })
    expect(writeText).toHaveBeenLastCalledWith('a.ts\nb.ts')
    await fireEvent.contextMenu(row('b.ts'))
    await fireEvent.click(item('Mostra nel Finder'))
    expect(ipc.fsReveal).toHaveBeenCalledWith(`${R}/b.ts`)
  })

  it('il tasto destro fuori dalla selezione la sostituisce, dentro la mantiene', async () => {
    await show()
    await fireEvent.click(row('a.ts'))
    await fireEvent.click(row('b.ts'), { metaKey: true })
    await fireEvent.contextMenu(row('a.ts'))
    expect(selected()).toEqual(['a.ts', 'b.ts'])
    expect(screen.queryByRole('menuitem', { name: /^Rinomina/ })).toBeNull()
    await fireEvent.contextMenu(row('c.ts'))
    expect(selected()).toEqual(['c.ts'])
    expect(item(/^Rinomina/)).toBeTruthy()
  })
})

describe('FileTree: Git', () => {
  const entry = (path: string, over = {}) => ({ path, origPath: null, staged: null, unstaged: 'M', conflict: false, untracked: false, ...over })

  it('annulla le modifiche dei file selezionati e apre il confronto; spento senza modifiche', async () => {
    git.status = { [R]: { root: R, entries: [entry('a.ts'), entry('src/d.ts', { untracked: true, unstaged: null })] } }
    await show()
    await fireEvent.contextMenu(row('c.ts'))
    expect(item(/^Annulla modifiche/).getAttribute('aria-disabled')).toBe('true')
    await fireEvent.click(item(/^Annulla modifiche/))
    expect(git.revert).not.toHaveBeenCalled()
    await fireEvent.contextMenu(row('a.ts'))
    await fireEvent.click(item(/^Vedi modifiche/))
    expect(git.openDiff).toHaveBeenCalledWith(R, expect.objectContaining({ path: 'a.ts' }), false)
    await fireEvent.contextMenu(row('src'))
    await fireEvent.click(item(/^Annulla modifiche/))
    expect(git.revert).toHaveBeenCalledWith(R, ['src/d.ts'])
    // il file nuovo è nel Cestino: la sua scheda si chiude
    await waitFor(() => expect(editor.closeUnder).toHaveBeenCalledWith(`${R}/src/d.ts`))
  })

  it('un annullamento rifiutato si vede, e se l\'utente rinuncia non succede niente', async () => {
    git.status = { [R]: { root: R, entries: [entry('a.ts', { untracked: true, unstaged: null })] } }
    await show()
    git.revert.mockResolvedValueOnce(false)
    await fireEvent.contextMenu(row('a.ts'))
    await fireEvent.click(item(/^Annulla modifiche/))
    await Promise.resolve()
    expect(editor.closeUnder).not.toHaveBeenCalled()
    git.revert.mockImplementationOnce(async () => void (git.error = "Un'altra operazione git è in corso"))
    await fireEvent.contextMenu(row('a.ts'))
    await fireEvent.click(item(/^Annulla modifiche/))
    await waitFor(() => screen.getByText("Un'altra operazione git è in corso"))
  })
})

describe('FileTree: cartella non fidata', () => {
  it('copia sì, tutto ciò che modifica no', async () => {
    project.untrusted = [R]
    await show()
    await fireEvent.click(row('a.ts'))
    row('a.ts').focus()
    for (const [k, o] of [['x', { metaKey: true }], ['v', { metaKey: true }], ['d', { metaKey: true }], ['Backspace', { metaKey: true }], ['F2', {}]] as const) await key(k, o)
    expect(ipc.fsClipboardWrite).not.toHaveBeenCalled()
    for (const f of [ipc.fsPaste, ipc.fsDuplicate, ipc.fsTrash]) expect(f).not.toHaveBeenCalled()
    expect(document.querySelector('input')).toBeNull()
    await key('c', { metaKey: true })
    expect(ipc.fsClipboardWrite).toHaveBeenCalledWith([`${R}/a.ts`], false)
    expect(git.ensure).not.toHaveBeenCalled()
  })
})

describe('FileTree: trascinamento', () => {
  it('trascina tutta la selezione e la sposta nella cartella', async () => {
    await show()
    await fireEvent.click(row('a.ts'))
    await fireEvent.click(row('b.ts'), { metaKey: true })
    const data: Record<string, string> = {}
    const dataTransfer = { setData: (t: string, v: string) => (data[t] = v), getData: (t: string) => data[t] ?? '' }
    const start = createEvent.dragStart(row('b.ts'))
    Object.defineProperty(start, 'dataTransfer', { value: dataTransfer })
    await fireEvent(row('b.ts'), start)
    expect(JSON.parse(data['application/x-codeart-local'])).toEqual([`${R}/a.ts`, `${R}/b.ts`])
    const drop = createEvent.drop(row('src'))
    Object.defineProperty(drop, 'dataTransfer', { value: dataTransfer })
    await fireEvent(row('src'), drop)
    await waitFor(() => expect(vi.mocked(ipc.fsRename).mock.calls).toEqual([[`${R}/a.ts`, `${R}/src/a.ts`], [`${R}/b.ts`, `${R}/src/b.ts`]]))
    expect(editor.repath).toHaveBeenCalledTimes(2)
  })
})

describe('FileTree: tasti del menu «Modifica»', () => {
  it('li chiede al core solo con il fuoco sulle righe, e li riceve come tasti', async () => {
    await show()
    const claim = vi.mocked(ipc.editKeysClaim)
    row('a.ts').focus()
    expect(claim).toHaveBeenLastCalledWith(true)
    await key('F2')
    expect(claim).toHaveBeenLastCalledWith(false)
    await fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    await waitFor(() => expect(document.activeElement).toBe(row('a.ts')))
    expect(claim).toHaveBeenLastCalledWith(true)
    runMenuKey('edit-copy')
    await waitFor(() => expect(ipc.fsClipboardWrite).toHaveBeenCalledWith([`${R}/a.ts`], false))
    await fireEvent.blur(window)
    expect(claim).toHaveBeenLastCalledWith(false)
    await fireEvent.focus(window)
    expect(claim).toHaveBeenLastCalledWith(true)
    row('a.ts').blur()
    expect(claim).toHaveBeenLastCalledWith(false)
  })

  it('dopo ⌘⌫ il fuoco passa alla riga seguente', async () => {
    await show()
    await fireEvent.click(row('a.ts'))
    row('a.ts').focus()
    vi.mocked(ipc.fsTrash).mockImplementationOnce(async () => void (disk.files[R] = disk.files[R].filter((f) => f.name !== 'a.ts')))
    await key('Backspace', { metaKey: true })
    await waitFor(() => expect(document.activeElement).toBe(row('b.ts')))
    expect(selected()).toEqual(['b.ts'])
  })
})
