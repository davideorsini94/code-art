// @vitest-environment jsdom
import { cleanup, createEvent, fireEvent, render, screen } from '@testing-library/svelte'
import { afterEach, describe, expect, it, vi } from 'vitest'
import FindBar from './FindBar.svelte'

afterEach(cleanup)

function setup(props: Partial<{ index: number; total: number; focusToken: number }> = {}) {
  const fns = { onquery: vi.fn(), onnext: vi.fn(), onprev: vi.fn(), onclose: vi.fn() }
  const r = render(FindBar, { props: { index: -1, total: 0, focusToken: 0, ...fns, ...props } })
  return { ...fns, ...r, input: screen.getByRole('searchbox', { name: 'Cerca' }) as HTMLInputElement }
}

describe('FindBar', () => {
  it('si apre con il fuoco nel campo', () => {
    const { input } = setup()
    expect(document.activeElement).toBe(input)
  })

  it('cerca mentre si scrive', async () => {
    const { input, onquery } = setup()
    await fireEvent.input(input, { target: { value: 'ciao' } })
    expect(onquery).toHaveBeenLastCalledWith('ciao', false)
  })

  it('Aa distingue maiuscole e rifà la ricerca', async () => {
    const { input, onquery } = setup()
    await fireEvent.input(input, { target: { value: 'Ciao' } })
    const aa = screen.getByRole('button', { name: 'Maiuscole/minuscole' })
    await fireEvent.click(aa)
    expect(onquery).toHaveBeenLastCalledWith('Ciao', true)
    expect(aa.getAttribute('aria-pressed')).toBe('true')
  })

  it('Invio = successiva, ⇧Invio = precedente, Esc chiude', async () => {
    const { input, onnext, onprev, onclose } = setup()
    await fireEvent.keyDown(input, { key: 'Enter' })
    await fireEvent.keyDown(input, { key: 'Enter', shiftKey: true })
    await fireEvent.keyDown(input, { key: 'Escape' })
    expect(onnext).toHaveBeenCalledOnce()
    expect(onprev).toHaveBeenCalledOnce()
    expect(onclose).toHaveBeenCalledOnce()
  })

  it('frecce e ✕', async () => {
    const { onnext, onprev, onclose } = setup({ total: 2, index: 0 })
    await fireEvent.click(screen.getByRole('button', { name: 'Successiva' }))
    await fireEvent.click(screen.getByRole('button', { name: 'Precedente' }))
    await fireEvent.click(screen.getByRole('button', { name: 'Chiudi ricerca' }))
    expect(onnext).toHaveBeenCalledOnce()
    expect(onprev).toHaveBeenCalledOnce()
    expect(onclose).toHaveBeenCalledOnce()
  })

  it('contatore: «3 di 12», «Nessun risultato», vuoto senza testo', async () => {
    const { input, rerender } = setup()
    expect(screen.getByTestId('find-count').textContent).toBe('')
    await fireEvent.input(input, { target: { value: 'x' } })
    expect(screen.getByTestId('find-count').textContent).toBe('Nessun risultato')
    await rerender({ index: 2, total: 12 })
    expect(screen.getByTestId('find-count').textContent).toBe('3 di 12')
    await rerender({ index: -1, total: 5 })
    expect(screen.getByTestId('find-count').textContent).toBe('5 risultati')
  })

  it('⌘F di nuovo (focusToken) riporta il fuoco e seleziona il testo', async () => {
    const { input, rerender } = setup()
    await fireEvent.input(input, { target: { value: 'abc' } })
    input.blur()
    await rerender({ focusToken: 1 })
    expect(document.activeElement).toBe(input)
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, 3])
  })

  it('Invio durante la composizione (IME) non salta; le frecce non tolgono il fuoco al campo', async () => {
    const { input, onnext } = setup({ total: 2, index: 0 })
    await fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
    expect(onnext).not.toHaveBeenCalled()
    const down = createEvent.mouseDown(screen.getByRole('button', { name: 'Successiva' }))
    await fireEvent(screen.getByRole('button', { name: 'Successiva' }), down)
    expect(down.defaultPrevented).toBe(true)
  })
})
