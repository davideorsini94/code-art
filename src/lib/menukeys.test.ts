// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('./ipc', () => ({ browserActivate: vi.fn(async () => {}), browserClose: vi.fn(async () => {}) }))

import { runMenuKey } from './menukeys'
import { palette } from './palette/state.svelte'
import { editor } from './stores/editor.svelte'
import { browser } from './stores/browser.svelte'

afterEach(() => {
  palette.close()
  for (const t of [...editor.tabs]) editor.close(t.key)
})

describe('runMenuKey (shortcuts that reach the app through the native menu, e.g. with the focus in a web page)', () => {
  it('opens the palette in the right mode', () => {
    runMenuKey('palette-files')
    expect([palette.open, palette.mode]).toEqual([true, 'files'])
    runMenuKey('palette-commands')
    expect([palette.open, palette.mode]).toEqual([true, 'commands'])
    runMenuKey('palette-all')
    expect([palette.open, palette.mode]).toEqual([true, 'all'])
  })

  it('opens a new browser tab and asks for the address bar', () => {
    runMenuKey('browser-new')
    expect(editor.activeTab?.browser?.id).toBeNull()
    const before = browser.addressRequests
    runMenuKey('browser-address')
    expect(browser.addressRequests).toBe(before + 1)
  })

  it('ignores names it does not know', () => {
    expect(() => runMenuKey('rm -rf' as never)).not.toThrow()
    expect(palette.open).toBe(false)
  })
})
