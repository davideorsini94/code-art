import { describe, expect, it } from 'vitest'
import { level, resetIn, usedPct, windowLabel, type RateWindow } from './usage'

const w = (o: Partial<RateWindow> = {}): RateWindow => ({ name: 'five_hour', utilization: 0.06, resetsAt: null, status: 'allowed', ...o })

describe('usage', () => {
  it('labels known windows in Italian and unknown ones readably', () => {
    expect(windowLabel('five_hour')).toBe('5 ore')
    expect(windowLabel('seven_day')).toBe('Settimana')
    expect(windowLabel('seven_day_opus')).toBe('Settimana (Opus)')
    expect(windowLabel('seven_day_overage_included')).toBe('Settimana (Fable)')
    expect(windowLabel('one_month')).toBe('one month')
  })
  it('formats the time left to the reset', () => {
    const now = 1_000_000_000_000
    const at = (mins: number) => now / 1000 + mins * 60
    expect(resetIn(at(130), now)).toBe('2 h 10 min')
    expect(resetIn(at(120), now)).toBe('2 h')
    expect(resetIn(at(45), now)).toBe('45 min')
    expect(resetIn(at(0.2), now)).toBe('1 min')
    expect(resetIn(at(4 * 1440 + 6 * 60 + 5), now)).toBe('4 g 6 h')
    expect(resetIn(at(2 * 1440), now)).toBe('2 g')
    expect(resetIn(at(-1), now)).toBeNull()
    expect(resetIn(null, now)).toBeNull()
  })
  it('percent and level', () => {
    expect(usedPct(w())).toBe(6)
    expect(usedPct(w({ utilization: null }))).toBeNull()
    expect(usedPct(w({ utilization: 1.4 }))).toBe(100)
    expect(level(w())).toBe('ok')
    expect(level(w({ utilization: 0.8 }))).toBe('warn')
    expect(level(w({ status: 'allowed_warning' }))).toBe('warn')
    expect(level(w({ utilization: 1 }))).toBe('full')
    expect(level(w({ utilization: null, status: 'rejected' }))).toBe('full')
  })
})
