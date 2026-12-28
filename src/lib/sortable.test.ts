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
      Object.defineProperties(el(id), { offsetLeft: { value: i * 100 }, offsetWidth: { value: 100 } })
      el(id).addEventListener('click', onclick)
    })
    action = sortable(box, { axis: 'x', onmove })
  })
  afterEach(() => {
    action.destroy()
    box.remove()
  })

  it('trascinando l\'elemento si stacca, gli altri fanno posto e al rilascio chiama onmove', () => {
    at('pointerdown', el('a'), 50)
    at('pointermove', window, 190)
    const ghost = document.querySelector<HTMLElement>('.sort-ghost')!
    expect(ghost.style.transform).toBe('translateX(140px)')
    expect(ghost.getAttribute('aria-hidden')).toBe('true')
    expect(el('a').hasAttribute('data-dragging')).toBe(true)
    expect(el('b').style.transform).toBe('translateX(-100px)')
    expect(el('c').style.transform).toBe('')
    at('pointermove', window, 90) // tornando indietro il posto si richiude
    expect(el('b').style.transform).toBe('')
    at('pointermove', window, 190)
    at('pointerup', window, 190)
    expect(onmove).toHaveBeenCalledWith('a', 'c')
    expect(el('b').style.transform).toBe('')
    expect(document.querySelector('.sort-ghost,[data-dragging]')).toBeNull()
  })
  it('verso sinistra gli altri si spostano a destra; l\'elemento non esce dalla barra', () => {
    at('pointerdown', el('c'), 250)
    at('pointermove', window, -400)
    expect(document.querySelector<HTMLElement>('.sort-ghost')!.style.transform).toBe('translateX(-200px)')
    expect([el('a').style.transform, el('b').style.transform]).toEqual(['translateX(100px)', 'translateX(100px)'])
    at('pointerup', window, -400)
    expect(onmove).toHaveBeenCalledWith('c', 'a')
  })
  it('oltre l\'ultimo (anche fuori dalla barra) va in fondo', () => {
    at('pointerdown', el('a'), 50)
    at('pointermove', window, 900)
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
    expect(document.querySelector('.sort-ghost')).toBeNull()
    at('pointerup', window, 220)
    at('pointerdown', box.querySelector('button')!, 50)
    at('pointermove', window, 220)
    at('pointerup', window, 220)
    at('pointerdown', el('a'), 50, { button: 2 })
    at('pointermove', window, 220)
    at('pointerup', window, 220)
    at('pointerdown', el('a'), 50)
    at('pointermove', window, 90) // non ha ancora superato metà di b
    at('pointerup', window, 90)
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
