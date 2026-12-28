// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte'
import { afterEach, expect, it, vi } from 'vitest'

vi.mock('../lib/ipc', () => ({ convMarkViewed: vi.fn(async () => {}) }))
vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })

import ConvList from './ConvList.svelte'
import { conversations } from '../lib/stores/conversations.svelte'
import type { Conversation } from '../lib/types'

const mk = (sessionId: string, lastActivity: number, extra: Partial<Conversation> = {}): Conversation => ({
  sessionId, projectId: 'p', cwd: '/Users/dev/app', title: sessionId, prevTitle: null, titleChangedAt: null, titleLocked: false,
  summary: '', status: 'idle', owned: false, archived: false, lastActivity, turnCount: 1, model: null, permissionMode: 'default',
  contextUsedPct: null, maybeOpenElsewhere: false, ...extra,
})
const rows = () => [...document.querySelectorAll<HTMLElement>('[data-sort]')]
const order = () => rows().map((r) => r.dataset.sort)
const rect = (top: number, height: number) => () => ({ top, height, bottom: top + height, left: 0, right: 200, width: 200, x: 0, y: top, toJSON() {} }) as DOMRect

afterEach(() => {
  cleanup()
  conversations.all = []
  conversations.order = null
  conversations.showArchived = false
})

it('trascinando una conversazione l\'ordine resta quello scelto; "Ordine automatico" lo toglie', async () => {
  conversations.all = [mk('a', 3), mk('b', 2), mk('c', 1)]
  render(ConvList)
  expect(order()).toEqual(['a', 'b', 'c'])
  rows().forEach((r, i) => {
    r.getBoundingClientRect = rect(i * 108, 100)
    Object.defineProperties(r, { offsetTop: { value: i * 108 }, offsetHeight: { value: 100 } })
  })
  rows()[0].parentElement!.getBoundingClientRect = rect(0, 600)
  await fireEvent.pointerDown(rows()[2], { button: 0, clientX: 20, clientY: 250 })
  await fireEvent.pointerMove(window, { clientX: 20, clientY: 40 })
  await fireEvent.pointerUp(window, { clientX: 20, clientY: 40 })
  expect(order()).toEqual(['c', 'a', 'b'])
  // un cambio di stato non rimescola più
  conversations.upsert(mk('b', 99, { status: 'waiting' }))
  await new Promise((r) => setTimeout(r))
  expect(order()).toEqual(['c', 'a', 'b'])
  await fireEvent.contextMenu(rows()[0].querySelector('.conv')!)
  await fireEvent.click(screen.getByRole('menuitem', { name: 'Ordine automatico' }))
  expect(order()).toEqual(['b', 'a', 'c'])
})
