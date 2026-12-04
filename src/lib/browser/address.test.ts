import { describe, expect, it } from 'vitest'
import { normalizeAddress } from './address'

describe('normalizeAddress', () => {
  it('normalizes what people type in the address bar', () => {
    expect(normalizeAddress('claude.ai')).toBe('https://claude.ai')
    expect(normalizeAddress('claude.ai/artifact/x')).toBe('https://claude.ai/artifact/x')
    expect(normalizeAddress('localhost:5173')).toBe('http://localhost:5173')
    expect(normalizeAddress('localhost')).toBe('http://localhost')
    expect(normalizeAddress('127.0.0.1:8080/x')).toBe('http://127.0.0.1:8080/x')
    expect(normalizeAddress('http://example.com')).toBe('http://example.com')
    expect(normalizeAddress('HTTPS://Example.com/A')).toBe('HTTPS://Example.com/A')
    expect(normalizeAddress('  https://claude.ai/artifact/x  ')).toBe('https://claude.ai/artifact/x')
  })

  it('anything that is not an address becomes a search', () => {
    expect(normalizeAddress('come si fa x')).toBe('https://duckduckgo.com/?q=come%20si%20fa%20x')
    expect(normalizeAddress('svelte')).toBe('https://duckduckgo.com/?q=svelte')
    // mai come URL: schemi diversi da http(s) finiscono in una ricerca
    expect(normalizeAddress('javascript:alert(1)')).toBe('https://duckduckgo.com/?q=javascript%3Aalert(1)')
    expect(normalizeAddress('file:///etc/passwd')).toBe('https://duckduckgo.com/?q=file%3A%2F%2F%2Fetc%2Fpasswd')
  })

  it('an empty address is nothing', () => {
    expect(normalizeAddress('')).toBeNull()
    expect(normalizeAddress('   ')).toBeNull()
  })
})
