import { describe, expect, it } from 'vitest'
import { displayedModel, modelLabel, modelOptions, selectedModel } from './model'
import type { ModelInfo } from '../types'
const values = (current: string) => modelOptions(current, []).map((o) => o.value)

const n = { convModel: null, initModel: null, lastSetAt: null, initAt: null }
describe('displayedModel', () => {
  it('nothing known -> empty', () => expect(displayedModel(n)).toBe(''))
  it('init wins over the stored model when nothing was chosen', () =>
    expect(displayedModel({ ...n, convModel: 'sonnet', initModel: 'claude-opus-4', initAt: 1 })).toBe('claude-opus-4'))
  it('falls back to conv.model without init', () => expect(displayedModel({ ...n, convModel: 'sonnet' })).toBe('sonnet'))
  it('an explicit choice after init wins', () =>
    expect(displayedModel({ convModel: 'haiku', initModel: 'claude-opus-4', initAt: 1, lastSetAt: 2 })).toBe('haiku'))
  it('an explicit choice without init wins', () => expect(displayedModel({ ...n, convModel: 'haiku', lastSetAt: 2 })).toBe('haiku'))
  it('a later init wins over the explicit choice', () =>
    expect(displayedModel({ convModel: 'haiku', initModel: 'claude-sonnet-4', initAt: 3, lastSetAt: 2 })).toBe('claude-sonnet-4'))
  it('explicit choice with conv.model not yet updated falls back to init', () =>
    expect(displayedModel({ convModel: null, initModel: 'x', initAt: 1, lastSetAt: 2 })).toBe('x'))
})

describe('modelOptions / modelLabel', () => {
  it('lists the aliases in order, fable first', () => expect(values('')).toEqual(['fable', 'opus', 'sonnet', 'haiku']))
  it('does not duplicate a current alias', () => expect(values('haiku')).toEqual(['fable', 'opus', 'sonnet', 'haiku']))
  it('appends a model reported by the process', () => expect(values('claude-opus-4')).toEqual(['fable', 'opus', 'sonnet', 'haiku', 'claude-opus-4']))
  it('friendly labels for the aliases, raw id otherwise', () => {
    expect(['fable', 'opus', 'sonnet', 'haiku'].map((m) => modelLabel(m, []))).toEqual(['Fable', 'Opus', 'Sonnet', 'Haiku'])
    expect(modelLabel('claude-opus-4', [])).toBe('claude-opus-4')
  })
})

describe('models from the CLI (as /model in Claude Code)', () => {
  const list: ModelInfo[] = [
    { value: 'default', resolvedModel: 'claude-opus-5-5', displayName: 'Default (recommended)', description: 'Opus 5.5 · Best for everyday, complex tasks' },
    { value: 'opus', resolvedModel: 'claude-opus-5-5', displayName: 'Opus 5.5', description: 'Best for everyday, complex tasks' },
    { value: 'fable', resolvedModel: 'claude-fable-5-2', displayName: 'Fable 5.2', description: 'Most capable for your hardest and longest-running tasks' },
    { value: 'claude-opus-4-8', resolvedModel: 'claude-opus-4-8', displayName: 'Opus 4.8', description: 'Best for everyday, complex tasks' },
  ]

  it('every model the CLI offers, in its order, with its name and description', () => {
    expect(modelOptions('opus', list)).toEqual([
      { value: 'default', label: 'Predefinito (Opus 5.5)', title: 'Opus 5.5 · Best for everyday, complex tasks' },
      { value: 'opus', label: 'Opus 5.5', title: 'Best for everyday, complex tasks' },
      { value: 'fable', label: 'Fable 5.2', title: 'Most capable for your hardest and longest-running tasks' },
      { value: 'claude-opus-4-8', label: 'Opus 4.8', title: 'Best for everyday, complex tasks' },
    ])
  })

  it('the full id the process reports selects its alias; an unknown one is added', () => {
    expect(selectedModel('claude-fable-5-2', list)).toBe('fable')
    // «default» e «opus» risolvono allo stesso modello: si sceglie l'alias, non «default»
    expect(selectedModel('claude-opus-5-5', list)).toBe('opus')
    expect(selectedModel('claude-opus-4-8', list)).toBe('claude-opus-4-8')
    expect(selectedModel('claude-x-9', list)).toBe('claude-x-9')
    expect(modelOptions('claude-x-9', list).at(-1)).toEqual({ value: 'claude-x-9', label: 'claude-x-9', title: '' })
    expect(modelOptions('claude-fable-5-2', list)).toHaveLength(4)
    expect(modelLabel('claude-fable-5-2', list)).toBe('Fable 5.2')
  })

  it('without the CLI list (process not started yet): the built-in aliases', () => {
    expect(modelOptions('sonnet', []).map((o) => [o.value, o.label])).toEqual([['fable', 'Fable'], ['opus', 'Opus'], ['sonnet', 'Sonnet'], ['haiku', 'Haiku']])
    expect(selectedModel('sonnet', [])).toBe('sonnet')
  })
})
