/** Finestra dei limiti d'uso (specchio di `RateWindow` in protocol.rs). */
export type RateWindow = { name: string; utilization: number | null; resetsAt: number | null; status: string }

const LABELS: Record<string, string> = {
  five_hour: '5 ore',
  seven_day: 'Settimana',
  seven_day_opus: 'Settimana (Opus)',
  seven_day_sonnet: 'Settimana (Sonnet)',
  seven_day_overage_included: 'Settimana (Fable)', // in `/usage`: «Current week (Fable)»
}

/** Nome leggibile della finestra; uno sconosciuto si mostra com'è, senza trattini bassi. */
export const windowLabel = (name: string) => LABELS[name] ?? name.replace(/_/g, ' ')

/** Tempo che manca a `resetsAtSec` (secondi Unix) da `nowMs`: `2 h 10 min`, `4 g 6 h`, `45 min`; `null` se già passato. */
export function resetIn(resetsAtSec: number | null, nowMs: number): string | null {
  if (resetsAtSec == null) return null
  const mins = Math.ceil((resetsAtSec * 1000 - nowMs) / 60_000)
  if (mins <= 0) return null
  const d = Math.floor(mins / 1440)
  const h = Math.floor((mins % 1440) / 60)
  const m = mins % 60
  if (d > 0) return h > 0 ? `${d} g ${h} h` : `${d} g`
  if (h > 0) return m > 0 ? `${h} h ${m} min` : `${h} h`
  return `${m} min`
}

/** Percentuale usata 0–100 (arrotondata), `null` se la CLI non la dà. */
export const usedPct = (w: RateWindow) => (w.utilization == null ? null : Math.max(0, Math.min(100, Math.round(w.utilization * 100))))

/** Colore: pieno se bloccato o al 100%, attenzione dall'80% o se la CLI avvisa, altrimenti normale. */
export function level(w: RateWindow): 'ok' | 'warn' | 'full' {
  const pct = usedPct(w)
  if (w.status === 'rejected' || (pct != null && pct >= 100)) return 'full'
  if (w.status.includes('warning') || (pct != null && pct >= 80)) return 'warn'
  return 'ok'
}
