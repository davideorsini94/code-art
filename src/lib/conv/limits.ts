import type { LimitsUsage, UsageRule } from '../types'
import type { RateWindow } from './usage'

/** Prefisso dei messaggi che Code Art manda a Claude (avvisi e riprese): nella chat sono avvisi, non messaggi tuoi. */
export const APP_PREFIX = '[Code Art]'
export const isAppNotice = (text: string) => text.trimStart().startsWith(APP_PREFIX)
export const appNoticeText = (text: string) => text.trimStart().slice(APP_PREFIX.length).trimStart()

/** «al 90%», «all'80%» (uno, otto, undici e ottanta… iniziano per vocale). */
const al = (n: number) => (/^(1|8|11|8\d)$/.test(String(n)) ? `all'${n}%` : `al ${n}%`)

const hm = (d: Date) => d.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' })
/** «alle 14:00» oggi, «il 9 dic alle 08:30» un altro giorno. */
function when(sec: number, nowMs: number): string {
  const d = new Date(sec * 1000)
  if (d.toDateString() === new Date(nowMs).toDateString()) return `alle ${hm(d)}`
  return `il ${d.getDate()} ${d.toLocaleDateString('it-IT', { month: 'short' }).replace('.', '')} alle ${hm(d)}`
}

/** Testo dell'etichetta della regola sotto il compositore. */
export function ruleLabel(r: UsageRule, nowMs: number): string {
  const parts = [r.fiveHourPct != null ? `${al(r.fiveHourPct)} 5 h` : null, r.weeklyPct != null ? `${al(r.weeklyPct)} sett.` : null]
  let s = `Fino ${parts.filter(Boolean).join(' e ')}`
  if (r.autoResume) s += ' · riprende da sola'
  const until = Math.max(...[r.suspendedFiveUntil, r.suspendedWeeklyUntil].map((t) => (t != null && t * 1000 > nowMs ? t : 0)))
  if (until > 0) s += ` · sospesa fino ${when(until, nowMs)}`
  return s
}

/** Testo del banner di pausa; `null` se la conversazione non è in pausa per limite. */
export function pauseText(r: UsageRule, usage: LimitsUsage | null, nowMs: number): string | null {
  if (!r.pausedWindow) return null
  const weekly = r.pausedWindow === 'weekly'
  const w = weekly ? usage?.weekly : usage?.fiveHour
  const pct = w ? ` ${al(Math.round(w.pct))} del` : ' al'
  const then = !r.autoResume
    ? 'Scrivi per riprendere.'
    : r.pausedUntil != null
      ? `Riprende da sola ${when(r.pausedUntil, nowMs)}.`
      : 'Riprende da sola quando il limite si azzera.'
  return `In pausa${pct} limite ${weekly ? 'settimanale' : 'di 5 ore'}. ${then}`
}

/** Lettura del core → finestre della riga dei limiti (`UsageLine`). */
export function toRateWindows(u: LimitsUsage): RateWindow[] {
  const out: RateWindow[] = []
  if (u.fiveHour) out.push({ name: 'five_hour', utilization: u.fiveHour.pct / 100, resetsAt: u.fiveHour.resetsAt, status: 'allowed' })
  if (u.weekly) out.push({ name: 'seven_day', utilization: u.weekly.pct / 100, resetsAt: u.weekly.resetsAt, status: 'allowed' })
  return out
}
