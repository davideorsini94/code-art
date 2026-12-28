// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { moveBefore, sortable } from './sortable'

describe('moveBefore', () => {
  it('sposta prima di un altro o in fondo; id sconosciuti o posizione uguale non cambiano nulla', () => {
    expect(moveBefore(['a', 'b', 'c'], 'c', 'a')).toEqual(['c', 'a', 'b'])
    expect(moveBefore(['a', 'b', 'c'], 'a', 'c')).toEqual(['b', 'a', 'c'])
    expect(moveBefore(['a', 'b', 'c'], 'a', null)).toEqual(['b', 'c', 'a'])
    expect(moveBefore(['a', 'b'], 'x', 'a')).toEqual(['a', 'b'])
    expect(moveBefore(['a', 'b'], 'a', 'x')).toEqual(['a', 'b'])
    expect(moveBefore(['a', 'b'], 'a', 'a')).toEqual(['a', 'b'])
  })
})

describe('sortable', () => {
  let box: HTMLDivElement
  let action: ReturnType<typeof sortable>
  const onmove = vi.fn()
  const onclick = vi.fn()
  const rect = (left: number, width: number) => () => ({ left, right: left + width, width, top: 0, bottom: 20, height: 20, x: left, y: 0, toJSON() {} }) as DOMRect
  const at = (type: string, target: EventTarget, x: number, extra: PointerEventInit = {}) =>
    target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: 10, ...extra }))
  const el = (id: string) => box.querySelector<HTMLElement>(`[data-sort="${id}"]`)!

  beforeEach(() => {
    onmove.mockReset()
    onclick.mockReset()
    box = document.createElement('div')
    box.innerHTML = '<div data-sort="a">a<button>x</button></div><div data-sort="b">b</div><div data-sort="c">c</div>'
    box.getBoundingClientRect = rect(0, 300)
    document.body.append(box)
    ;['a', 'b', 'c'].forEach((id, i) => {
      el(id).getBoundingClientRect = rect(i * 100, 100)
      el(id).addEventListener('click', onclick)
    })
    action = sortable(box, { axis: 'x', onmove })
  })
  afterEach(() => {
    action.destroy()
    box.remove()
  })

  it('trascinando segna dove cade e al rilascio chiama onmove', () => {
    at('pointerdown', el('a'), 50)
    at('pointermove', window, 220)
    expect(el('a').hasAttribute('data-dragging')).toBe(true)
    expect(el('c').getAttribute('data-drop')).toBe('before')
    at('pointerup', window, 220)
    expect(onmove).toHaveBeenCalledWith('a', 'c')
    expect(box.querySelector('[data-drop],[data-dragging]')).toBeNull()
  })
  it('oltre l\'ultimo (anche fuori dalla barra) va in fondo', () => {
    at('pointerdown', el('a'), 50)
    at('pointermove', window, 900)
    expect(el('c').getAttribute('data-drop')).toBe('after')
    at('pointerup', window, 900)
    expect(onmove).toHaveBeenCalledWith('a', null)
  })
  it('un clic (movimento minimo) non sposta e resta un clic; dopo un trascinamento il clic è ignorato', async () => {
    at('pointerdown', el('a'), 50)
    at('pointermove', window, 52)
    at('pointerup', window, 52)
    el('a').click()
    expect(onmove).not.toHaveBeenCalled()
    expect(onclick).toHaveBeenCalledTimes(1)
    at('pointerdown', el('a'), 50)
    at('pointermove', window, 220)
    at('pointerup', window, 220)
    el('a').click()
    expect(onclick).toHaveBeenCalledTimes(1)
    await new Promise((r) => setTimeout(r)) // poi i clic tornano a funzionare
    el('a').click()
    expect(onclick).toHaveBeenCalledTimes(2)
  })
  it('Esc annulla; dai pulsanti e col tasto destro non parte; lasciato al suo posto non chiama onmove', () => {
    at('pointerdown', el('a'), 50)
    at('pointermove', window, 220)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    at('pointerup', window, 220)
    at('pointerdown', box.querySelector('button')!, 50)
    at('pointermove', window, 220)
    at('pointerup', window, 220)
    at('pointerdown', el('a'), 50, { button: 2 })
    at('pointermove', window, 220)
    at('pointerup', window, 220)
    at('pointerdown', el('a'), 50)
    at('pointermove', window, 120) // metà sinistra di b: è già lì
    at('pointerup', window, 120)
    expect(onmove).not.toHaveBeenCalled()
  })
  it('disabilitato non parte', () => {
    action.update({ axis: 'x', onmove, disabled: true })
    at('pointerdown', el('a'), 50)
    at('pointermove', window, 220)
    at('pointerup', window, 220)
    expect(onmove).not.toHaveBeenCalled()
  })
})
