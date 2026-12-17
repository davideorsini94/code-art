// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { findZone, onFindKey } from './zones'

const key = (init: KeyboardEventInit = {}) => new KeyboardEvent('keydown', { key: 'f', code: 'KeyF', metaKey: true, bubbles: true, cancelable: true, ...init })

function zone() {
  const el = document.createElement('div')
  const btn = document.createElement('button')
  el.appendChild(btn)
  document.body.appendChild(el)
  const open = vi.fn()
  const a = findZone(el, open)
  return { el, btn, open, destroy: a.destroy }
}

afterEach(() => document.body.replaceChildren())

describe('⌘F verso il riquadro giusto', () => {
  it('va al riquadro che contiene l\'elemento con il fuoco', () => {
    const a = zone()
    const b = zone()
    b.btn.focus()
    const e = key()
    onFindKey(e)
    expect(b.open).toHaveBeenCalledOnce()
    expect(a.open).not.toHaveBeenCalled()
    expect(e.defaultPrevented).toBe(true)
  })

  it('senza fuoco in un riquadro, va all\'ultimo cliccato', () => {
    const a = zone()
    zone()
    a.btn.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    ;(document.activeElement as HTMLElement | null)?.blur()
    onFindKey(key())
    expect(a.open).toHaveBeenCalledOnce()
  })

  it('con il fuoco nell\'editor lascia fare a Monaco', () => {
    const a = zone()
    const m = document.createElement('div')
    m.className = 'monaco-editor'
    const ta = document.createElement('textarea')
    m.appendChild(ta)
    a.el.appendChild(m)
    ta.focus()
    const e = key()
    onFindKey(e)
    expect(a.open).not.toHaveBeenCalled()
    expect(e.defaultPrevented).toBe(false)
  })

  it('ignora altri tasti, modificatori in più e tasti già gestiti', () => {
    const a = zone()
    a.btn.focus()
    onFindKey(key({ shiftKey: true }))
    onFindKey(key({ altKey: true }))
    onFindKey(key({ key: 'g', code: 'KeyG' }))
    onFindKey(key({ metaKey: false, ctrlKey: true }))
    const done = key()
    done.preventDefault()
    onFindKey(done)
    expect(a.open).not.toHaveBeenCalled()
  })

  it('un riquadro rimosso non riceve più ⌘F', () => {
    const a = zone()
    a.btn.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    a.destroy()
    a.btn.focus()
    const e = key()
    onFindKey(e)
    expect(a.open).not.toHaveBeenCalled()
    expect(e.defaultPrevented).toBe(false)
  })

  it('con il fuoco fuori da ogni riquadro (palette, un campo) non ricade sull\'ultimo cliccato', () => {
    const a = zone()
    a.btn.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    const input = document.createElement('input')
    document.body.appendChild(input)
    input.focus()
    const e = key()
    onFindKey(e)
    expect(a.open).not.toHaveBeenCalled()
    expect(e.defaultPrevented).toBe(false)
  })

  it('un riquadro nascosto (pannello chiuso) non riceve ⌘F', () => {
    const a = zone()
    a.btn.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    ;(document.activeElement as HTMLElement | null)?.blur()
    a.el.style.display = 'none'
    const e = key()
    onFindKey(e)
    expect(a.open).not.toHaveBeenCalled()
    expect(e.defaultPrevented).toBe(false)
  })

  it('riquadri annidati: vince il più interno', () => {
    const outer = zone()
    const inner = document.createElement('div')
    const btn = document.createElement('button')
    inner.appendChild(btn)
    outer.el.appendChild(inner)
    const open = vi.fn()
    findZone(inner, open)
    btn.focus()
    onFindKey(key())
    expect(open).toHaveBeenCalledOnce()
    expect(outer.open).not.toHaveBeenCalled()
  })
})
