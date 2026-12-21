import { describe, expect, it } from 'vitest'
import { bridgeView, claudeUrl, isRemoteCommand } from './remote'

describe('Remote Control', () => {
  it('riconosce /remote-control e /rc, solo come messaggio intero', () => {
    for (const t of ['/remote-control', ' /remote-control ', '/rc', '/RC', '/remote-control telefono']) expect(isRemoteCommand(t)).toBe(true)
    for (const t of ['/remote', 'fai /rc', '/rcx', '/remote-control\naltro', '']) expect(isRemoteCommand(t)).toBe(false)
  })
  it('apre solo link https di claude.ai', () => {
    expect(claudeUrl('https://claude.ai/code/session_01abc')).toBe('https://claude.ai/code/session_01abc')
    for (const u of ['http://claude.ai/code/x', 'https://claude.ai.evil.com/x', 'https://evil.com/claude.ai', 'javascript:alert(1)', '', null, 42]) expect(claudeUrl(u)).toBeNull()
  })
  it('stato del collegamento dagli stati della CLI', () => {
    expect(bridgeView('connected')).toBe('connected')
    expect(bridgeView('ready')).toBe('connecting')
    expect(bridgeView('reconnecting')).toBe('connecting')
    expect(bridgeView('disconnected')).toBe('disconnected')
    expect(bridgeView('failed')).toBe('disconnected')
    expect(bridgeView('qualcosa-di-nuovo')).toBe('connecting')
  })
})
