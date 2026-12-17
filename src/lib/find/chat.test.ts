// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { chatMatches, rowCount, startAt } from './chat'
import type { Row } from '../conv/reduce'
import type { ChatItem } from '../types'

const row = (item: ChatItem): Row => ({ item, children: [] })
const user = (id: string, text: string) => row({ kind: 'user', id, text, images: [] })
const ai = (id: string, text: string) => row({ kind: 'assistant', id, text })
const tool = (id: string) => row({ kind: 'tool', id, name: 'Bash', input: { command: 'grep errore' }, result: 'errore errore', ok: true, parentId: null, filePath: null })

describe('occorrenze di una riga, come si vedono sullo schermo', () => {
  it('messaggi dell\'utente e avvisi: il testo così com\'è', () => {
    expect(rowCount(user('u', 'ciao Ciao'), 'ciao', false)).toBe(2)
    expect(rowCount(user('n', '[Code Art] soglia raggiunta'), 'code art', false)).toBe(0)
    expect(rowCount(user('n2', '[Code Art] soglia raggiunta'), 'soglia', false)).toBe(1)
  })

  it('risposte di Claude: il markdown disegnato (non gli indirizzi dei link né gli asterischi)', () => {
    expect(rowCount(ai('a', '[errore](http://x/errore) errore'), 'errore', false)).toBe(2)
    expect(rowCount(ai('b', 'foo **bar**'), 'foo bar', false)).toBe(1)
    expect(rowCount(ai('c', '**grassetto**'), '**', false)).toBe(0)
    expect(rowCount(ai('d', 'uno\n\ndue'), 'unodue', false)).toBe(0)
  })

  it('strumenti e messaggi grezzi no', () => {
    expect(rowCount(tool('t'), 'errore', false)).toBe(0)
    expect(rowCount(row({ kind: 'raw', id: 'r', label: 'x', json: '{"errore":1}' }), 'errore', false)).toBe(0)
  })

  it('domande: testo e domande sì, le opzioni (pulsanti) no', () => {
    const ask = row({
      kind: 'ask', id: 'k', requestId: 'r', askType: 'question', prompt: 'Scegli', options: ['Sì'], answered: false,
      questions: [{ question: 'Quale database?', header: 'DB', multiSelect: false, options: [{ label: 'Postgres', description: 'relazionale' }] }],
    })
    expect(rowCount(ask, 'scegli', false)).toBe(1)
    expect(rowCount(ask, 'database', false)).toBe(1)
    expect(rowCount(ask, 'Postgres', false)).toBe(0)
  })

  it('lo stesso elemento con la stessa ricerca si calcola una volta sola', () => {
    const r = ai('z', 'alfa alfa')
    expect(rowCount(r, 'alfa', false)).toBe(2)
    expect(rowCount(r, 'alfa', true)).toBe(2)
    expect(rowCount(ai('z', 'alfa'), 'alfa', false)).toBe(1) // elemento nuovo (streaming): ricalcolato
  })
})

describe('occorrenze nella conversazione', () => {
  const rows = [user('u1', 'Errore nel build'), tool('t1'), ai('a1', 'Ho corretto l\'errore. Un altro errore resta.'), user('u2', 'grazie')]

  it('una voce per occorrenza, con riga e posizione nella riga', () => {
    expect(chatMatches(rows, 'errore', false)).toEqual([
      { row: 0, nth: 0 },
      { row: 2, nth: 0 },
      { row: 2, nth: 1 },
    ])
  })
  it('maiuscole distinte e testo vuoto', () => {
    expect(chatMatches(rows, 'Errore', true)).toEqual([{ row: 0, nth: 0 }])
    expect(chatMatches(rows, '', false)).toEqual([])
  })
  it('si parte dalla prima occorrenza dalla riga in vista in giù, altrimenti dall\'ultima', () => {
    const m = chatMatches(rows, 'errore', false)
    expect(startAt(m, 0)).toBe(0)
    expect(startAt(m, 1)).toBe(1)
    expect(startAt(m, 3)).toBe(2)
    expect(startAt([], 0)).toBe(-1)
  })
})
