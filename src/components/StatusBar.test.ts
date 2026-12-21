// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('../lib/ipc', () => ({ projectBranch: vi.fn(async () => null) }))
vi.mock('../lib/events', () => ({ listenProject: vi.fn(async () => () => {}) }))

import StatusBar from './StatusBar.svelte'
import { editor, type Tab } from '../lib/stores/editor.svelte'
import { projectStore } from '../lib/stores/project.svelte'
import { git } from '../lib/stores/git.svelte'

const tab = (path: string, over: Partial<Tab> = {}): Tab => ({
  id: 1, key: `file:${path}`, path, name: path.split('/').pop()!, baseText: '', rev: 0, dirty: false, mtimeMs: null, error: null, prompt: false, diff: null, viewer: 'text', ...over,
})

beforeEach(() => {
  projectStore.project = { id: 'p', name: 'w', folders: ['/Users/dev/w'] }
})
afterEach(() => {
  cleanup()
  editor.tabs = []
  editor.active = null
  editor.cursor = null
  projectStore.branch = null
  projectStore.branchRepo = null
  vi.restoreAllMocks()
})

it('a sinistra il percorso del file aperto, a destra riga:colonna e branch', () => {
  editor.tabs = [tab('/Users/dev/w/web/src/login.ts')]
  editor.active = 'file:/Users/dev/w/web/src/login.ts'
  editor.cursor = { line: 12, col: 4 }
  projectStore.branch = 'feature/login'
  render(StatusBar)
  expect(screen.getByLabelText('Percorso del file').textContent?.split('›').map((s) => s.trim())).toEqual(['w', 'web', 'src', 'login.ts'])
  expect(screen.getByText('12:4')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Branch: feature/login' })).toBeTruthy()
})

it('senza file né cursore: solo il branch', () => {
  projectStore.branch = 'main'
  render(StatusBar)
  expect(screen.queryByLabelText('Percorso del file')).toBeNull()
  expect(screen.queryByText(/^\d+:\d+$/)).toBeNull()
  expect(screen.getByRole('button', { name: 'Branch: main' })).toBeTruthy()
})

it('il clic sul branch apre il widget branch per il repository del file', async () => {
  const spy = vi.spyOn(git, 'openBranchWidget').mockResolvedValue()
  projectStore.branch = 'main'
  projectStore.branchRepo = '/Users/dev/w/web'
  render(StatusBar)
  await fireEvent.click(screen.getByRole('button', { name: 'Branch: main' }))
  expect(spy).toHaveBeenCalledWith('/Users/dev/w/web')
})
