// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte'
import { afterEach, describe, expect, it, vi } from 'vitest'
import QueueStrip from './QueueStrip.svelte'

afterEach(cleanup)

describe('QueueStrip', () => {
  it('lists only the queued messages, nothing when the queue is empty', () => {
    const { rerender } = render(QueueStrip, {
      items: [
        { kind: 'user', id: 'u1', text: 'già letto', images: [] },
        { kind: 'user', id: 'l1', text: 'poi controlla i test', images: [], awaiting: true, queued: true },
        { kind: 'user', id: 'l2', text: '', images: ['/a.png'], awaiting: true, queued: true },
      ],
    })
    const rows = screen.getAllByRole('listitem')
    expect(rows.map((r) => r.getAttribute('aria-label'))).toEqual(['In coda: poi controlla i test', 'In coda: 1 immagini'])
    return rerender({ items: [] }).then(() => expect(screen.queryByRole('list', { name: 'Messaggi in coda' })).toBeNull())
  })
})

describe('QueueStrip «Invia ora»', () => {
  const items = [
    { kind: 'user' as const, id: 'l1', text: 'fermati', images: [], awaiting: true, queued: true },
    { kind: 'user' as const, id: 'l2', text: 'e poi questo', images: [], awaiting: true, queued: true },
  ]

  it('is absent without a handler (Claude not working)', () => {
    render(QueueStrip, { items })
    expect(screen.queryByRole('button', { name: 'Invia ora' })).toBeNull()
  })

  it('calls the handler once even on a double click, and re-enables when done', async () => {
    let done!: () => void
    const onSendNow = vi.fn(() => new Promise<void>((r) => (done = r)))
    render(QueueStrip, { items, onSendNow })
    const [first, second] = screen.getAllByRole('button', { name: 'Invia ora' })
    await fireEvent.click(first)
    await fireEvent.click(second)
    expect(onSendNow).toHaveBeenCalledTimes(1)
    expect(first).toHaveProperty('disabled', true)
    done()
    await waitFor(() => expect(first).toHaveProperty('disabled', false))
  })

  it('shows the error when the interrupt fails', async () => {
    const onSendNow = vi.fn(async () => Promise.reject(new Error('processo terminato')))
    render(QueueStrip, { items, onSendNow })
    await fireEvent.click(screen.getAllByRole('button', { name: 'Invia ora' })[0])
    expect((await screen.findByRole('alert')).textContent).toContain('processo terminato')
  })
})
