// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { countIn, findIn, rangesIn } from './text'

describe('findIn', () => {
  it('trova tutte le occorrenze senza distinguere maiuscole per default', () => {
    expect(findIn('Ciao ciao CIAO', 'ciao', false)).toEqual([0, 5, 10])
  })
  it('distingue maiuscole quando richiesto', () => {
    expect(findIn('Ciao ciao CIAO', 'ciao', true)).toEqual([5])
  })
  it('non sovrappone le occorrenze', () => {
    expect(findIn('aaaa', 'aa', false)).toEqual([0, 2])
  })
  it('testo cercato vuoto: nessuna occorrenza', () => {
    expect(findIn('abc', '', false)).toEqual([])
    expect(countIn('abc', '', false)).toBe(0)
  })
  it('i caratteri speciali sono letterali', () => {
    expect(findIn('a.b a*b (x)', '(x)', false)).toEqual([8])
    expect(countIn('a.b axb', 'a.b', false)).toBe(1)
  })
})

describe('rangesIn', () => {
  const host = (html: string) => {
    const d = document.createElement('div')
    d.innerHTML = html
    document.body.replaceChildren(d)
    return d
  }

  it('trova le occorrenze anche a cavallo di più nodi di testo', () => {
    const d = host('<p>uno <b>du</b>e tre</p>')
    const r = rangesIn(d, 'due', false)
    expect(r.map((x) => x.toString())).toEqual(['due'])
  })
  it('più occorrenze nello stesso nodo, nell\'ordine della pagina', () => {
    const d = host('<p>foo bar foo</p><p>Foo</p>')
    expect(rangesIn(d, 'foo', false).length).toBe(3)
    expect(rangesIn(d, 'foo', true).length).toBe(2)
  })
  it('non attraversa i blocchi: «a» a fine paragrafo e «b» all\'inizio del seguente non fanno «ab»', () => {
    const d = host('<p>xa</p><p>by</p>')
    expect(rangesIn(d, 'ab', false)).toEqual([])
  })
  it('ignora script, stili e la barra di ricerca stessa', () => {
    const d = host('<style>.foo{}</style><div data-find-ignore><input value="foo">foo</div><span>foo</span>')
    expect(rangesIn(d, 'foo', false).length).toBe(1)
  })
})
