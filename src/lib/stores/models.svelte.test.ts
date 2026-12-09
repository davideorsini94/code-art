// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'

describe('models store', () => {
  it('keeps the last list across restarts, dropping malformed entries', async () => {
    localStorage.setItem('codeart.models', JSON.stringify([{ value: 'opus', resolvedModel: 'claude-opus-5-5', displayName: 'Opus 5.5', description: 'x' }, { nope: 1 }]))
    vi.resetModules()
    const { models } = await import('./models.svelte')
    expect(models.list.map((m) => m.value)).toEqual(['opus'])
    models.set([])
    expect(localStorage.getItem('codeart.models')).toBe('[]')
  })
})
