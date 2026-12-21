// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/svelte'
import { afterEach, expect, it, vi } from 'vitest'

vi.mock('../lib/stores/sidebar.svelte', () => ({ sidebar: { view: 'git' } }))
vi.mock('./FileTree.svelte', () => ({ default: () => {} }))
vi.mock('./SearchPanel.svelte', () => ({ default: () => {} }))
vi.mock('./ConvList.svelte', () => ({ default: () => {} }))
vi.mock('./ssh/SshPanel.svelte', () => ({ default: () => {} }))
vi.mock('./SettingsPanel.svelte', () => ({ default: () => {} }))
const dbLoaded = vi.hoisted(() => ({ n: 0 }))
vi.mock('./db/DbPanel.svelte', () => {
  dbLoaded.n++
  return { default: () => {} }
})
vi.mock('./git/GitPanel.svelte', () => {
  throw new Error('chunk mancante')
})

import SidebarView from './SidebarView.svelte'

afterEach(cleanup)

it('a Git view that fails to load shows a message instead of a blank sidebar', async () => {
  render(SidebarView)
  expect(await screen.findByText('Vista Git non caricata')).toBeTruthy()
})

it('the Database panel is not loaded until its view is shown', async () => {
  const { sidebar } = await import('../lib/stores/sidebar.svelte')
  render(SidebarView)
  expect(dbLoaded.n).toBe(0)
  sidebar.view = 'db'
  render(SidebarView)
  await vi.waitFor(() => expect(dbLoaded.n).toBe(1))
})

it('i limiti d\'utilizzo restano in fondo alla colonna qualunque vista sia aperta', async () => {
  const { sidebar } = await import('../lib/stores/sidebar.svelte')
  const { usage } = await import('../lib/stores/usage.svelte')
  usage.windows = [{ name: 'seven_day', utilization: 0.9, resetsAt: null, status: 'allowed' }]
  for (const view of ['files', 'search', 'db']) {
    sidebar.view = view as never
    render(SidebarView)
    expect(screen.getByRole('group', { name: 'Limiti di utilizzo' }).textContent).toContain('90%')
    cleanup()
  }
  usage.windows = []
})

it('ogni vista ha in alto il suo titolo, come le finestre strumenti di IntelliJ', async () => {
  const { sidebar } = await import('../lib/stores/sidebar.svelte')
  const titles = { files: 'Esplora', search: 'Cerca', git: 'Git', convs: 'Conversazioni', ssh: 'Server SSH', db: 'Database', settings: 'Impostazioni' } as const
  for (const [view, title] of Object.entries(titles)) {
    sidebar.view = view as typeof sidebar.view
    render(SidebarView)
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe(title)
    cleanup()
  }
})
