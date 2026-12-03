// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte'
import { afterEach, describe, expect, it, vi } from 'vitest'

const edit = vi.fn(async (..._a: unknown[]) => {})
vi.mock('../lib/stores/chat.svelte', () => ({ chat: { edit: (...a: unknown[]) => edit(...a) } }))
const project = vi.hoisted(() => ({ untrusted: [] as string[] }))
vi.mock('../lib/stores/project.svelte', () => ({ projectStore: project }))
const convs = vi.hoisted(() => ({ all: [] as { sessionId: string; status: string; maybeOpenElsewhere: boolean }[] }))
vi.mock('../lib/stores/conversations.svelte', () => ({ conversations: convs }))

import UserMessage from './UserMessage.svelte'
import type { ChatItem } from '../lib/types'

type User = Extract<ChatItem, { kind: 'user' }>
const saved: User = { kind: 'user', id: '96ca69f6-d407-4c4e-8588-1c2344dcd86c', text: 'scrivi a.txt', images: [] }
const idle = () => (convs.all = [{ sessionId: 's', status: 'idle', maybeOpenElsewhere: false }])

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  project.untrusted = []
  convs.all = []
})

const pen = () => screen.queryByRole('button', { name: 'Modifica il messaggio' })

describe('UserMessage', () => {
  it('a saved message can be edited only with the turn finished, in a trusted project, not open elsewhere', () => {
    idle()
    render(UserMessage, { item: saved, sessionId: 's' })
    expect(pen()).toBeTruthy()
    cleanup()
    for (const item of [
      { ...saved, id: 'local:1' }, // appena inviato: non ancora nel file
      { ...saved, awaiting: true },
      { ...saved, queued: true, awaiting: true },
    ]) {
      render(UserMessage, { item, sessionId: 's' })
      expect(pen(), item.id).toBeNull()
      cleanup()
    }
    for (const setup of [
      () => (convs.all = [{ sessionId: 's', status: 'working', maybeOpenElsewhere: false }]),
      () => (convs.all = [{ sessionId: 's', status: 'idle', maybeOpenElsewhere: true }]),
      () => (project.untrusted = ['/Users/dev/x']),
    ]) {
      idle()
      setup()
      render(UserMessage, { item: saved, sessionId: 's' })
      expect(pen()).toBeNull()
      cleanup()
      project.untrusted = []
    }
  })

  it('edits in place: the text starts as the original, Invia sends the new text (and the files choice)', async () => {
    idle()
    render(UserMessage, { item: saved, sessionId: 's' })
    await fireEvent.click(pen()!)
    const box = screen.getByRole('textbox', { name: 'Testo del messaggio' }) as HTMLTextAreaElement
    expect(box.value).toBe('scrivi a.txt')
    expect(document.activeElement).toBe(box)
    await fireEvent.input(box, { target: { value: 'scrivi b.txt' } })
    await fireEvent.click(screen.getByRole('checkbox', { name: /Ripristina anche i file/ }))
    await fireEvent.click(screen.getByRole('button', { name: 'Invia' }))
    expect(edit).toHaveBeenCalledWith('s', saved.id, 'scrivi b.txt', true)
    await waitFor(() => expect(screen.queryByRole('textbox')).toBeNull())
  })

  it('⌘↵ sends, Esc cancels without sending, an empty text cannot be sent', async () => {
    idle()
    render(UserMessage, { item: saved, sessionId: 's' })
    await fireEvent.click(pen()!)
    const box = screen.getByRole('textbox')
    await fireEvent.keyDown(box, { key: 'Escape' })
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(edit).not.toHaveBeenCalled()
    expect(screen.getByText('scrivi a.txt')).toBeTruthy()

    await fireEvent.click(pen()!)
    await fireEvent.input(screen.getByRole('textbox'), { target: { value: '   ' } })
    expect((screen.getByRole('button', { name: 'Invia' }) as HTMLButtonElement).disabled).toBe(true)
    await fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter', metaKey: true })
    expect(edit).not.toHaveBeenCalled()
    await fireEvent.input(screen.getByRole('textbox'), { target: { value: 'altro' } })
    await fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter', metaKey: true })
    expect(edit).toHaveBeenCalledWith('s', saved.id, 'altro', false)
  })

  it('an error keeps the editor open with the message, and the text is not lost', async () => {
    idle()
    edit.mockRejectedValueOnce('ripristino dei file non riuscito: nessun checkpoint')
    render(UserMessage, { item: saved, sessionId: 's' })
    await fireEvent.click(pen()!)
    await fireEvent.input(screen.getByRole('textbox'), { target: { value: 'nuovo' } })
    await fireEvent.click(screen.getByRole('button', { name: 'Invia' }))
    expect((await screen.findByRole('alert')).textContent).toContain('nessun checkpoint')
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('nuovo')
  })
})
