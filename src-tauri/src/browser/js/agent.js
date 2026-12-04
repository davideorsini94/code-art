// Strumenti di Claude dentro una pagina del browser interno di Code Art. Gira nel mondo JavaScript isolato
// (`WKContentWorld` "codeart"): la pagina non vede né altera queste funzioni né i riferimenti agli elementi.
// Si installa una volta per documento in `globalThis.__codeart`; il core chiama `__codeart.<operazione>(argomenti)`.
// Gli errori sono messaggi in italiano pensati per Claude. Test: src/lib/browser/agent-js.test.ts.
globalThis.__codeart ??= (() => {
  const MAX_LINES = 1500
  const MAX_FIND = 20
  const GONE = 'elemento non più nella pagina: rileggi la pagina'
  const refs = new Map() // "ref_N" -> WeakRef(elemento)
  const ids = new WeakMap() // elemento -> "ref_N"
  let next = 0

  const INTERACTIVE_ROLES = new Set(['button', 'link', 'textbox', 'searchbox', 'checkbox', 'radio', 'combobox', 'listbox', 'option', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'tab', 'switch', 'slider', 'spinbutton', 'treeitem'])
  const LANDMARKS = { NAV: 'navigation', MAIN: 'main', HEADER: 'banner', FOOTER: 'contentinfo', ASIDE: 'complementary', FORM: 'form', DIALOG: 'dialog' }

  function refOf(el) {
    let id = ids.get(el)
    if (!id) {
      id = `ref_${++next}`
      ids.set(el, id)
    }
    refs.set(id, new WeakRef(el))
    return id
  }

  function resolve(ref) {
    const el = refs.get(String(ref))?.deref()
    if (!el || !el.isConnected) throw new Error(GONE)
    return el
  }

  function hidden(el) {
    for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
      if (n.hidden || n.getAttribute('aria-hidden') === 'true') return true
      const s = getComputedStyle(n)
      if (s.display === 'none' || s.visibility === 'hidden') return true
    }
    return false
  }

  function role(el) {
    const explicit = el.getAttribute('role')
    if (explicit) return explicit.split(/\s+/)[0]
    const tag = el.tagName
    if (tag === 'A' && el.hasAttribute('href')) return 'link'
    if (tag === 'BUTTON' || tag === 'SUMMARY') return 'button'
    if (tag === 'SELECT') return 'combobox'
    if (tag === 'TEXTAREA') return 'textbox'
    if (tag === 'INPUT') {
      const t = (el.getAttribute('type') || 'text').toLowerCase()
      if (t === 'hidden') return null
      if (['button', 'submit', 'reset', 'image'].includes(t)) return 'button'
      if (t === 'checkbox' || t === 'radio') return t
      if (t === 'search') return 'searchbox'
      if (t === 'range') return 'slider'
      if (t === 'number') return 'spinbutton'
      return 'textbox'
    }
    if (/^H[1-6]$/.test(tag)) return 'heading'
    if (tag === 'IMG') return el.getAttribute('alt') ? 'img' : null
    if (el.isContentEditable && !el.parentElement?.isContentEditable) return 'textbox'
    return LANDMARKS[tag] || null
  }

  const clean = (s, max = 100) => {
    const t = String(s || '').replace(/\s+/g, ' ').trim()
    return t.length > max ? `${t.slice(0, max - 1)}…` : t
  }

  function name(el) {
    const aria = el.getAttribute('aria-label')
    if (aria) return clean(aria)
    const by = el.getAttribute('aria-labelledby')
    if (by) {
      const t = by.split(/\s+/).map((id) => document.getElementById(id)?.textContent || '').join(' ')
      if (t.trim()) return clean(t)
    }
    if (el.id) {
      const label = document.querySelector(`label[for="${CSS.escape(el.id)}"]`)
      if (label?.textContent?.trim()) return clean(label.textContent)
    }
    const wrap = el.closest('label')
    if (wrap && wrap !== el && wrap.textContent?.trim()) return clean(wrap.textContent)
    for (const a of ['alt', 'title', 'placeholder']) {
      const v = el.getAttribute(a)
      if (v) return clean(v)
    }
    if (el.tagName === 'INPUT' && ['button', 'submit', 'reset'].includes((el.getAttribute('type') || '').toLowerCase())) return clean(el.value)
    return clean(el.innerText ?? el.textContent)
  }

  function isInteractive(el, r) {
    return INTERACTIVE_ROLES.has(r) || (r === null && (el.hasAttribute('onclick') || el.tabIndex >= 0 && el.hasAttribute('tabindex')))
  }

  /** Testo proprio di un elemento (non dei figli che sono elementi), per paragrafi e celle. */
  function ownText(el) {
    let t = ''
    for (const n of el.childNodes) if (n.nodeType === 3) t += n.textContent
    return clean(t)
  }

  function describe(el, r) {
    const n = name(el)
    let line = `${r}${n ? ` "${n}"` : ''}`
    if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') {
      const t = (el.getAttribute('type') || '').toLowerCase()
      if (t === 'checkbox' || t === 'radio') line += el.checked ? ' (selezionato)' : ''
      else if (t !== 'password' && el.value) line += ` valore="${clean(el.value, 60)}"`
    }
    if (r === 'heading') line += ` (h${el.tagName.slice(1) || '?'})`.replace(' (h?)', '')
    if (el.disabled) line += ' (disattivato)'
    return line
  }

  function walk(root, interactiveOnly, visit) {
    const lines = []
    const go = (el, depth) => {
      if (lines.length >= MAX_LINES) return
      if (el.nodeType !== 1 || ['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'SVG'].includes(el.tagName.toUpperCase())) return
      if (hidden(el)) return
      const r = role(el)
      const interactive = isInteractive(el, r)
      let shown = false
      if (interactive) {
        lines.push(`${'  '.repeat(depth)}${describe(el, r || 'clickable')} [${refOf(el)}]`)
        shown = true
      } else if (!interactiveOnly && r) {
        lines.push(`${'  '.repeat(depth)}${describe(el, r)}`)
        shown = true
      } else if (!interactiveOnly && ['P', 'LI', 'TD', 'TH', 'DD', 'DT', 'BLOCKQUOTE', 'PRE', 'LABEL', 'SPAN', 'DIV'].includes(el.tagName)) {
        const t = ownText(el)
        if (t) lines.push(`${'  '.repeat(depth)}text "${t}"`)
      }
      if (visit) visit(el, r, interactive)
      // dentro un elemento interattivo non si scende (il suo nome riassume il contenuto)
      if (interactive) return
      for (const c of el.children) go(c, depth + (shown ? 1 : 0))
      if (el.shadowRoot) for (const c of el.shadowRoot.children) go(c, depth + 1)
    }
    go(root, 0)
    if (lines.length >= MAX_LINES) lines.push(`… (pagina tagliata a ${MAX_LINES} righe: usa browser_find per cercare un elemento)`)
    return lines
  }

  function readPage({ interactive = false } = {}) {
    const lines = walk(document.body, interactive)
    const head = `${document.title ? `Pagina: ${clean(document.title, 200)}\n` : ''}URL: ${location.href}`
    return `${head}\n${lines.join('\n') || '(nessun elemento)'}`
  }

  function find(query) {
    const q = String(query || '').toLowerCase().trim()
    if (!q) throw new Error('scrivi cosa cercare')
    const hits = []
    walk(document.body, false, (el, r, interactive) => {
      if (hits.length >= MAX_FIND || !(interactive || r)) return
      const text = `${r || ''} ${name(el)}`.toLowerCase()
      if (text.includes(q)) hits.push(`${describe(el, r || 'clickable')} [${refOf(el)}]`)
    })
    return hits.length ? hits.join('\n') : `nessun elemento contiene "${query}"`
  }

  function getText() {
    const main = document.querySelector('main, [role="main"], article') || document.body
    // innerText rispetta il layout (righe e paragrafi); senza, tutto su una riga
    if (typeof main.innerText === 'string') return main.innerText.replace(/[ \t\f\v\r]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim()
    return (main.textContent || '').replace(/\s+/g, ' ').trim()
  }

  function center(el) {
    el.scrollIntoView?.({ block: 'center', inline: 'center' })
    const r = el.getBoundingClientRect()
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
  }

  function mouse(el, type, at) {
    const init = { bubbles: true, cancelable: true, composed: true, clientX: at.x, clientY: at.y, button: 0, buttons: type.endsWith('down') ? 1 : 0 }
    const Ctor = type.startsWith('pointer') && typeof PointerEvent === 'function' ? PointerEvent : MouseEvent
    el.dispatchEvent(new Ctor(type, type.startsWith('pointer') ? { ...init, pointerType: 'mouse', isPrimary: true } : init))
  }

  function click({ ref, x, y } = {}) {
    let el
    let at
    if (ref) {
      el = resolve(ref)
      at = center(el)
    } else if (Number.isFinite(x) && Number.isFinite(y)) {
      el = document.elementFromPoint(x, y)
      at = { x, y }
      if (!el) throw new Error(`nessun elemento nel punto (${x}, ${y})`)
    } else throw new Error('serve un ref oppure x e y')
    for (const t of ['pointerover', 'mouseover', 'pointerdown', 'mousedown']) mouse(el, t, at)
    if (typeof el.focus === 'function') el.focus({ preventScroll: true })
    for (const t of ['pointerup', 'mouseup']) mouse(el, t, at)
    el.click()
    return `cliccato: ${describe(el, role(el) || el.tagName.toLowerCase())}`
  }

  function editable(el) {
    return el && (el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && role(el) !== 'button' && !['checkbox', 'radio'].includes((el.type || '').toLowerCase())))
  }

  function type({ text, ref } = {}) {
    const el = ref ? resolve(ref) : document.activeElement
    if (!el || el === document.body) throw new Error('nessun elemento a fuoco: indica un ref')
    el.focus?.({ preventScroll: true })
    const value = String(text ?? '')
    if (editable(el)) {
      const start = el.selectionStart ?? el.value.length
      const end = el.selectionEnd ?? el.value.length
      el.setRangeText(value, start, end, 'end')
      el.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: value }))
      el.dispatchEvent(new Event('change', { bubbles: true }))
    } else if (el.isContentEditable) {
      if (!document.execCommand?.('insertText', false, value)) {
        el.append(document.createTextNode(value))
        el.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: value }))
      }
    } else throw new Error(`non si può scrivere in: ${describe(el, role(el) || el.tagName.toLowerCase())}`)
    return `scritto in: ${describe(el, role(el) || 'textbox')}`
  }

  const FOCUSABLE = 'a[href], button, input:not([type="hidden"]), select, textarea, summary, [tabindex]:not([tabindex="-1"]), [contenteditable=""], [contenteditable="true"]'

  function moveFocus(back) {
    const all = [...document.querySelectorAll(FOCUSABLE)].filter((e) => !e.disabled && !hidden(e))
    if (!all.length) return
    const i = all.indexOf(document.activeElement)
    const n = back ? (i <= 0 ? all.length - 1 : i - 1) : (i + 1) % all.length
    all[n].focus()
  }

  function press(token) {
    const parts = token.split('+')
    const key = parts.pop()
    const mods = new Set(parts.map((p) => p.toLowerCase()))
    const named = { enter: 'Enter', tab: 'Tab', escape: 'Escape', esc: 'Escape', backspace: 'Backspace', delete: 'Delete', space: ' ', arrowup: 'ArrowUp', arrowdown: 'ArrowDown', arrowleft: 'ArrowLeft', arrowright: 'ArrowRight', home: 'Home', end: 'End', pageup: 'PageUp', pagedown: 'PageDown' }
    const k = named[key.toLowerCase()] || key
    const el = document.activeElement || document.body
    const init = { key: k, bubbles: true, cancelable: true, composed: true, metaKey: mods.has('cmd') || mods.has('meta'), ctrlKey: mods.has('ctrl'), altKey: mods.has('alt') || mods.has('option'), shiftKey: mods.has('shift') }
    const go = el.dispatchEvent(new KeyboardEvent('keydown', init))
    if (go) {
      // le azioni predefinite che un evento sintetico non scatena da solo
      if (k === 'Enter') {
        if (editable(el) && el.tagName === 'INPUT' && el.form) el.form.requestSubmit()
        else if (el.tagName === 'A' || role(el) === 'button') el.click()
      } else if (k === 'Tab') moveFocus(init.shiftKey)
      else if (k === 'Backspace' && editable(el)) {
        const s = el.selectionStart ?? el.value.length
        const e = el.selectionEnd ?? s
        if (s !== e || s > 0) {
          el.setRangeText('', s === e ? s - 1 : s, e, 'end')
          el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward' }))
        }
      } else if (k.toLowerCase() === 'a' && init.metaKey && editable(el)) el.select()
    }
    el.dispatchEvent(new KeyboardEvent('keyup', init))
  }

  function key({ keys } = {}) {
    const tokens = String(keys || '').split(/\s+/).filter(Boolean)
    if (!tokens.length) throw new Error('nessun tasto indicato')
    tokens.forEach(press)
    return `tasti premuti: ${tokens.join(' ')}`
  }

  function scroll({ direction, ref, amount = 1 } = {}) {
    const down = direction !== 'up'
    const target = ref ? resolve(ref) : null
    const height = target ? target.clientHeight : window.innerHeight
    const top = (down ? 1 : -1) * Math.max(1, Number(amount) || 1) * Math.round(height * 0.8)
    if (target) target.scrollBy({ top })
    else window.scrollBy({ top })
    return `scorso ${down ? 'giù' : 'su'}`
  }

  return { readPage, find, getText, click, type, key, scroll }
})()
