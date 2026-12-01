// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte'
import { afterEach, describe, expect, it } from 'vitest'
import AgentsStrip from './AgentsStrip.svelte'
import type { AgentTask } from '../lib/conv/reduce'

const agent = (over: Partial<AgentTask>): AgentTask => ({
  id: 'a1', toolUseId: 'tu1', description: 'Leggere uno.txt', agentType: 'general-purpose', activity: null, lastTool: null,
  tokens: null, toolUses: null, durationMs: null, status: 'running', background: false, startedAt: null, ...over,
})

afterEach(cleanup)

describe('AgentsStrip', () => {
  it('nothing when there are no agents', () => {
    render(AgentsStrip, { tasks: [], items: [] })
    expect(screen.queryByRole('region', { name: 'Agenti in esecuzione' })).toBeNull()
  })

  it('one line per agent with what it is doing; collapsible', async () => {
    render(AgentsStrip, {
      tasks: [
        agent({ activity: 'Running Print contents of uno.txt', toolUses: 2, tokens: 39796 }),
        agent({ id: 'a2', description: 'Leggere due.txt', status: 'completed', durationMs: 6497 }),
        agent({ id: 'a3', description: 'Cercare i test', agentType: 'Explore', background: true }),
      ],
      items: [],
    })
    expect(screen.getByRole('button', { name: /2 agenti in esecuzione/ })).toBeTruthy()
    const rows = screen.getAllByRole('listitem')
    expect(rows).toHaveLength(3)
    expect(rows[0].textContent).toContain('Leggere uno.txt')
    expect(rows[0].textContent).toContain('Print contents of uno.txt')
    expect(rows[0].textContent).toContain('2 strumenti · 39,8k token')
    expect(rows[1].getAttribute('aria-label')).toContain('completato')
    expect(rows[2].textContent).toContain('Explore')
    expect(rows[2].textContent).toContain('background')
    await fireEvent.click(screen.getByRole('button', { name: /agenti in esecuzione/ }))
    expect(screen.queryAllByRole('listitem')).toHaveLength(0)
  })
})
