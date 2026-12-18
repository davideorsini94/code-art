// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/svelte'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../lib/ipc', () => ({ limitsState: vi.fn(async () => ({ rule: null })) }))

import UsageFooter from './UsageFooter.svelte'
import { usage } from '../lib/stores/usage.svelte'

afterEach(() => {
  cleanup()
  usage.windows = []
})

describe('UsageFooter', () => {
  it('mostra i limiti d\'utilizzo in fondo alla colonna', () => {
    usage.windows = [{ name: 'seven_day', utilization: 0.9, resetsAt: null, status: 'allowed' }]
    render(UsageFooter, { sessionId: 's1' })
    expect(screen.getByRole('group', { name: 'Limiti di utilizzo' }).textContent).toContain('90%')
  })

  it('senza limiti noti né conversazione aperta non occupa spazio', () => {
    const { container } = render(UsageFooter, { sessionId: null })
    expect(container.querySelector('.foot')).toBeNull()
  })
})
