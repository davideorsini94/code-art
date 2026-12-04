/** Cosa si scrive nella barra dell'indirizzo del browser interno → URL da aprire, o `null` se vuoto.
 *  - `http(s)://…` resta com'è;
 *  - `localhost`, `*.localhost` e indirizzi IP, con porta facoltativa → `http://` (siti in sviluppo, rete locale);
 *  - un nome con un punto e senza spazi (`claude.ai/x`) → `https://`;
 *  - tutto il resto (testo con spazi, una parola, altri schemi come `javascript:` o `file:`) → ricerca DuckDuckGo. */
export function normalizeAddress(input: string): string | null {
  const s = input.trim()
  if (!s) return null
  if (/^https?:\/\/\S+$/i.test(s)) return s
  // macchina locale e rete locale (siti in sviluppo): http
  if (/^(localhost|[a-z0-9-]+\.localhost|\[::1\]|\d{1,3}(\.\d{1,3}){3})(:\d+)?(\/\S*)?$/i.test(s)) return `http://${s}`
  // un nome di dominio, con porta e percorso facoltativi
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}(:\d+)?(\/\S*)?$/i.test(s)) return `https://${s}`
  return `https://duckduckgo.com/?q=${encodeURIComponent(s)}`
}
