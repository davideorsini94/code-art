// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(async () => () => {}) }))
vi.mock('../lib/events', () => ({ listenProject: vi.fn(async () => () => {}) }))
vi.mock('../lib/ipc', () => ({
  projectRename: vi.fn(async () => Promise.reject('il nome non può essere vuoto')),
  gitRepos: vi.fn(async () => ['/Users/dev/demo']),
  gitStatus: vi.fn(async () => ({ root: '/Users/dev/demo', branch: 'main', upstream: null, ahead: 0, behind: 0, detached: false, merging: false, entries: [], truncated: false })),
  gitBranches: vi.fn(async () => [{ name: 'main', remote: false, current: true, upstream: null }]),
  projectPickAndOpen: vi.fn(async () => {}),
}))

import Titlebar from './Titlebar.svelte'
import { projectStore } from '../lib/stores/project.svelte'
import { git } from '../lib/stores/git.svelte'
import { resetTooltipForTests } from '../lib/tooltip'


/** Testo del tooltip di un elemento (passa il ritardo di comparsa con timer finti). */
function tipText(el: Element) {
  vi.useFakeTimers()
  el.dispatchEvent(new PointerEvent('pointerover', { bubbles: true }))
  vi.advanceTimersByTime(600)
  const text = document.getElementById('codeart-tooltip')?.textContent ?? null
  el.dispatchEvent(new PointerEvent('pointerout', { bubbles: true }))
  vi.useRealTimers()
  resetTooltipForTests()
  return text
}

afterEach(() => {
  cleanup()
  projectStore.project = null
})

describe('Titlebar', () => {
  it('no search button on the welcome window (no project)', () => {
    render(Titlebar)
    expect(screen.queryByRole('button', { name: 'Cerca' })).toBeNull()
    cleanup()
    projectStore.project = { id: 'p', name: 'demo', folders: ['/Users/dev/demo'] }
    render(Titlebar)
    expect(tipText(screen.getByRole('button', { name: 'Cerca' }))).toContain('⌘K')
  })

  it('widget progetto: iniziali, nome e un menu con rinomina, apri cartella e clona', async () => {
    projectStore.project = { id: 'p', name: 'code-art', folders: ['/Users/dev/demo'] }
    render(Titlebar)
    const w = screen.getByRole('button', { name: 'Progetto code-art' })
    expect(w.textContent).toContain('CA')
    await fireEvent.click(w)
    const items = screen.getAllByRole('menuitem').map((e) => e.textContent?.trim())
    expect(items).toEqual(['Rinomina progetto', 'Apri cartella…', 'Clona da GitHub…'])
    await fireEvent.click(screen.getByRole('menuitem', { name: 'Rinomina progetto' }))
    expect(screen.getByLabelText('Nome del progetto')).toBeTruthy()
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('doppio clic sul widget progetto (il primo clic ha già aperto il menu): rinomina', async () => {
    projectStore.project = { id: 'p', name: 'demo', folders: ['/Users/dev/demo'] }
    render(Titlebar)
    const w = screen.getByRole('button', { name: 'Progetto demo' })
    await fireEvent.click(w, { detail: 1 })
    await fireEvent.click(w, { detail: 2 })
    expect(screen.getByLabelText('Nome del progetto')).toBeTruthy()
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('Esc chiude il menu del progetto', async () => {
    projectStore.project = { id: 'p', name: 'demo', folders: ['/Users/dev/demo'] }
    render(Titlebar)
    await fireEvent.click(screen.getByRole('button', { name: 'Progetto demo' }))
    await fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('più repository su branch diversi: il widget dice quanti sono e apre il menu dei repository', async () => {
    projectStore.project = { id: 'p', name: 'demo', folders: ['/Users/dev/demo'] }
    projectStore.branch = 'main'
    const prev = { repos: git.repos, status: git.status }
    const st = (branch: string) => ({ root: '/r', branch, upstream: null, ahead: 0, behind: 0, detached: false, merging: false, entries: [], truncated: false })
    git.repos = ['/Users/dev/demo/api', '/Users/dev/demo/web']
    git.status = { '/Users/dev/demo/api': st('main'), '/Users/dev/demo/web': st('dev') }
    render(Titlebar)
    await fireEvent.click(screen.getByRole('button', { name: /2 repository/ }))
    expect(await screen.findByRole('dialog', { name: 'Repository' })).toBeTruthy()
    git.reposOpen = false
    git.repos = prev.repos
    git.status = prev.status
    projectStore.branch = null
  })

  it('a rejected rename shows the error and keeps the old name', async () => {
    projectStore.project = { id: 'p', name: 'demo', folders: ['/Users/dev/demo'] }
    render(Titlebar)
    await fireEvent.dblClick(screen.getByRole('button', { name: 'Progetto demo' }))
    const input = screen.getByLabelText('Nome del progetto')
    await fireEvent.input(input, { target: { value: 'nuovo' } })
    await fireEvent.keyDown(input, { key: 'Enter' })
    expect((await screen.findByRole('alert')).textContent).toContain('il nome non può essere vuoto')
    expect(screen.getByText('demo')).toBeTruthy()
  })

  it('the branch is a button with the "Cambia branch" tooltip', () => {
    projectStore.project = { id: 'p', name: 'demo', folders: ['/Users/dev/demo'] }
    projectStore.branch = 'main'
    render(Titlebar)
    const b = screen.getByRole('button', { name: /main/ })
    expect(tipText(b)).toBe('Cambia branch')
    projectStore.branch = null
  })

  it('the picker opens for the repository of the shown branch', async () => {
    projectStore.project = { id: 'p', name: 'demo', folders: ['/Users/dev/demo'] }
    projectStore.branch = 'main'
    projectStore.branchRepo = '/Users/dev/demo/api'
    render(Titlebar)
    await fireEvent.click(screen.getByRole('button', { name: /main/ }))
    await waitFor(() => expect(git.picker).toEqual({ repo: '/Users/dev/demo/api', mode: 'switch' }))
    git.closePicker()
    projectStore.branch = null
    projectStore.branchRepo = null
  })

  it('clicking the branch opens the branch picker, Escape closes it', async () => {
    projectStore.project = { id: 'p', name: 'demo', folders: ['/Users/dev/demo'] }
    projectStore.branch = 'main'
    render(Titlebar)
    await fireEvent.click(screen.getByRole('button', { name: /main/ }))
    const dlg = await screen.findByRole('dialog', { name: 'Branch' })
    expect(await screen.findByText('Crea branch da qui…')).toBeTruthy()
    await fireEvent.keyDown(dlg, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    projectStore.branch = null
  })
})
