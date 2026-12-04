// Console della pagina per `browser_console` di Claude: iniettato all'inizio di ogni documento delle schede del
// browser interno (nel mondo della pagina, dove nascono i messaggi). Tiene gli ultimi 200 messaggi ed errori non
// gestiti dall'ultimo caricamento; si leggono con `window.__codeartConsole()`, che la pagina non può sostituire.
(() => {
  if (Object.prototype.hasOwnProperty.call(window, '__codeartConsole')) return
  const log = []
  const MAX = 200
  const text = (a) => {
    if (typeof a === 'string') return a
    if (a instanceof Error) return `${a.name}: ${a.message}`
    try {
      return JSON.stringify(a)
    } catch {
      return String(a)
    }
  }
  const push = (level, args) => {
    try {
      log.push({ level, text: args.map(text).join(' ').slice(0, 2000) })
      if (log.length > MAX) log.shift()
    } catch {}
  }
  for (const level of ['log', 'info', 'warn', 'error', 'debug']) {
    const original = console[level]
    console[level] = function (...args) {
      push(level, args)
      return original.apply(this, args)
    }
  }
  addEventListener('error', (e) => push('error', [`${e.message || 'errore'}${e.filename ? ` (${e.filename}:${e.lineno})` : ''}`]))
  addEventListener('unhandledrejection', (e) => push('error', [`Promise rifiutata: ${text(e.reason)}`]))
  Object.defineProperty(window, '__codeartConsole', { value: () => log.slice(), enumerable: false, configurable: false, writable: false })
})()
