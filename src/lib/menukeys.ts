import { palette } from './palette/state.svelte'
import { browser } from './stores/browser.svelte'

/** Scorciatoie che arrivano dalle voci del menu nativo (`projects::build_menu`, evento `menu:key`): così valgono
 *  anche con la tastiera dentro una pagina del browser interno, dove i `keydown` non arrivano alla pagina dell'app.
 *  Con il fuoco nella pagina dell'app li gestiscono prima i suoi ascoltatori (e il menu non scatta). */
export type MenuKey = 'palette-files' | 'palette-commands' | 'palette-all' | 'browser-new' | 'browser-address' | 'edit-copy' | 'edit-cut' | 'edit-paste'

/** ⌘C, ⌘X e ⌘V presi dal core per chi li ha chiesti (`editKeysClaim`): tornano tasti sull'elemento con il fuoco. */
const press = (key: string) =>
  void document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key, code: `Key${key.toUpperCase()}`, metaKey: true, bubbles: true, cancelable: true }))

export function runMenuKey(key: MenuKey) {
  switch (key) {
    case 'palette-files':
      return palette.show('files')
    case 'palette-commands':
      return palette.show('commands')
    case 'palette-all':
      return palette.show('all')
    case 'browser-new':
      return void browser.newTab()
    case 'edit-copy':
      return press('c')
    case 'edit-cut':
      return press('x')
    case 'edit-paste':
      return press('v')
    case 'browser-address':
      browser.addressRequests++
      return
  }
}
