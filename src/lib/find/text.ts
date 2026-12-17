/** Ricerca letterale (niente espressioni regolari) nel testo e nella pagina, per la barra ⌘F. */

const fold = (s: string, cs: boolean) => (cs ? s : s.toLowerCase())

/** Posizioni delle occorrenze di `q` in `text`, senza sovrapposizioni. */
export function findIn(text: string, q: string, caseSensitive: boolean): number[] {
  if (!q) return []
  const t = fold(text, caseSensitive)
  const n = fold(q, caseSensitive)
  const out: number[] = []
  for (let i = t.indexOf(n); i !== -1; i = t.indexOf(n, i + n.length)) out.push(i)
  return out
}

export const countIn = (text: string, q: string, caseSensitive: boolean) => findIn(text, q, caseSensitive).length

const BLOCK = 'p,div,li,pre,blockquote,h1,h2,h3,h4,h5,h6,td,th,tr,table,ul,ol,section,article,header,footer,details,summary,dt,dd'
const SKIP = 'script,style,textarea,input,select,button,[data-find-ignore],[aria-hidden="true"]'

/** Intervalli della pagina con le occorrenze di `q` dentro `root`, nell'ordine del documento. Un'occorrenza può
 *  attraversare più nodi di testo dello stesso blocco (grassetto, codice in linea), mai due blocchi diversi. */
export function rangesIn(root: Node, q: string, caseSensitive: boolean): Range[] {
  if (!q) return []
  const doc = root.ownerDocument ?? (root as Document)
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => (n.parentElement?.closest(SKIP) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  })
  // testo di un blocco alla volta, con l'inizio di ogni nodo nel testo concatenato
  const out: Range[] = []
  let nodes: { node: Text; start: number }[] = []
  let text = ''
  let block: Element | null = null
  const flush = () => {
    for (const at of findIn(text, q, caseSensitive)) {
      const end = at + q.length
      const a = locate(nodes, at, false)
      const b = locate(nodes, end, true)
      const r = doc.createRange()
      r.setStart(a.node, a.offset)
      r.setEnd(b.node, b.offset)
      out.push(r)
    }
    nodes = []
    text = ''
  }
  for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
    const b = n.parentElement?.closest(BLOCK) ?? null
    if (b !== block) {
      flush()
      block = b
    }
    nodes.push({ node: n, start: text.length })
    text += n.data
  }
  flush()
  return out
}

/** Nodo e posizione dell'indice `i` del testo concatenato; `end` = preferisce la fine del nodo precedente. */
function locate(nodes: { node: Text; start: number }[], i: number, end: boolean) {
  for (let k = nodes.length - 1; k >= 0; k--) {
    const { node, start } = nodes[k]
    if (end ? i > start : i >= start) return { node, offset: i - start }
  }
  return { node: nodes[0].node, offset: 0 }
}
