// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/svelte'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const ipc = vi.hoisted(() => ({
  gitBranches: vi.fn(async (repo: string) =>
    repo.endsWith('api')
      ? [{ name: 'develop', remote: false, current: true, upstream: null }, { name: 'main', remote: false, current: false, upstream: null }]
      : [{ name: 'main', remote: false, current: true, upstream: null }, { name: 'feature/login', remote: false, current: false, upstream: null }, { name: 'origin/HEAD', remote: true, current: false, upstream: null }]),
  gitCheckout: vi.fn(async () => {}),
  projectBranch: vi.fn(async () => null),
  gitRepos: vi.fn(async () => ['/Users/dev/w/api', '/Users/dev/w/web']),
  gitStatus: vi.fn(async (repo: string) => ({ root: repo, branch: repo.endsWith('api') ? 'develop' : 'main', upstream: null, ahead: 0, behind: 0, detached: false, merging: false, entries: [], truncated: false })),
}))
vi.mock('../../lib/ipc', () => ipc)
vi.mock('../../lib/events', () => ({ listenProject: vi.fn(async () => () => {}) }))

import RepoBranches from './RepoBranches.svelte'
import { git } from '../../lib/stores/git.svelte'
import { projectStore } from '../../lib/stores/project.svelte'

const st = (repo: string, branch: string, ahead = 0) => ({ root: repo, branch, upstream: null, ahead, behind: 0, detached: false, merging: false, entries: [], truncated: false })

beforeEach(() => {
  projectStore.project = { id: 'p', name: 'w', folders: ['/Users/dev/w'] }
  git.repos = ['/Users/dev/w/api', '/Users/dev/w/web']
  git.status = { '/Users/dev/w/api': st('/Users/dev/w/api', 'develop', 2), '/Users/dev/w/web': st('/Users/dev/w/web', 'main') }
  git.reposOpen = true
})
afterEach(() => {
  cleanup()
  git.reposOpen = false
  git.closePicker()
  vi.clearAllMocks()
})

const row = (name: string) => screen.getByRole('button', { name: new RegExp(`^${name}:`) })

it('una riga per repository, con nome e branch attuale', () => {
  render(RepoBranches)
  expect(screen.getByRole('dialog', { name: 'Repository' })).toBeTruthy()
  expect(row('api').textContent).toContain('develop')
  expect(row('web').textContent).toContain('main')
  expect(row('api').textContent).toContain('2')
})

it('il clic su un repository apre i suoi branch; sceglierne uno fa il checkout solo lì e il menu resta aperto', async () => {
  render(RepoBranches)
  await fireEvent.click(row('web'))
  const list = await screen.findByRole('list', { name: 'Branch di web' })
  const items = within(list).getAllByRole('button').map((b) => b.textContent?.trim())
  expect(items).toEqual(['main', 'feature/login', 'Nuovo branch…'])
  await fireEvent.click(within(list).getByRole('button', { name: /feature\/login/ }))
  await waitFor(() => expect(ipc.gitCheckout).toHaveBeenCalledWith('/Users/dev/w/web', 'feature/login'))
  expect(ipc.gitCheckout).toHaveBeenCalledTimes(1)
  expect(git.reposOpen).toBe(true)
})

it('il branch attuale non fa nulla', async () => {
  render(RepoBranches)
  await fireEvent.click(row('api'))
  const list = await screen.findByRole('list', { name: 'Branch di api' })
  await fireEvent.click(within(list).getByRole('button', { name: /develop/ }))
  expect(ipc.gitCheckout).not.toHaveBeenCalled()
})

it('la ricerca filtra i branch di tutti i repository e apre quelli che hanno risultati', async () => {
  render(RepoBranches)
  await fireEvent.input(screen.getByRole('textbox', { name: 'Cerca repository o branch' }), { target: { value: 'login' } })
  const list = await screen.findByRole('list', { name: 'Branch di web' })
  expect(within(list).getByRole('button', { name: /feature\/login/ })).toBeTruthy()
  expect(screen.queryByRole('button', { name: /^api:/ })).toBeNull()
})

it('Nuovo branch… apre la creazione per quel repository e chiude il menu', async () => {
  render(RepoBranches)
  await fireEvent.click(row('api'))
  const list = await screen.findByRole('list', { name: 'Branch di api' })
  await fireEvent.click(within(list).getByRole('button', { name: 'Nuovo branch…' }))
  expect(git.picker).toEqual({ repo: '/Users/dev/w/api', mode: 'create' })
  expect(git.reposOpen).toBe(false)
})

it('Esc chiude il menu', async () => {
  render(RepoBranches)
  await fireEvent.keyDown(screen.getByRole('dialog', { name: 'Repository' }), { key: 'Escape' })
  expect(git.reposOpen).toBe(false)
})

it('cercando il nome di un repository e aprendolo si vedono tutti i suoi branch', async () => {
  render(RepoBranches)
  await fireEvent.input(screen.getByRole('textbox', { name: 'Cerca repository o branch' }), { target: { value: 'api' } })
  await fireEvent.click(row('api'))
  const list = await screen.findByRole('list', { name: 'Branch di api' })
  await waitFor(() => expect(within(list).getAllByRole('button').map((b) => b.textContent?.trim())).toEqual(['develop', 'main', 'Nuovo branch…']))
})

it('un errore che c\'era già nel pannello Git non viene cancellato né mostrato nel menu', () => {
  git.error = 'push rifiutato'
  render(RepoBranches)
  expect(screen.queryByRole('alert')).toBeNull()
  expect(git.error).toBe('push rifiutato')
  git.error = null
})
