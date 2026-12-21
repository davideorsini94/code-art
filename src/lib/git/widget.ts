import type { GitRepoStatus } from '../types'

/** Iniziali del progetto nel widget della barra in alto: prime lettere delle prime due parole, altrimenti le
 *  prime due lettere del nome. */
export function initials(name: string): string {
  const words = name.trim().split(/[\s\-_.]+/).filter(Boolean)
  if (words.length === 0) return '?'
  const s = words.length > 1 ? words[0][0] + words[1][0] : words[0].slice(0, 2)
  return s.toUpperCase()
}

export type Tint = 'accent' | 'work' | 'wait' | 'err'
const TINTS: Tint[] = ['accent', 'work', 'wait', 'err']

/** Colore del quadratino del progetto: ricavato dal nome, quindi sempre lo stesso per lo stesso progetto. */
export function tintOf(name: string): Tint {
  let h = 0
  for (const c of name) h = (h * 31 + c.codePointAt(0)!) >>> 0
  return TINTS[h % TINTS.length]
}

/** Etichetta del widget branch. Fino a un repository: il branch mostrato (quello del file aperto). Con più
 *  repository: il branch se è lo stesso in tutti, altrimenti quanti sono. */
export function branchLabel(repos: string[], status: Record<string, GitRepoStatus>, shown: string | null): string | null {
  if (repos.length <= 1) return shown
  const names = new Set(repos.map((r) => (status[r]?.detached ? '\0' : (status[r]?.branch ?? '\0'))))
  const [only] = names
  return names.size === 1 && only !== '\0' ? only : `${repos.length} repository`
}

const norm = (p: string) => p.replace(/\/+$/, '')

/** Nome di un repository nel pannello Git e nel menu dei repository: percorso relativo alla cartella del
 *  progetto che lo contiene (`api`, `apps/web`); la cartella stessa, per nome. */
export function repoTitle(repo: string, folders: string[]): string {
  const r = norm(repo)
  const f = folders.map(norm).find((f) => r.startsWith(`${f}/`))
  return f ? r.slice(f.length + 1) : (r.split('/').pop() ?? repo)
}

/** Percorso del file aperto nella barra di stato: cartella del progetto, cartelle, file. Fuori dal progetto
 *  (file del server, ecc.): le ultime tre parti. */
export function crumbs(path: string, folders: string[]): string[] {
  const p = norm(path)
  const f = folders.map(norm).find((f) => p.startsWith(`${f}/`))
  if (f) return [f.split('/').pop() ?? f, ...p.slice(f.length + 1).split('/').filter(Boolean)]
  return p.split('/').filter(Boolean).slice(-3)
}
