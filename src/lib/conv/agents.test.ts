import { describe, expect, it } from 'vitest'
import { agentElapsed, agentMeta, agentStatusLabel, agentStep, formatElapsed, formatTokens } from './agents'
import type { AgentTask } from './reduce'
import type { ChatItem } from '../types'

const agent = (over: Partial<AgentTask> = {}): AgentTask => ({
  id: 'a1', toolUseId: 'tu1', description: 'Leggere uno.txt', agentType: 'general-purpose', activity: null, lastTool: null,
  tokens: null, toolUses: null, durationMs: null, status: 'running', background: false, startedAt: 1_000_000, ...over,
})

describe('agents formatting', () => {
  it('formats tokens briefly', () => {
    expect([950, 1000, 39796, 120400].map(formatTokens)).toEqual(['950', '1k', '39,8k', '120k'])
  })

  it('formats elapsed time', () => {
    expect([0, 12_400, 65_000, 3_725_000].map(formatElapsed)).toEqual(['0s', '12s', '1m 05s', '1h 02m'])
  })

  it('elapsed is live while running, the reported duration once finished', () => {
    expect(agentElapsed(agent(), 1_012_000)).toBe(12_000)
    expect(agentElapsed(agent({ durationMs: 20_000 }), 1_012_000)).toBe(20_000) // mai meno di quanto dice la CLI
    expect(agentElapsed(agent({ status: 'completed', durationMs: 6497 }), 9e9)).toBe(6497)
    expect(agentElapsed(agent({ startedAt: null }), 9e9)).toBeNull()
  })

  it('meta lists only the known parts', () => {
    expect(agentMeta(agent({ toolUses: 3, tokens: 39796 }), 1_012_000)).toBe('3 strumenti · 39,8k token · 12s')
    expect(agentMeta(agent({ toolUses: 1, startedAt: null }), 0)).toBe('1 strumento')
  })

  it('step: the CLI activity without "Running", else the running inner tool, else the last tool name', () => {
    expect(agentStep(agent({ activity: 'Running Print contents of uno.txt' }), [])).toBe('Print contents of uno.txt')
    const items: ChatItem[] = [
      { kind: 'tool', id: 't1', name: 'Read', input: { file_path: '/a/b.ts' }, result: 'x', ok: true, parentId: 'tu1', filePath: '/a/b.ts' },
      { kind: 'tool', id: 't2', name: 'Bash', input: { command: 'ls -la' }, result: null, ok: null, parentId: 'tu1', filePath: null },
      { kind: 'tool', id: 't3', name: 'Grep', input: { pattern: 'x' }, result: null, ok: null, parentId: 'altro', filePath: null },
    ]
    // l'attività uguale alla descrizione (ultimo avanzamento) non dice nulla di nuovo
    expect(agentStep(agent({ activity: 'Leggere uno.txt' }), items)).toBe('Bash · ls -la')
    expect(agentStep(agent({ lastTool: 'Read' }), [])).toBe('Read')
    expect(agentStep(agent({ status: 'completed', activity: 'Running x' }), [])).toBe('')
  })

  it('status labels', () => {
    expect(['running', 'completed', 'failed', 'killed', 'strano'].map(agentStatusLabel)).toEqual(['in esecuzione', 'completato', 'non riuscito', 'fermato', 'strano'])
  })
})
