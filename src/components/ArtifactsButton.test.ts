// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ChatItem } from '../lib/types'

const reveal = vi.fn(async (_u: string) => {})
vi.mock('../lib/stores/browser.svelte', () => ({ browser: { reveal: (u: string) => reveal(u) } }))
const openExternal = vi.fn()
vi.mock('../lib/external', () => ({ openExternal: (u: string) => openExternal(u) }))
vi.mock('../lib/browser/overlay.svelte', () => ({ overlay: () => ({ destroy() {} }) }))

import ArtifactsButton from './ArtifactsButton.svelte'

const A = 'https://claude.ai/artifact/RfwooNPEqurSxvSddBeDMd'
const B = 'https://claude.ai/artifact/RFPMDnHpf3bpkky86XE3c4'
const items: ChatItem[] = [
  { kind: 'tool', id: 't1', name: 'mcp__claude-artifacts__publish_version', input: { title: 'Presentazione' }, result: `Created a new Artifact at ${A} (version 1)`, ok: true, parentId: null, filePath: null },
  { kind: 'assistant', id: 'a1', text: `Ecco la dashboard: ${B}` },
]
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('ArtifactsButton', () => {
  it('nothing when the conversation has no artifacts', () => {
    render(ArtifactsButton, { items: [{ kind: 'assistant', id: 'a', text: 'ciao' }] })
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('lists the artifacts, newest first; a click opens one in the internal browser and closes the list', async () => {
    render(ArtifactsButton, { items })
    const btn = screen.getByRole('button', { name: /Artifact della conversazione: 2/ })
    expect(btn.textContent).toContain('2')
    await fireEvent.click(btn)
    const rows = screen.getAllByRole('menuitem')
    expect(rows.map((r) => r.textContent?.trim().split(/\s+/)[0])).toEqual(['Artifact', 'Presentazione'])
    expect(rows[0].textContent).toContain('RFPMDnHp')
    await fireEvent.click(rows[1])
    expect(reveal).toHaveBeenCalledWith(A)
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('⌘-click opens the system browser; Esc closes the list', async () => {
    render(ArtifactsButton, { items })
    await fireEvent.click(screen.getByRole('button', { name: /Artifact della conversazione/ }))
    await fireEvent.click(screen.getAllByRole('menuitem')[1], { metaKey: true })
    expect(openExternal).toHaveBeenCalledWith(A)
    expect(reveal).not.toHaveBeenCalled()
    await fireEvent.click(screen.getByRole('button', { name: /Artifact della conversazione/ }))
    expect(screen.getByRole('menu')).toBeTruthy()
    await fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
  })
})
