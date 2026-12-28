// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../lib/ipc', () => ({ convMarkViewed: vi.fn(async () => {}), convStart: vi.fn(async () => 'n') }))

import ConvTabs from './ConvTabs.svelte'
import { conversations } from '../lib/stores/conversations.svelte'
import type { Conversation } from '../lib/types'

const mk = (sessionId: string, title: string, status: Conversation['status'] = 'idle'): Conversation => ({
  sessionId, projectId: 'p', cwd: '/Users/dev/app', title, prevTitle: null, titleChangedAt: null, titleLocked: false,
  summary: '', status, owned: false, archived: false, lastActivity: 1, turnCount: 1, model: null, permissionMode: 'default',
  contextUsedPct: null, maybeOpenElsewhere: false,
})

afterEach(() => {
  cleanup()
  conversations.all = []
  conversations.tabs = []
  conversations.activeId = null
})

describe('ConvTabs', () => {
  it('una scheda per conversazione aperta, attiva marcata, clic seleziona, il pulsante chiude', async () => {
    conversations.all = [mk('a', 'Fatture', 'waiting'), mk('b', 'Login'), mk('c', 'Non aperta')]
    conversations.tabs = ['a', 'b']
    conversations.activeId = 'a'
    render(ConvTabs)
    const tabs = screen.getAllByRole('tab')
    expect(tabs.map((t) => t.textContent?.trim())).toEqual(['Fatture', 'Login'])
    expect(tabs[0].getAttribute('aria-selected')).toBe('true')
    expect(screen.queryByText('Non aperta')).toBeNull()
    await fireEvent.click(tabs[1])
    expect(conversations.activeId).toBe('b')
    await fireEvent.click(screen.getByLabelText('Chiudi Login'))
    expect(conversations.tabs).toEqual(['a'])
    expect(conversations.activeId).toBe('a')
  })

  it('il clic centrale chiude la scheda', async () => {
    conversations.all = [mk('a', 'Fatture')]
    conversations.tabs = ['a']
    conversations.activeId = 'a'
    render(ConvTabs)
    await fireEvent(screen.getByRole('tab'), new MouseEvent('auxclick', { button: 1, bubbles: true }))
    expect(conversations.tabs).toEqual([])
  })

  it('una conversazione ancora senza titolo mostra «Nuova conversazione»', () => {
    conversations.all = [mk('a', ''), mk('b', '   ')]
    conversations.tabs = ['a', 'b']
    conversations.activeId = 'a'
    render(ConvTabs)
    expect(screen.getAllByRole('tab').map((t) => t.textContent?.trim())).toEqual(['Nuova conversazione', 'Nuova conversazione'])
    expect(screen.getAllByLabelText('Chiudi Nuova conversazione')).toHaveLength(2)
  })

  it('trascinando una scheda se ne cambia il posto e l\'ordine resta salvato', async () => {
    conversations.all = [mk('a', 'Fatture'), mk('b', 'Login')]
    conversations.tabs = ['a', 'b']
    render(ConvTabs)
    screen.getAllByRole('tab').forEach((t, i) => {
      Object.defineProperties(t, { offsetLeft: { value: i * 100 }, offsetWidth: { value: 100 } })
      t.getBoundingClientRect = () => ({ left: i * 100, right: i * 100 + 100, width: 100, top: 0, bottom: 20, height: 20, x: i * 100, y: 0, toJSON() {} }) as DOMRect
    })
    screen.getByRole('tablist').getBoundingClientRect = () => ({ left: 0, right: 300, width: 300, top: 0, bottom: 20, height: 20, x: 0, y: 0, toJSON() {} }) as DOMRect
    await fireEvent.pointerDown(screen.getAllByRole('tab')[0], { button: 0, clientX: 50, clientY: 5 })
    await fireEvent.pointerMove(window, { clientX: 190, clientY: 5 })
    await fireEvent.pointerUp(window, { clientX: 190, clientY: 5 })
    expect(conversations.tabs).toEqual(['b', 'a'])
    expect(screen.getAllByRole('tab').map((t) => t.textContent?.trim())).toEqual(['Login', 'Fatture'])
  })
})
