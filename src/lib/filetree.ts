import type { DirEntry, GitRepoStatus, GitStatusEntry } from './types'

export const parentOf = (p: string) => p.slice(0, p.lastIndexOf('/')) || '/'
export const nameOf = (p: string) => p.slice(p.lastIndexOf('/') + 1)

/** Righe visibili dell'albero, dall'alto: le cartelle del progetto e il contenuto di quelle aperte. */
export function visibleRows(folders: string[], children: Record<string, DirEntry[]>, expanded: Record<string, boolean>): DirEntry[] {
  const out: DirEntry[] = []
  const add = (e: DirEntry) => {
    out.push(e)
    if (e.isDir && expanded[e.path]) for (const c of children[e.path] ?? []) add(c)
  }
  for (const f of folders) add({ name: nameOf(f), path: f, isDir: true, ignored: false })
  return out
}

/** Percorsi da `a` a `b` compresi, nell'ordine dell'albero; se `a` non è più visibile, solo `b`. */
export function rangeBetween(order: string[], a: string, b: string): string[] {
  const [i, j] = [order.indexOf(a), order.indexOf(b)]
  if (i < 0 || j < 0) return [b]
  return order.slice(Math.min(i, j), Math.max(i, j) + 1)
}

const under = (path: string, dir: string) => path.startsWith(`${dir.replace(/\/+$/, '')}/`)

/** La selezione senza ciò che sta già dentro una cartella selezionata. */
export const topmost = (paths: string[]) => paths.filter((p) => !paths.some((d) => d !== p && under(p, d)))

export type GitTarget = { repo: string; paths: string[]; entries: GitStatusEntry[] }

/** Modifiche Git dei file selezionati (o dentro le cartelle selezionate), per repository; mai quelle in conflitto.
 *  Di un file rinominato in stage c'è anche il vecchio percorso, così annullare lo riporta al suo posto. */
export function gitTargets(status: Record<string, GitRepoStatus>, selected: string[]): GitTarget[] {
  const out: GitTarget[] = []
  for (const [repo, s] of Object.entries(status)) {
    const base = repo.replace(/\/+$/, '')
    const entries = s.entries.filter((e) => {
      const abs = `${base}/${e.path}`
      // una voce che finisce con «/» è un repository annidato: non si butta come se fosse un file
      return !e.conflict && !e.path.endsWith('/') && selected.some((p) => p === abs || under(abs, p))
    })
    const paths = entries.flatMap((e) => (e.origPath && e.staged === 'R' ? [e.path, e.origPath] : [e.path]))
    if (paths.length) out.push({ repo, paths: [...new Set(paths)], entries })
  }
  return out
}

/** Quanti caratteri del nome selezionare per rinominare: senza l'estensione dei file. */
export function stemLength(name: string, isDir: boolean): number {
  const i = name.lastIndexOf('.')
  return isDir || i <= 0 ? name.length : i
}
