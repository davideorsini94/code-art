/** Nome dell'ultima cartella di `cwd` (lo slash finale è ignorato). */
export function folderLabel(cwd: string, _folders: string[]): string {
  const parts = cwd.split('/').filter(Boolean)
  return parts[parts.length - 1] ?? cwd
}

/** Titolo di una scheda: nome personalizzato, altrimenti cartella e branch. */
export function tabTitle(t: { cwd: string; branch: string | null; custom: string | null }, folders: string[]): string {
  if (t.custom) return t.custom
  const label = folderLabel(t.cwd, folders)
  return t.branch ? `${label} · ${t.branch}` : label
}
