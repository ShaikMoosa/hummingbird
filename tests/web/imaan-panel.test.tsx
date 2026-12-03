import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EditorShell } from '../../apps/web/src/components/editor/editor-shell'

afterEach(() => vi.unstubAllGlobals())

describe('Imaan panel', () => {
  it('disables send for whitespace and streams a real agent reply', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/api/engine/status')) {
        return Response.json({ project: 'reference', engine: { available: true }, kicad: { available: true, version: '10.0.8' }, files: { plan: true, schematic: true, pcb: true } })
      }
      if (url.includes('/api/agent/session')) return Response.json({ id: 's1' })
      if (url.includes('/api/agent/turn')) return Response.json({ ok: true })
      if (url.includes('/api/agent/events')) {
        return Response.json({ status: 'done', nextAfter: 1, events: [{ seq: 0, type: 'message', text: 'Reading the current plan.' }] })
      }
      return Response.json({})
    }))
    const user = userEvent.setup()
    render(<EditorShell projectId="reference" />)
    const send = screen.getByRole('button', { name: /Send message/ })
    expect(send).toBeDisabled()

    await user.type(screen.getByRole('textbox', { name: /Tell Imaan/ }), 'Explain U1')
    expect(send).toBeEnabled()
    await user.click(send)

    expect(screen.getByText('Explain U1')).toBeInTheDocument()
    expect(await screen.findByText('Reading the current plan.')).toBeInTheDocument()
  })
})