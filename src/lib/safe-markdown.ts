import DOMPurify from 'dompurify'
import { Marked } from 'marked'

/**
 * Unico punto da cui può nascere HTML per `{@html}`: markdown non fidato (risposte, piani) -> HTML sanificato.
 * - l'HTML grezzo nel sorgente non viene interpretato: scartato (i tag nudi come `<String>` restano visibili come testo);
 * - le immagini non vengono caricate (niente richieste di rete dall'interfaccia): resta il testo alternativo,
 *   salvo con un `resolveImage` che restituisca un URL `blob:` (anteprima markdown dei file del progetto);
 * - con `colors` (solo anteprima dei file .md) i contenitori `span`, `font`, `div`, `p` e `center` si riscrivono da zero
 *   tenendo il solo colore di testo e sfondo, di forma verificata (mai `url()`, mai altre proprietà o attributi);
 * - sopravvivono solo link http: e https: (gli unici che il permesso dell'opener lascia aprire), con rel="noopener noreferrer".
 */
const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')

/** Un tag nudo senza attributi (`<String>`, `</b>`) si mostra come testo; qualunque altro HTML grezzo viene scartato. */
const BARE_TAG = /^<\/?[A-Za-z][\w-]*>$/

/** Risolutore di immagini del render in corso (il parse è sincrono: una variabile di modulo basta). */
let resolver: ((href: string) => string | null) | undefined

/** Colori del testo nel render in corso (come `resolver`). */
let colors = false

// nome, esadecimale o rgb()/hsl() con soli numeri: niente `url()`, `var()` o altre funzioni
const COLOR = String.raw`(?:[a-z]{3,30}|#[0-9a-f]{3,8}|(?:rgb|hsl)a?\([\d\s.,%/a-z-]{1,60}\))`
const COLOR_RE = new RegExp(`^${COLOR}$`, 'i')
/** L'unica forma di `style` ammessa in uscita: quella scritta da `colorStyle`. */
const STYLE_RE = new RegExp(`^(?:color:${COLOR})?;?(?:background-color:${COLOR})?$`, 'i')
// `p` diventa `div`: un paragrafo non può contenere quelli generati dal markdown al suo interno
const COLOR_TAGS: Record<string, string> = { span: 'span', font: 'span', div: 'div', p: 'div', center: 'div' }
const ATTR = String.raw`(?:"[^"]*"|'[^']*'|[^'"<>])*`
const TAG_RE = new RegExp(`<(/?)([a-z][\\w-]*)(${ATTR})>`, 'gi')

const attr = (attrs: string, name: string) => {
  const m = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i').exec(attrs)
  return m ? (m[1] ?? m[2] ?? m[3] ?? '') : ''
}

function colorStyle(tag: string, attrs: string): string {
  let text = tag === 'font' ? attr(attrs, 'color').trim() : ''
  let back = ''
  for (const decl of attr(attrs, 'style').split(';')) {
    const i = decl.indexOf(':')
    const prop = decl.slice(0, i).trim().toLowerCase()
    const value = decl.slice(i + 1).replace(/!\s*important\s*$/i, '').trim()
    if (prop === 'color') text = value
    else if (prop === 'background-color' || prop === 'background') back = value
  }
  return [COLOR_RE.test(text) ? `color:${text}` : '', COLOR_RE.test(back) ? `background-color:${back}` : ''].filter(Boolean).join(';')
}

/** HTML grezzo di un contenitore colorabile, riscritto con il solo colore; `null` se comincia con un altro tag. */
function coloredHtml(raw: string): string | null {
  const first = /^\s*<\/?([a-z][\w-]*)/i.exec(raw)?.[1]?.toLowerCase()
  if (!first || !COLOR_TAGS[first]) return null
  const src = raw.replace(/<!--[\s\S]*?-->/g, '').replace(/<(script|style|textarea|title|iframe)\b[\s\S]*?<\/\1\s*>/gi, '')
  let out = ''
  let last = 0
  const plain = (s: string) => s.replace(/</g, '&lt;').replace(/>/g, '&gt;')
  for (const m of src.matchAll(TAG_RE)) {
    out += plain(src.slice(last, m.index))
    last = m.index + m[0].length
    const name = m[2].toLowerCase()
    const tag = COLOR_TAGS[name]
    if (!tag) {
      if (name === 'br') out += '<br>'
      continue
    }
    const style = m[1] ? '' : colorStyle(name, m[3])
    out += m[1] ? `</${tag}>` : style ? `<${tag} style="${style}">` : `<${tag}>`
  }
  return out + plain(src.slice(last))
}

const md = new Marked({
  gfm: true,
  breaks: false,
  renderer: {
    html: ({ text }) => (colors ? coloredHtml(text) : null) ?? (BARE_TAG.test(text.trim()) ? escapeHtml(text) : ''),
    image: ({ text, href, title }) => {
      const src = resolver?.(href) ?? null
      if (src === null || !/^blob:/i.test(src)) return escapeHtml(text)
      return `<img src="${escapeHtml(src)}" alt="${escapeHtml(text)}"${title ? ` title="${escapeHtml(title)}"` : ''}>`
    },
    checkbox: ({ checked }) => (checked ? '☑ ' : '☐ '),
  },
})

const purify = DOMPurify(window)
// href: solo http(s); src delle immagini: solo blob: (creato dalla pagina stessa, mai rete)
purify.addHook('uponSanitizeAttribute', (node, data) => {
  if (data.attrName === 'href' && !/^https?:/i.test(data.attrValue)) data.keepAttr = false
  if (data.attrName === 'src' && !(node.tagName === 'IMG' && /^blob:/i.test(data.attrValue))) data.keepAttr = false
  if (data.attrName === 'style' && !(data.attrValue && STYLE_RE.test(data.attrValue))) data.keepAttr = false
})
purify.addHook('afterSanitizeAttributes', (node) => {
  if (node.tagName === 'A') node.setAttribute('rel', 'noopener noreferrer')
})

const CONFIG = {
  ALLOWED_TAGS: [
    'p', 'br', 'hr', 'strong', 'em', 'del', 'code', 'pre', 'blockquote', 'ul', 'ol', 'li', 'a',
    'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'span', 'div', 'img',
  ],
  ALLOWED_ATTR: ['href', 'rel', 'class', 'align', 'src', 'alt', 'title', 'width', 'height', 'style'],
  ALLOWED_URI_REGEXP: /^(?:https?|blob):/i,
  ALLOW_DATA_ATTR: false,
  ALLOW_ARIA_ATTR: false,
}

export type RenderOptions = {
  /** Trasforma l'indirizzo di un'immagine in un URL `blob:`; `null` = scartata (resta il testo alternativo). */
  resolveImage?: (href: string) => string | null
  /** Mostra i colori scritti nel documento (`<span style="color:…">`, `<font color>`). */
  colors?: boolean
}

export function renderMarkdown(src: string, opts?: RenderOptions): string {
  resolver = opts?.resolveImage
  colors = !!opts?.colors
  let raw: string
  try {
    raw = md.parse(src, { async: false }) as string
  } finally {
    resolver = undefined
    colors = false
  }
  return purify.sanitize(raw, CONFIG) as unknown as string
}

