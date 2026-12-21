// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { Terminal } from '@xterm/xterm'
import { SearchAddon } from '@xterm/addon-search'
import { termOptions } from './options'
import { xtermFind } from '../theme'

// jsdom non ha matchMedia, che xterm usa per seguire la densità dello schermo
window.matchMedia ??= ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })) as unknown as typeof window.matchMedia

describe('termOptions', () => {
  it('permettono la ricerca con le occorrenze evidenziate (⌘F)', async () => {
    const term = new Terminal(termOptions)
    const search = new SearchAddon()
    term.loadAddon(search)
    term.open(document.body.appendChild(document.createElement('div'))) // come nel pannello: la ricerca seleziona l'occorrenza
    const results: { resultIndex: number; resultCount: number }[] = []
    search.onDidChangeResults((r) => results.push(r))
    await new Promise<void>((ok) => term.write('errore uno\r\nok\r\nerrore due\r\n', ok))

    expect(search.findNext('errore', { incremental: true, decorations: xtermFind })).toBe(true)
    expect(results.at(-1)).toEqual({ resultIndex: 0, resultCount: 2 })
    term.dispose()
  })
})
