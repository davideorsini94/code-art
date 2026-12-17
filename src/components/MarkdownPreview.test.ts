// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/svelte'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(async () => () => {}) }))
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: vi.fn() }))
vi.mock('../lib/ipc', () => ({ fsReadBytes: vi.fn() }))

import MarkdownPreview from './MarkdownPreview.svelte'
import { fsReadBytes } from '../lib/ipc'
import { projectStore } from '../lib/stores/project.svelte'

const PATH = '/Users/dev/app/docs/README.md'

beforeEach(() => {
  projectStore.project = { id: 'p', name: 'app', folders: ['/Users/dev/app'] }
  let n = 0
  URL.createObjectURL = vi.fn(() => `blob:test/${++n}`)
  URL.revokeObjectURL = vi.fn()
})
afterEach(() => {
  cleanup()
  vi.mocked(fsReadBytes).mockReset()
})

describe('MarkdownPreview images', () => {
  it('replaces the pending placeholder of a local image with its blob url', async () => {
    vi.mocked(fsReadBytes).mockResolvedValue(new Uint8Array([1, 2, 3]))
    render(MarkdownPreview, { text: '![logo](img/a.png)', path: PATH })
    await waitFor(() => expect(screen.getByAltText('logo').getAttribute('src')).toMatch(/^blob:test\//))
    expect(fsReadBytes).toHaveBeenCalledWith('/Users/dev/app/docs/img/a.png', 10 * 1024 * 1024)
  })

  it('never requests remote, absolute, escaping or non-image references', async () => {
    render(MarkdownPreview, { text: '![a](https://x/a.png) ![b](/etc/a.png) ![c](../../../a.png) ![d](notes.txt)', path: PATH })
    await Promise.resolve()
    expect(fsReadBytes).not.toHaveBeenCalled()
    expect(document.querySelector('img')).toBeNull()
  })

  it('shows a small notice instead of an image that stays over budget', async () => {
    vi.mocked(fsReadBytes).mockRejectedValue({ code: 'too_large', message: 'x' })
    const { container } = render(MarkdownPreview, { text: '![grande](big.png)', path: PATH })
    await waitFor(() => expect(container.querySelector('.imgmiss')?.textContent).toBe('immagine non caricata: grande'))
    expect(container.querySelector('img')).toBeNull()
  })

  it('revokes its object urls on unmount', async () => {
    vi.mocked(fsReadBytes).mockResolvedValue(new Uint8Array([1]))
    const { unmount } = render(MarkdownPreview, { text: '![a](a.png)', path: PATH })
    await waitFor(() => expect(URL.createObjectURL).toHaveBeenCalled())
    await Promise.resolve()
    unmount()
    expect(URL.revokeObjectURL).toHaveBeenCalled()
  })
})

describe('MarkdownPreview: ricerca con ⌘F', () => {
  class FakeHighlight {
    ranges: Range[]
    constructor(...r: Range[]) {
      this.ranges = r
    }
  }
  const reg = new Map<string, FakeHighlight>()

  it('cerca nell\'anteprima, anche a cavallo della formattazione, e si aggiorna se il testo cambia', async () => {
    const { fireEvent } = await import('@testing-library/svelte')
    const { onFindKey } = await import('../lib/find/zones')
    vi.stubGlobal('Highlight', FakeHighlight)
    vi.stubGlobal('CSS', { escape: (x: string) => x, highlights: reg })
    window.addEventListener('keydown', onFindKey)
    const r = render(MarkdownPreview, { text: 'alfa beta alfa e **al**fa', path: PATH })
    screen.getByTestId('md-preview').dispatchEvent(new Event('pointerdown', { bubbles: true }))
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', code: 'KeyF', metaKey: true, bubbles: true, cancelable: true }))
    const input = (await screen.findByRole('searchbox', { name: 'Cerca' })) as HTMLInputElement
    await fireEvent.input(input, { target: { value: 'alfa' } })
    await waitFor(() => expect(screen.getByTestId('find-count').textContent).toBe('1 di 3'))
    expect(reg.get('ca-find')?.ranges.length).toBe(3)
    await fireEvent.keyDown(input, { key: 'Enter', shiftKey: true })
    await waitFor(() => expect(screen.getByTestId('find-count').textContent).toBe('3 di 3'))
    expect(reg.get('ca-find-active')?.ranges[0].toString()).toBe('alfa')
    await r.rerender({ text: 'solo un alfa', path: PATH })
    await waitFor(() => expect(screen.getByTestId('find-count').textContent).toBe('1 di 1'))
    await fireEvent.keyDown(input, { key: 'Escape' })
    expect(screen.queryByRole('searchbox', { name: 'Cerca' })).toBeNull()
    expect(reg.has('ca-find')).toBe(false)
    window.removeEventListener('keydown', onFindKey)
    vi.unstubAllGlobals()
  })
})
