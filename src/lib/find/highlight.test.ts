// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { paint, unpaint } from './highlight'

class FakeHighlight {
  ranges: Range[]
  constructor(...r: Range[]) {
    this.ranges = r
  }
}

const reg = new Map<string, FakeHighlight>()
beforeEach(() => {
  reg.clear()
  vi.stubGlobal('Highlight', FakeHighlight)
  vi.stubGlobal('CSS', { highlights: reg })
})
afterEach(() => {
  unpaint('a')
  unpaint('b')
  vi.unstubAllGlobals()
})

const range = () => document.createRange()

describe('evidenziazione delle occorrenze', () => {
  it('tutte le occorrenze in «ca-find», quella attiva in «ca-find-active»', () => {
    const r1 = range()
    const r2 = range()
    paint('a', [r1, r2], r2)
    expect(reg.get('ca-find')?.ranges).toEqual([r1, r2])
    expect(reg.get('ca-find-active')?.ranges).toEqual([r2])
  })

  it('due riquadri insieme: le evidenziazioni si sommano, toglierne uno lascia l\'altro', () => {
    const r1 = range()
    const r2 = range()
    paint('a', [r1], null)
    paint('b', [r2], r2)
    expect(reg.get('ca-find')?.ranges.length).toBe(2)
    unpaint('b')
    expect(reg.get('ca-find')?.ranges).toEqual([r1])
    expect(reg.get('ca-find-active')?.ranges ?? []).toEqual([])
  })

  it('senza l\'API del browser non fa nulla', () => {
    vi.stubGlobal('CSS', undefined)
    expect(() => paint('a', [range()], null)).not.toThrow()
    expect(() => unpaint('a')).not.toThrow()
  })
})
