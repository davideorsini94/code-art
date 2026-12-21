import type { ITerminalOptions } from '@xterm/xterm'
import { xtermTheme } from '../theme'

/** Opzioni di ogni terminale del pannello. */
export const termOptions: ITerminalOptions = {
  theme: xtermTheme,
  allowTransparency: true,
  fontFamily: 'ui-monospace, Menlo, monospace',
  fontSize: 12,
  cursorBlink: true,
  scrollback: 5000,
  macOptionIsMeta: true,
  // le occorrenze evidenziate di ⌘F usano le decorazioni, API «proposta» di xterm: senza, ogni ricerca va in errore
  allowProposedApi: true,
}
