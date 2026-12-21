/** Remote Control delle conversazioni (`/remote-control`): comando, link e stato del collegamento. */

export type RemoteState = 'connecting' | 'connected' | 'disconnected'

/** `/remote-control` o `/rc` come messaggio intero (eventuali parole dopo sono ignorate): non va a Claude. */
export const isRemoteCommand = (text: string) => /^\/(remote-control|rc)(?:[ \t][^\n]*)?$/i.test(text.trim())

/** Il link della sessione, solo se è una pagina https di claude.ai (si apre nel browser di sistema). */
export function claudeUrl(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw) return null
  try {
    const u = new URL(raw)
    return u.protocol === 'https:' && u.hostname === 'claude.ai' ? u.href : null
  } catch {
    return null
  }
}

/** Stato mostrato dagli stati della CLI (`bridge_state`): un valore sconosciuto vale «in collegamento». */
export function bridgeView(state: string): RemoteState {
  if (state === 'connected') return 'connected'
  if (['disconnected', 'failed', 'closed', 'error', 'stopped'].includes(state)) return 'disconnected'
  return 'connecting'
}

export const REMOTE_LABEL: Record<RemoteState, string> = {
  connecting: 'Remote · collegamento…',
  connected: 'Remote · collegata',
  disconnected: 'Remote · scollegata',
}
