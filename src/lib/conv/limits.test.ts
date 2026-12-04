import { describe, expect, it } from 'vitest'
import { appNoticeText, isAppNotice, pauseText, ruleLabel, toRateWindows } from './limits'
import type { UsageRule } from '../types'

const rule = (over: Partial<UsageRule> = {}): UsageRule => ({
  sessionId: 's1', fiveHourPct: null, weeklyPct: 80, autoResume: false, pausedWindow: null, pausedUntil: null, pauseAtTurnEnd: false,
  suspendedFiveUntil: null, suspendedWeeklyUntil: null, warnedFiveReset: null, warnedWeeklyReset: null, ...over,
})
const at = (h: number, m = 0, day = 4) => new Date(2026, 11, day, h, m).getTime() / 1000
const NOW = at(10) * 1000

describe('limits labels', () => {
  it('rule chip: threshold with the right article, and auto resume', () => {
    expect(ruleLabel(rule(), NOW)).toBe("Fino all'80% sett.")
    expect(ruleLabel(rule({ weeklyPct: null, fiveHourPct: 90, autoResume: true }), NOW)).toBe('Fino al 90% 5 h · riprende da sola')
    expect(ruleLabel(rule({ fiveHourPct: 11, weeklyPct: 1 }), NOW)).toBe("Fino all'11% 5 h e all'1% sett.")
    expect(ruleLabel(rule({ weeklyPct: 100 }), NOW)).toBe('Fino al 100% sett.')
  })

  it('rule chip says when the user chose to go past the threshold', () => {
    expect(ruleLabel(rule({ suspendedWeeklyUntil: at(14) }), NOW)).toBe("Fino all'80% sett. · sospesa fino alle 14:00")
    // sospensione già scaduta: non si dice più
    expect(ruleLabel(rule({ suspendedWeeklyUntil: at(9) }), NOW)).toBe("Fino all'80% sett.")
  })

  it('pause banner: percent, limit, and when it resumes (or that you must write)', () => {
    const usage = { fiveHour: null, weekly: { pct: 81.4, resetsAt: at(14), label: 'all models' }, at: at(9) }
    expect(pauseText(rule({ pausedWindow: 'weekly', pausedUntil: at(14), autoResume: true }), usage, NOW)).toBe(
      "In pausa all'81% del limite settimanale. Riprende da sola alle 14:00.",
    )
    expect(pauseText(rule({ pausedWindow: 'weekly', pausedUntil: at(8, 30, 9) }), usage, NOW)).toBe(
      "In pausa all'81% del limite settimanale. Scrivi per riprendere.",
    )
    expect(pauseText(rule({ pausedWindow: 'five_hour', pausedUntil: at(8, 30, 9), autoResume: true }), null, NOW)).toBe(
      'In pausa al limite di 5 ore. Riprende da sola il 9 dic alle 08:30.',
    )
    expect(pauseText(rule(), usage, NOW)).toBeNull()
  })

  it('Code Art messages are recognised and shown without the prefix', () => {
    expect(isAppNotice('[Code Art] Il limite settimanale si è azzerato')).toBe(true)
    expect(isAppNotice('  [Code Art] x')).toBe(true)
    expect(isAppNotice('Ho scritto [Code Art] a metà')).toBe(false)
    expect(appNoticeText('[Code Art] Il limite si è azzerato.')).toBe('Il limite si è azzerato.')
  })

  it('a reading of the core becomes the usage line windows', () => {
    const w = toRateWindows({ fiveHour: { pct: 27, resetsAt: 100, label: '' }, weekly: { pct: 88, resetsAt: 200, label: 'all models' }, at: 1 })
    expect(w).toEqual([
      { name: 'five_hour', utilization: 0.27, resetsAt: 100, status: 'allowed' },
      { name: 'seven_day', utilization: 0.88, resetsAt: 200, status: 'allowed' },
    ])
    expect(toRateWindows({ fiveHour: null, weekly: null, at: 1 })).toEqual([])
  })
})
