import type { UnlistenFn } from '@tauri-apps/api/event'
import { listenProject } from '../events'
import { browserActivate, browserCreate, browserGo, browserTabs } from '../ipc'
import { errorText } from '../errors'
import { normalizeAddress } from '../browser/address'
import type { BrowserTab } from '../types'
import { browserKey, editor } from './editor.svelte'

/** Schede del browser interno (le pagine vivono nel core, `src-tauri/src/browser/`): eventi del core → schede
 *  dell'editor, e le azioni della barra dell'indirizzo. */
class BrowserStore {
  private unlisten: UnlistenFn[] = []
  private generation = 0
  private stopActive: (() => void) | null = null
  /** Cresce a ogni richiesta di ⌘L: la scheda browser in vista mette il fuoco nella barra dell'indirizzo. */
  addressRequests = $state(0)

  async start(projectId: string) {
    this.stop()
    const gen = ++this.generation
    const subs = await Promise.all([
      listenProject<BrowserTab>('browser:state', projectId, (ev) => editor.updateBrowser(ev.payload)),
      // aperta dal core: da Claude (`browser_open`) o da un link `target=_blank`
      listenProject<BrowserTab>('browser:opened', projectId, (ev) => {
        editor.addBrowser(ev.payload)
        void this.catchUp()
      }),
      listenProject<{ id: string }>('browser:front', projectId, (ev) => {
        const key = browserKey(ev.payload.id)
        if (editor.tabs.some((t) => t.key === key)) editor.active = key
      }),
      listenProject<{ id: string }>('browser:closed', projectId, (ev) => editor.removeBrowser(ev.payload.id)),
    ])
    if (gen !== this.generation) return subs.forEach((u) => u())
    this.unlisten = subs
    // il core sa sempre quale scheda browser è in vista: gli strumenti di Claude senza `tab` agiscono su quella
    this.stopActive = $effect.root(() => {
      $effect(() => {
        const id = editor.activeTab?.browser?.id ?? null
        void Promise.resolve(browserActivate(id)).catch(() => {})
      })
    })
  }

  stop() {
    this.generation++
    this.unlisten.forEach((u) => u())
    this.unlisten = []
    this.stopActive?.()
    this.stopActive = null
  }

  /** Scheda vuota con la barra dell'indirizzo; la pagina nasce al primo indirizzo. */
  newTab(): string {
    return editor.addBrowser(null)
  }

  /** Apre `address` (scritto come nella barra) in una nuova scheda attiva. */
  async open(address: string) {
    const url = normalizeAddress(address)
    if (!url) return
    editor.addBrowser(await browserCreate(url))
    void this.catchUp()
  }

  /** Porta in primo piano la scheda che mostra già `url` (anche con query o percorso in più), se no la apre. */
  async reveal(url: string) {
    const open = editor.tabs.find((t) => t.browser?.url?.startsWith(url))
    if (open) editor.active = open.key
    else await this.open(url)
  }

  /** Gli eventi `browser:state` arrivati prima che la scheda fosse nell'editor sono andati persi: si rilegge lo
   *  stato di tutte le schede dal core. */
  private async catchUp() {
    const tabs = await Promise.resolve(browserTabs()).catch(() => [] as BrowserTab[])
    for (const t of tabs ?? []) editor.updateBrowser(t)
  }

  /** Invio nella barra dell'indirizzo della scheda `key`. */
  async submit(key: string, address: string) {
    const url = normalizeAddress(address)
    const t = editor.tabs.find((x) => x.key === key)
    if (!url || !t?.browser) return
    try {
      if (t.browser.id) await browserGo(t.browser.id, url)
      else {
        editor.bindBrowser(key, await browserCreate(url))
        void this.catchUp()
      }
    } catch (e) {
      editor.browserError(key, errorText(e))
    }
  }

  /** `back`, `forward`, `reload`, `stop`. */
  async go(key: string, target: 'back' | 'forward' | 'reload' | 'stop') {
    const id = editor.tabs.find((x) => x.key === key)?.browser?.id
    if (!id) return
    try {
      await browserGo(id, target)
    } catch (e) {
      editor.browserError(key, errorText(e))
    }
  }
}

export const browser = new BrowserStore()
