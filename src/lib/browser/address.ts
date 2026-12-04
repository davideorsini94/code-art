/** Cosa si scrive nella barra dell'indirizzo del browser interno → URL da aprire, o `null` se vuoto.
 *  - `http(s)://…` resta com'è;
 *  - `localhost[:porta]`, `127.0.0.1[:porta]` → `http://` (siti in sviluppo);
 *  - un nome con un punto e senza spazi (`claude.ai/x`) → `https://`;
 *  - tutto il resto (testo con spazi, una parola, altri schemi come `javascript:` o `file:`) → ricerca DuckDuckGo. */
export function normalizeAddress(input: string): string | null {
  const s = input.trim()
  if (!s) return null
  if (/^https?:\/\/\S+$/i.test(s)) return s
  if (/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/\S*)?$/i.test(s)) return `http://${s}`
  if (!/\s/.test(s) && !/^[a-z][a-z0-9+.-]*:/i.test(s) && /^[^/]+\.[a-z]{2,}(:\d+)?(\/\S*)?$/i.test(s)) return `https://${s}`
  return `https://duckduckgo.com/?q=${encodeURIComponent(s)}`
}
