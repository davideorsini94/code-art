// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte'
import { afterEach, describe, expect, it, vi } from 'vitest'

const ipc = vi.hoisted(() => ({ convRemoteControl: vi.fn(async () => ({ state: 'off', url: null, error: null })), convRemoteStates: vi.fn(async () => []) }))
vi.mock('../lib/ipc', () => ipc)
const ext = vi.hoisted(() => ({ openExternal: vi.fn() }))
vi.mock('../lib/external', () => ext)

import RemoteChip from './RemoteChip.svelte'
import { remote } from '../lib/stores/remote.svelte'

afterEach(() => {
  cleanup()
  remote.states = {}
})

describe('RemoteChip', () => {
  it('nascosta quando Remote Control è spento', () => {
    const { container } = render(RemoteChip, { sessionId: 's1' })
    expect(container.textContent?.trim()).toBe('')
  })

  it('mostra lo stato; il menu apre il link, lo copia e spegne', async () => {
    const write = vi.fn(async () => {})
    Object.assign(navigator, { clipboard: { writeText: write } })
    remote.states = { s1: { state: 'connected', url: 'https://claude.ai/code/session_01x' } }
    render(RemoteChip, { sessionId: 's1' })
    const chip = screen.getByRole('button', { name: 'Remote Control: collegata' })
    await fireEvent.click(chip)
    await fireEvent.click(screen.getByRole('menuitem', { name: 'Apri su claude.ai' }))
    expect(ext.openExternal).toHaveBeenCalledWith('https://claude.ai/code/session_01x')
    await fireEvent.click(chip)
    await fireEvent.click(screen.getByRole('menuitem', { name: 'Copia link' }))
    expect(write).toHaveBeenCalledWith('https://claude.ai/code/session_01x')
    await fireEvent.click(chip)
    await fireEvent.click(screen.getByRole('menuitem', { name: 'Disattiva' }))
    expect(ipc.convRemoteControl).toHaveBeenCalledWith('s1', false)
  })

  it('senza link ancora: apri e copia spenti', async () => {
    remote.states = { s1: { state: 'connecting', url: null } }
    render(RemoteChip, { sessionId: 's1' })
    await fireEvent.click(screen.getByRole('button', { name: 'Remote Control: in collegamento…' }))
    expect(screen.getByRole('menuitem', { name: 'Apri su claude.ai' }).getAttribute('aria-disabled')).toBe('true')
    expect(screen.getByRole('menuitem', { name: 'Copia link' }).getAttribute('aria-disabled')).toBe('true')
  })
})
