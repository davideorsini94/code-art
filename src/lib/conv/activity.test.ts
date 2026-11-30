import { describe, expect, it } from 'vitest'
import { DETAIL_MAX, currentActivity, lastThought } from './activity'
import type { ChatItem } from '../types'

const tool = (id: string, name: string, input: unknown, ok: boolean | null, parentId: string | null = null): ChatItem => ({ kind: 'tool', id, name, input, result: ok === null ? null : 'r', ok, parentId, filePath: null })
const user: ChatItem = { kind: 'user', id: 'u', text: 'ciao', images: [] }

describe('lastThought', () => {
  it('takes the last non-empty line without heading markdown', () => {
    expect(lastThought('**Contando i primi**\n\nControllo i dispari  tra 200 e 260\n')).toBe('Controllo i dispari tra 200 e 260')
    expect(lastThought('## Piano')).toBe('Piano')
    expect(lastThought('')).toBe('')
  })
  it('keeps the end of a long line, which is where new text arrives', () => {
    const long = 'a'.repeat(100) + ' fine della frase che sta arrivando adesso ' + 'b'.repeat(60)
    const t = lastThought(long)
    expect(t.startsWith('…') && t.endsWith('b'.repeat(60))).toBe(true)
    expect(t.length).toBeLessThanOrEqual(DETAIL_MAX)
  })
})

describe('currentActivity', () => {
  it('thinking shows its last line', () => {
    expect(currentActivity([user, { kind: 'thinking', id: 't', text: 'Leggo il file\nCerco la funzione' }])).toEqual({ label: 'Sta pensando', detail: 'Cerco la funzione' })
  })
  it('a running tool shows its name and argument', () => {
    expect(currentActivity([user, tool('a', 'Bash', { command: 'ls -la' }, null)])).toEqual({ label: 'Bash', detail: 'ls -la' })
  })
  it('inside a running subagent shows its current step', () => {
    const items = [user, tool('s', 'Agent', { description: 'Cerca i test' }, null), tool('g', 'Grep', { pattern: 'foo' }, true, 's'), tool('r', 'Read', { file_path: '/a.ts' }, null, 's')]
    expect(currentActivity(items)).toEqual({ label: 'Subagent · Read', detail: '/a.ts' })
    expect(currentActivity(items.slice(0, 3))).toEqual({ label: 'Subagent', detail: 'Cerca i test' })
  })
  it('streaming text is writing; between steps or at the start it is working', () => {
    expect(currentActivity([user, { kind: 'assistant', id: 'x', text: 'Ecco' }]).label).toBe('Sta scrivendo')
    expect(currentActivity([user, tool('a', 'Bash', { command: 'ls' }, true)])).toEqual({ label: 'Sta lavorando', detail: '' })
    expect(currentActivity([user])).toEqual({ label: 'Sta lavorando', detail: '' })
    expect(currentActivity([])).toEqual({ label: 'Sta lavorando', detail: '' })
  })
})
