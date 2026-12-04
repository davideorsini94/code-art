// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'

const openExternal = vi.fn((_h: string) => true as const)
vi.mock('../external', () => ({ openExternal: (h: string) => openExternal(h), isSafeLink: (h: string) => /^https?:/i.test(h.trim()) }))
const open = vi.fn(async (_a: string) => {})
vi.mock('../stores/browser.svelte', () => ({ browser: { open: (a: string) => open(a) } }))

import { links } from './links'

function anchor(href: string, opts?: { internal?: boolean }) {
  const node = document.createElement('div')
  node.innerHTML = `<p><a href="${href}"><b>vai</b></a></p>`
  document.body.append(node)
  const action = links(node, opts)
  return { a: node.querySelector('b')!, action, node }
}

afterEach(() => {
  document.body.innerHTML = ''
  vi.clearAllMocks()
})

describe('links', () => {
  it('in the chat a click opens the internal browser, ⌘-click the system browser', () => {
    const { a } = anchor('https://claude.ai/artifact/x', { internal: true })
    const click = new MouseEvent('click', { bubbles: true, cancelable: true })
    a.dispatchEvent(click)
    expect(click.defaultPrevented).toBe(true)
    expect(open).toHaveBeenCalledWith('https://claude.ai/artifact/x')
    expect(openExternal).not.toHaveBeenCalled()
    a.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, metaKey: true }))
    expect(openExternal).toHaveBeenCalledWith('https://claude.ai/artifact/x')
    expect(open).toHaveBeenCalledTimes(1)
  })

  it('only http(s) links go to the internal browser', () => {
    const { a } = anchor('mailto:x@example.com', { internal: true })
    a.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    expect(open).not.toHaveBeenCalled()
  })

  it('elsewhere (previews, PR descriptions) links keep going to the system browser', () => {
    const { a } = anchor('https://example.com/')
    a.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    expect(openExternal).toHaveBeenCalledWith('https://example.com/')
    expect(open).not.toHaveBeenCalled()
  })

  it('stops listening on destroy', () => {
    const { a, action } = anchor('https://example.com/', { internal: true })
    action.destroy()
    a.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    expect(open).not.toHaveBeenCalled()
  })
})
