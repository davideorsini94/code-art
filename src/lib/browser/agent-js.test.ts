// @vitest-environment jsdom
// Script che gli strumenti di Claude eseguono nelle pagine del browser interno, nel mondo JavaScript isolato
// (src-tauri/src/browser/js/agent.js, incluso dal core con include_str!).
import { beforeEach, describe, expect, it } from 'vitest'
import source from '../../../src-tauri/src/browser/js/agent.js?raw'
import consoleSource from '../../../src-tauri/src/browser/js/console.js?raw'

type Agent = {
  readPage: (o?: { interactive?: boolean }) => string
  find: (q: string) => string
  getText: () => string
  click: (o: { ref?: string; x?: number; y?: number }) => string
  type: (o: { text: string; ref?: string }) => string
  key: (o: { keys: string }) => string
  scroll: (o: { direction: 'up' | 'down'; ref?: string; amount?: number }) => string
}

function install(): Agent {
  delete (globalThis as { __codeart?: Agent }).__codeart
  new Function(source)()
  return (globalThis as unknown as { __codeart: Agent }).__codeart
}

let agent: Agent
beforeEach(() => {
  document.body.innerHTML = ''
  agent = install()
})

const page = (html: string) => (document.body.innerHTML = html)

describe('agent.js', () => {
  it('readPage lists roles and names; interactive elements get refs', () => {
    page('<main><h1>Titolo</h1><p>Testo di prova</p><button>Invia</button><a href="/x">Vai</a><input aria-label="Email"></main>')
    const all = agent.readPage()
    expect(all).toContain('heading "Titolo"')
    expect(all).toContain('text "Testo di prova"')
    expect(all).toMatch(/button "Invia" \[ref_\d+\]/)
    expect(all).toMatch(/link "Vai" \[ref_\d+\]/)
    expect(all).toMatch(/textbox "Email" \[ref_\d+\]/)
    const only = agent.readPage({ interactive: true })
    expect(only).not.toContain('Titolo')
    expect(only.split('\n').filter((l) => l.includes('[ref_'))).toHaveLength(3)
    expect(only).toContain('URL: ')
  })

  it('readPage skips what is hidden', () => {
    page('<button hidden>Nascosto</button><div style="display:none"><button>Anche</button></div><button aria-hidden="true">No</button><button>Sì</button>')
    const out = agent.readPage({ interactive: true })
    expect(out).toContain('"Sì"')
    expect(out).not.toMatch(/Nascosto|Anche|"No"/)
  })

  it('names come from labels, placeholders and alt text', () => {
    page('<label for="u">Utente</label><input id="u"><input placeholder="Cerca"><img alt="Logo"><textarea aria-labelledby="l"></textarea><span id="l">Nota</span>')
    const out = agent.readPage()
    expect(out).toContain('textbox "Utente"')
    expect(out).toContain('textbox "Cerca"')
    expect(out).toContain('img "Logo"')
    expect(out).toContain('textbox "Nota"')
  })

  it('find returns refs of what matches, case-insensitive, at most 20', () => {
    page('<button>Invia modulo</button><a href="#">altro</a>' + '<button>riga</button>'.repeat(30))
    expect(agent.find('INVIA')).toMatch(/button "Invia modulo" \[ref_\d+\]/)
    expect(agent.find('riga').trim().split('\n')).toHaveLength(20)
    expect(agent.find('niente di simile')).toContain('nessun elemento')
  })

  it('a ref that is no longer in the page is a readable error', () => {
    page('<button>Invia</button>')
    const ref = agent.readPage({ interactive: true }).match(/ref_\d+/)![0]
    document.querySelector('button')!.remove()
    expect(() => agent.click({ ref })).toThrow('elemento non più nella pagina: rileggi la pagina')
    expect(() => agent.click({ ref: 'ref_999' })).toThrow('elemento non più nella pagina: rileggi la pagina')
  })

  it('click on a ref fires the element click', () => {
    page('<button>Invia</button>')
    let clicks = 0
    document.querySelector('button')!.addEventListener('click', () => clicks++)
    const ref = agent.find('invia').match(/ref_\d+/)![0]
    agent.click({ ref })
    expect(clicks).toBe(1)
  })

  it('getText prefers the main content', () => {
    page('<nav>Menu Menu</nav><main><h1>Articolo</h1><p>Corpo   del\n testo</p></main><footer>Piede</footer>')
    const t = agent.getText()
    expect(t).toContain('Articolo')
    expect(t).toContain('Corpo del testo')
    expect(t).not.toContain('Piede')
  })

  it('type sets the value of a field and fires input and change', () => {
    page('<input aria-label="Nome">')
    const input = document.querySelector('input')!
    const seen: string[] = []
    input.addEventListener('input', () => seen.push('input'))
    input.addEventListener('change', () => seen.push('change'))
    const ref = agent.find('nome').match(/ref_\d+/)![0]
    agent.type({ ref, text: 'ciao' })
    expect(input.value).toBe('ciao')
    expect(seen).toEqual(['input', 'change'])
    agent.type({ text: ' mondo' }) // nell'elemento a fuoco
    expect(input.value).toBe('ciao mondo')
  })

  it('Enter in a field submits its form; Tab moves the focus', () => {
    page('<form><input aria-label="Q"><button>Vai</button></form><input aria-label="Dopo">')
    let submitted = 0
    document.querySelector('form')!.addEventListener('submit', (e) => {
      e.preventDefault()
      submitted++
    })
    const ref = agent.find('q').match(/ref_\d+/)![0]
    agent.type({ ref, text: 'x' })
    agent.key({ keys: 'Enter' })
    expect(submitted).toBe(1)
    agent.key({ keys: 'Tab' })
    expect(document.activeElement).toBe(document.querySelector('button'))
  })

  it('scroll moves the page by screens, down or up', () => {
    const calls: number[] = []
    window.scrollBy = ((o: ScrollToOptions) => void calls.push(o.top ?? 0)) as typeof window.scrollBy
    expect(agent.scroll({ direction: 'down' })).toContain('giù')
    expect(agent.scroll({ direction: 'up', amount: 2 })).toContain('su')
    expect(calls[0]).toBeGreaterThan(0)
    expect(calls[1]).toBe(-2 * calls[0])
  })
})

describe('console.js', () => {
  it('keeps console messages and uncaught errors, readable through a function the page cannot replace', () => {
    new Function(consoleSource)()
    new Function(consoleSource)() // una seconda iniezione non raddoppia i messaggi
    const read = () => (window as unknown as { __codeartConsole: () => { level: string; text: string }[] }).__codeartConsole()
    console.warn('attenzione', { n: 1 })
    console.error(new Error('rotto'))
    window.dispatchEvent(new ErrorEvent('error', { message: 'boom', filename: 'app.js', lineno: 3 }))
    expect(read()).toEqual([
      { level: 'warn', text: 'attenzione {"n":1}' },
      { level: 'error', text: 'Error: rotto' },
      { level: 'error', text: 'boom (app.js:3)' },
    ])
    expect(() => Object.assign(window, { __codeartConsole: () => [] })).toThrow()
  })
})
