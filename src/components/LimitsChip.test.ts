// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { LimitsState, UsageRule } from '../lib/types'

const store = vi.hoisted(() => ({
  states: {} as Record<string, LimitsState>,
  ensure: vi.fn(async (_s: string) => {}),
  clear: vi.fn(async (_s: string) => {}),
  resume: vi.fn(async (_s: string) => {}),
}))
vi.mock('../lib/stores/limits.svelte', () => ({ limits: store }))

import LimitsChip from './LimitsChip.svelte'
import LimitsBanner from './LimitsBanner.svelte'

const rule = (over: Partial<UsageRule> = {}): UsageRule => ({
  sessionId: 's1', fiveHourPct: null, weeklyPct: 80, autoResume: true, pausedWindow: null, pausedUntil: null, pauseAtTurnEnd: false,
  suspendedFiveUntil: null, suspendedWeeklyUntil: null, warnedFiveReset: null, warnedWeeklyReset: null, ...over,
})
afterEach(() => {
  cleanup()
  store.states = {}
  vi.clearAllMocks()
})

describe('LimitsChip', () => {
  it('shows the rule of the conversation; ✕ removes it', async () => {
    store.states = { s1: { sessionId: 's1', rule: rule(), usage: null } }
    render(LimitsChip, { sessionId: 's1' })
    expect(store.ensure).toHaveBeenCalledWith('s1')
    expect(screen.getByText("Fino all'80% sett. · riprende da sola")).toBeTruthy()
    await fireEvent.click(screen.getByRole('button', { name: 'Togli la regola dei limiti d\'uso' }))
    expect(store.clear).toHaveBeenCalledWith('s1')
  })

  it('nothing without a rule', () => {
    store.states = { s1: { sessionId: 's1', rule: null, usage: null } }
    const { container } = render(LimitsChip, { sessionId: 's1' })
    expect(container.textContent?.trim()).toBe('')
  })
})

describe('LimitsBanner', () => {
  it('a paused conversation says why and when it resumes; «Riprendi ora» resumes it', async () => {
    const until = new Date().setHours(23, 58, 0, 0) / 1000
    store.states = {
      s1: { sessionId: 's1', rule: rule({ pausedWindow: 'weekly', pausedUntil: until }), usage: { fiveHour: null, weekly: { pct: 81, resetsAt: until, label: 'all models' }, at: 1 } },
    }
    render(LimitsBanner, { sessionId: 's1' })
    expect(screen.getByRole('status').textContent).toContain("In pausa all'81% del limite settimanale. Riprende da sola alle 23:58.")
    await fireEvent.click(screen.getByRole('button', { name: 'Riprendi ora' }))
    expect(store.resume).toHaveBeenCalledWith('s1')
  })

  it('a resume refused by the core is shown', async () => {
    store.states = { s1: { sessionId: 's1', rule: rule({ pausedWindow: 'five_hour', autoResume: false }), usage: null } }
    store.resume.mockRejectedValueOnce('Claude non è disponibile')
    render(LimitsBanner, { sessionId: 's1' })
    await fireEvent.click(screen.getByRole('button', { name: 'Riprendi ora' }))
    expect((await screen.findByRole('alert')).textContent).toContain('Claude non è disponibile')
  })

  it('no banner when not paused', () => {
    store.states = { s1: { sessionId: 's1', rule: rule(), usage: null } }
    render(LimitsBanner, { sessionId: 's1' })
    expect(screen.queryByRole('status')).toBeNull()
  })
})
