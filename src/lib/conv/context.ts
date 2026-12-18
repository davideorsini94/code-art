/** Contesto usato da una conversazione: percentuale intera e livello del colore (schede dell'elenco). */
export type ContextLevel = 'ok' | 'mid' | 'hi'

/** Verde sotto il 50%, giallo fino all'80% escluso, rosso dall'80%. */
export const contextLevel = (pct: number): ContextLevel => (pct >= 80 ? 'hi' : pct >= 50 ? 'mid' : 'ok')

export const contextPct = (raw: number | null | undefined): number | null => (raw == null ? null : Math.max(0, Math.min(100, Math.round(raw))))
