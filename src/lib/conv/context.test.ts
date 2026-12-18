import { describe, expect, it } from 'vitest'
import { contextLevel, contextPct } from './context'

describe('livello del contesto usato', () => {
  it('verde sotto il 50%, giallo fino all\'80% escluso, rosso dall\'80%', () => {
    expect(contextLevel(0)).toBe('ok')
    expect(contextLevel(49)).toBe('ok')
    expect(contextLevel(50)).toBe('mid')
    expect(contextLevel(79)).toBe('mid')
    expect(contextLevel(80)).toBe('hi')
    expect(contextLevel(100)).toBe('hi')
  })
  it('percentuale arrotondata e nei limiti; senza dato nessuna', () => {
    expect(contextPct(42.4)).toBe(42)
    expect(contextPct(-3)).toBe(0)
    expect(contextPct(130)).toBe(100)
    expect(contextPct(null)).toBeNull()
    expect(contextPct(undefined)).toBeNull()
  })
})
