import { describe, expect, it } from 'vitest'
import { chatMatches, rowText, startAt } from './chat'
import type { Row } from '../conv/reduce'
import type { ChatItem } from '../types'

const row = (item: ChatItem): Row => ({ item, children: [] })
const user = (id: string, text: string) => row({ kind: 'user', id, text, images: [] })
const ai = (id: string, text: string) => row({ kind: 'assistant', id, text })
const tool = (id: string) => row({ kind: 'tool', id, name: 'Bash', input: { command: 'grep errore' }, result: 'errore errore', ok: true, parentId: null, filePath: null })

describe('testo cercabile di una riga', () => {
  it('messaggi dell\'utente, risposte e avvisi sì; strumenti e messaggi grezzi no', () => {
    expect(rowText(user('u', 'ciao'))).toBe('ciao')
    expect(rowText(ai('a', 'risposta'))).toBe('risposta')
    expect(rowText(user('n', '[Code Art] soglia raggiunta'))).toBe('soglia raggiunta')
    expect(rowText(tool('t'))).toBe('')
    expect(rowText(row({ kind: 'raw', id: 'r', label: 'x', json: '{"errore":1}' }))).toBe('')
  })

  it('domande e permessi: testo, domande e opzioni', () => {
    const ask = row({
      kind: 'ask', id: 'k', requestId: 'r', askType: 'question', prompt: 'Scegli', options: ['Sì'], answered: false,
      questions: [{ question: 'Quale database?', header: 'DB', multiSelect: false, options: [{ label: 'Postgres', description: 'relazionale' }] }],
    })
    const t = rowText(ask)
    for (const w of ['Scegli', 'Sì', 'Quale database?', 'Postgres', 'relazionale']) expect(t).toContain(w)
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
