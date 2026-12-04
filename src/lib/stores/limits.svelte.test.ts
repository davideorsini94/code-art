// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LimitsState } from '../types'

const handlers = new Map<string, (ev: { payload: unknown }) => void>()
vi.mock('../events', () => ({
  listenProject: vi.fn(async (name: string, projectId: string, cb: (ev: { payload: unknown }) => void) => {
    handlers.set(`${name}:${projectId}`, cb)
    return () => handlers.delete(`${name}:${projectId}`)
  }),
}))
const limitsState = vi.fn(async (sessionId: string): Promise<LimitsState> => ({ sessionId, rule: null, usage: null }))
const limitsRuleClear = vi.fn(async (_s: string) => {})
const limitsResume = vi.fn(async (_s: string) => {})
vi.mock('../ipc', () => ({
  limitsState: (s: string) => limitsState(s),
  limitsRuleClear: (s: string) => limitsRuleClear(s),
  limitsResume: (s: string) => limitsResume(s),
}))
const addNotice = vi.fn()
vi.mock('./chat.svelte', () => ({ chat: { addNotice: (...a: unknown[]) => addNotice(...a) } }))

import { limits } from './limits.svelte'
import { usage } from './usage.svelte'

const emit = (name: string, payload: unknown) => handlers.get(`${name}:p1`)!({ payload })
const reading = { fiveHour: { pct: 27, resetsAt: 100, label: '' }, weekly: { pct: 88, resetsAt: 200, label: 'all models' }, at: 1 }
const rule = {
  sessionId: 's1', fiveHourPct: null, weeklyPct: 80, autoResume: true, pausedWindow: null, pausedUntil: null, pauseAtTurnEnd: false,
  suspendedFiveUntil: null, suspendedWeeklyUntil: null, warnedFiveReset: null, warnedWeeklyReset: null,
}

beforeEach(async () => {
  handlers.clear()
  await limits.start('p1')
})
afterEach(() => {
  limits.stop()
  limits.states = {}
  usage.windows = []
  vi.clearAllMocks()
})

describe('limits store', () => {
  it('core state events keep the rule of each conversation and refresh the usage line', () => {
    emit('limits:state', { sessionId: 's1', rule, usage: reading })
    expect(limits.states.s1?.rule?.weeklyPct).toBe(80)
    expect(usage.windows.map((w) => [w.name, w.utilization])).toEqual([['five_hour', 0.27], ['seven_day', 0.88]])
    emit('limits:state', { sessionId: 's1', rule: null, usage: null })
    expect(limits.states.s1?.rule).toBeNull()
    // senza lettura la riga dei limiti resta quella che c'era
    expect(usage.windows).toHaveLength(2)
  })

  it('Code Art notices go into the conversation', () => {
    emit('limits:notice', { sessionId: 's1', text: '[Code Art] Limite settimanale al 76% (soglia 80%)' })
    expect(addNotice).toHaveBeenCalledWith('s1', '[Code Art] Limite settimanale al 76% (soglia 80%)')
  })

  it('loads the state of a conversation once', async () => {
    limitsState.mockResolvedValueOnce({ sessionId: 's1', rule, usage: reading })
    await Promise.all([limits.ensure('s1'), limits.ensure('s1')])
    expect(limitsState).toHaveBeenCalledTimes(1)
    expect(limits.states.s1?.rule?.autoResume).toBe(true)
    await limits.ensure('s1')
    expect(limitsState).toHaveBeenCalledTimes(1)
  })

  it('a failed load leaves no state and can be retried', async () => {
    limitsState.mockRejectedValueOnce('non di questo progetto')
    await limits.ensure('s1')
    expect(limits.states.s1).toBeUndefined()
    await limits.ensure('s1')
    expect(limitsState).toHaveBeenCalledTimes(2)
  })

  it('clear and resume go to the core', async () => {
    await limits.clear('s1')
    await limits.resume('s1')
    expect(limitsRuleClear).toHaveBeenCalledWith('s1')
    expect(limitsResume).toHaveBeenCalledWith('s1')
  })
})
