import type { ModelInfo } from '../types'

/**
 * Modello da mostrare. L'ultima scelta esplicita riuscita (`conv.model`, salvata dal motore) vale finché un `init`
 * successivo non riporta altro (è ciò che gira davvero); senza scelte vale l'`init`, poi `conv.model`.
 * `lastSetAt` / `initAt`: istanti (ms) della scelta riuscita e dell'ultimo `init`; null se non avvenuti.
 */
export function displayedModel(o: { convModel: string | null; initModel: string | null; lastSetAt: number | null; initAt: number | null }): string {
  const explicit = o.lastSetAt != null && (o.initAt == null || o.lastSetAt >= o.initAt)
  return (explicit ? (o.convModel ?? o.initModel) : (o.initModel ?? o.convModel)) ?? ''
}

/** Alias integrati del compositore, nell'ordine in cui compaiono, con l'etichetta mostrata. */
export const MODEL_ALIASES = ['fable', 'opus', 'sonnet', 'haiku'] as const
const LABELS: Record<string, string> = { fable: 'Fable', opus: 'Opus', sonnet: 'Sonnet', haiku: 'Haiku' }

/** Voce del selettore dei modelli. */
export type ModelOption = { value: string; label: string; title: string }

/** Il modello dell'elenco della CLI che corrisponde a `m`: per valore, o per id completo (mai «default», che è un
 *  rimando: l'id completo sceglie il suo alias). */
const find = (m: string, list: ModelInfo[]) => list.find((x) => x.value === m) ?? list.find((x) => x.value !== 'default' && x.resolvedModel === m)

/** Etichetta: il nome della CLI, se no quella dell'alias integrato, se no l'id com'è. */
export const modelLabel = (m: string, list: ModelInfo[]): string => find(m, list)?.displayName ?? LABELS[m] ?? m

/** Valore del selettore per il modello in uso (l'`init` riporta l'id completo, l'elenco ha gli alias). */
export const selectedModel = (current: string, list: ModelInfo[]): string => (current ? (find(current, list)?.value ?? current) : '')

/** Voci del selettore: l'elenco della CLI nel suo ordine (come `/model` in Claude Code), o gli alias integrati prima
 *  che arrivi; più il modello in uso se non c'è. */
export function modelOptions(current: string, list: ModelInfo[]): ModelOption[] {
  const opts: ModelOption[] = list.length
    ? list.map((m) => ({
        value: m.value,
        // «Default (recommended)» con descrizione «Opus 5.5 · …» → «Predefinito (Opus 5.5)»
        label: m.value === 'default' ? `Predefinito${m.description ? ` (${m.description.split(' · ')[0]})` : ''}` : m.displayName,
        title: m.description,
      }))
    : MODEL_ALIASES.map((a) => ({ value: a, label: LABELS[a], title: '' }))
  const sel = selectedModel(current, list)
  if (sel && !opts.some((o) => o.value === sel)) opts.push({ value: sel, label: sel, title: '' })
  return opts
}
