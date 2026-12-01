// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/svelte'
import { afterEach, describe, expect, it } from 'vitest'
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
