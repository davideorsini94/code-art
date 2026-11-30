// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/svelte'
import { afterEach, describe, expect, it, vi } from 'vitest'
import UsageLine from './UsageLine.svelte'
import { usage } from '../lib/stores/usage.svelte'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  usage.windows = []
})

describe('UsageLine', () => {
  it('shows each window with percent and time to the reset; amber from 80%', () => {
    vi.useFakeTimers({ now: new Date('2026-11-30T10:00:00Z') })
    const now = Date.now() / 1000
    usage.windows = [
      { name: 'five_hour', utilization: 0.06, resetsAt: now + 130 * 60, status: 'allowed' },
      { name: 'seven_day', utilization: 0.85, resetsAt: now + (4 * 24 + 6) * 3600 + 60, status: 'allowed' },
    ]
    const { container } = render(UsageLine)
    const g = screen.getByRole('group', { name: 'Limiti di utilizzo' })
    expect(g.textContent?.replace(/\s+/g, ' ')).toContain('5 ore 6% · 2 h 10 min')
    expect(g.textContent?.replace(/\s+/g, ' ')).toContain('Settimana 85% · 4 g 6 h')
    expect(screen.getByLabelText('5 ore: 6% usato · si ripristina tra 2 h 10 min')).toBeTruthy()
    expect(container.querySelectorAll('.w.warn')).toHaveLength(1)
  })

  it('the store keeps the last limits across restarts', () => {
    const windows = [{ name: 'seven_day', utilization: 0.1, resetsAt: 1, status: 'allowed' }]
    usage.set(windows)
    expect(JSON.parse(localStorage.getItem('codeart.usage')!)).toEqual(windows)
  })

  it('a window past its reset shows 0% and "ripristinato"; nothing at all without data', () => {
    vi.useFakeTimers({ now: new Date('2026-11-30T10:00:00Z') })
    usage.windows = [{ name: 'five_hour', utilization: 0.97, resetsAt: Date.now() / 1000 - 60, status: 'allowed_warning' }]
    render(UsageLine)
    expect(screen.getByLabelText('5 ore: 0% usato · ripristinato')).toBeTruthy()
    cleanup()
    usage.windows = []
    render(UsageLine)
    expect(screen.queryByRole('group', { name: 'Limiti di utilizzo' })).toBeNull()
  })
})
