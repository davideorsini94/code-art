import { isSafeLink, openExternal } from '../external'
import { browser } from '../stores/browser.svelte'

type Opts = { internal?: boolean }

/** Click su un link dentro markdown sanificato: mai navigare la WebView dell'app. Solo http(s): con `internal` (la
 *  chat) un clic apre il browser interno e ⌘-clic il browser di sistema; altrove sempre il browser di sistema. */
function openLink(e: MouseEvent, opts: Opts) {
  const a = (e.target as Element | null)?.closest?.('a')
  if (!a) return
  e.preventDefault()
  const href = a.getAttribute('href')
  if (!href) return
  if (opts.internal && !e.metaKey && e.button === 0 && isSafeLink(href)) void browser.open(href.trim()).catch(() => openExternal(href))
  else openExternal(href)
}

/** Azione Svelte: intercetta click e click centrale sui link del nodo. Da usare su ogni contenitore di `renderMarkdown`. */
export function links(node: HTMLElement, opts: Opts = {}) {
  const handler = (e: MouseEvent) => openLink(e, opts)
  node.addEventListener('click', handler)
  node.addEventListener('auxclick', handler)
  return {
    destroy() {
      node.removeEventListener('click', handler)
      node.removeEventListener('auxclick', handler)
    },
  }
}
