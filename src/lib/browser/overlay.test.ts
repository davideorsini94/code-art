// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { overlay, overlays } from './overlay.svelte'

const area = { x: 300, y: 80, w: 600, h: 400 }

function box(x: number, y: number, w: number, h: number): HTMLElement {
  const el = document.createElement('div')
  el.getBoundingClientRect = () => ({ x, y, width: w, height: h, left: x, top: y, right: x + w, bottom: y + h, toJSON: () => ({}) }) as DOMRect
  document.body.append(el)
  return el
}

afterEach(() => {
  document.body.textContent = ''
  vi.restoreAllMocks()
})

describe('overlays', () => {
  it('something drawn over the page covers it; something elsewhere does not', () => {
    const before = overlays.version
    const release = overlays.add(box(400, 100, 200, 100))
    expect(overlays.version).toBe(before + 1)
    expect(overlays.covers(area)).toBe(true)
    release()
    expect(overlays.covers(area)).toBe(false)
    const side = overlays.add(box(10, 100, 200, 100)) // un menu sopra la barra laterale
    expect(overlays.covers(area)).toBe(false)
    side()
  })

  it('a full-window scrim always covers; an element without size never does', () => {
    const scrim = overlays.add(box(0, 0, 1400, 900))
    expect(overlays.covers(area)).toBe(true)
    scrim()
    const hidden = overlays.add(box(400, 100, 0, 0))
    expect(overlays.covers(area)).toBe(false)
    hidden()
  })

  it('releasing twice is harmless and the others stay', () => {
    const a = overlays.add(box(400, 100, 50, 50))
    const b = overlays.add(box(500, 200, 50, 50))
    a()
    a()
    expect(overlays.covers(area)).toBe(true)
    b()
    expect(overlays.covers(area)).toBe(false)
  })

  it('touch tells who depends on covers that a registered element appeared or disappeared', () => {
    const before = overlays.version
    overlays.touch()
    expect(overlays.version).toBe(before + 1)
  })

  it('the Svelte action registers the node for as long as it lives', () => {
    const node = box(400, 100, 50, 50)
    const act = overlay(node)
    expect(overlays.covers(area)).toBe(true)
    act.destroy()
    expect(overlays.covers(area)).toBe(false)
  })
})
