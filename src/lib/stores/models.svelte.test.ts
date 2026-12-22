// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'

const ipc = vi.hoisted(() => ({ claudeModels: vi.fn() }))
vi.mock('../ipc', () => ipc)

describe('models store', () => {
  it('keeps the last list across restarts, dropping malformed entries', async () => {
    localStorage.setItem('codeart.models', JSON.stringify([{ value: 'opus', resolvedModel: 'claude-opus-5-5', displayName: 'Opus 5.5', description: 'x' }, { nope: 1 }]))
    vi.resetModules()
    const { models } = await import('./models.svelte')
    expect(models.list.map((m) => m.value)).toEqual(['opus'])
    models.set([])
    expect(localStorage.getItem('codeart.models')).toBe('[]')
  })

  it('refresh takes the list of the installed CLI, and keeps the saved one if it does not answer', async () => {
    vi.resetModules()
    const { models } = await import('./models.svelte')
    ipc.claudeModels.mockResolvedValueOnce([{ value: 'opus', resolvedModel: 'claude-opus-5-6', displayName: 'Opus 5.6', description: 'x' }])
    await models.refresh()
    expect(models.list.map((m) => m.displayName)).toEqual(['Opus 5.6'])
    expect(localStorage.getItem('codeart.models')).toContain('Opus 5.6')

    ipc.claudeModels.mockResolvedValueOnce(null)
    await models.refresh()
    ipc.claudeModels.mockRejectedValueOnce('errore')
    await models.refresh()
    expect(models.list.map((m) => m.displayName)).toEqual(['Opus 5.6'])
  })

  it('start refreshes at once, every 15 minutes and on window focus (at most every 2 minutes), until stop', async () => {
    vi.resetModules()
    vi.useFakeTimers()
    try {
      const { models } = await import('./models.svelte')
      ipc.claudeModels.mockReset().mockResolvedValue(null)
      const min = (n: number) => vi.advanceTimersByTimeAsync(n * 60_000)
      const focus = () => window.dispatchEvent(new Event('focus'))
      models.start()
      expect(ipc.claudeModels).toHaveBeenCalledTimes(1)
      await min(1)
      focus() // troppo presto
      expect(ipc.claudeModels).toHaveBeenCalledTimes(1)
      await min(2)
      focus()
      expect(ipc.claudeModels).toHaveBeenCalledTimes(2)
      await min(12) // 15 minuti dall'avvio
      expect(ipc.claudeModels).toHaveBeenCalledTimes(3)
      models.stop()
      await min(60)
      focus()
      expect(ipc.claudeModels).toHaveBeenCalledTimes(3)
    } finally {
      vi.useRealTimers()
    }
  })

  it('refresh leaves an unchanged list alone', async () => {
    vi.resetModules()
    const { models } = await import('./models.svelte')
    const m = { value: 'opus', resolvedModel: 'claude-opus-5-6', displayName: 'Opus 5.6', description: 'x' }
    models.set([m])
    const before = models.list
    ipc.claudeModels.mockReset().mockResolvedValue([{ ...m }])
    await models.refresh()
    expect(models.list).toBe(before)
  })
})
