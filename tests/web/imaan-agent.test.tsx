import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EditorShell } from '../../apps/web/src/components/editor/editor-shell'

const status = {
  project: 'reference',
  engine: { available: true },
  kicad: { available: true, version: '10.0.8' },
  files: { plan: true, schematic: true, pcb: true },
}

afterEach(() => vi.unstubAllGlobals())

describe('Imaan agent streaming', () => {
  it('streams tool calls, gates a plan proposal behind approval, and resumes after approve', async () => {
    let approved = false
    let pollCount = 0
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/api/engine/status')) return Response.json(status)
      if (url.includes('/api/agent/session')) return Response.json({ id: 's1' })
      if (url.includes('/api/agent/turn')) return Response.json({ ok: true })
      if (url.includes('/api/agent/approve')) {
        approved = true
        expect(JSON.parse(String(init?.body)).approve).toBe(true)
        return Response.json({ ok: true })
      }
      if (url.includes('/api/agent/events')) {
        pollCount++
        if (!approved) {
          return Response.json({
            status: 'awaiting_approval',
            nextAfter: 4,
            events: [
              { seq: 0, type: 'message', text: 'Proposing a value change for R1.' },
              { seq: 1, type: 'tool_call', tool: 'plan_propose', status: 'running' },
              { seq: 2, type: 'proposal', proposalId: 'p1', tool: 'plan_propose', summary: 'R1 value → 10k' },
              { seq: 3, type: 'approval_required', proposalId: 'p1' },
            ],
          })
        }
        return Response.json({
          status: 'done',
          nextAfter: 6,
          events: [
            { seq: 4, type: 'tool_result', tool: 'plan_propose', status: 'done', text: 'Plan applied: R1 value → 10k' },
            { seq: 5, type: 'done' },
          ],
        })
      }
      return Response.json({})
    })
    vi.stubGlobal('fetch', fetchMock)
    const user = userEvent.setup()
    render(<EditorShell projectId="reference" />)

    await user.type(screen.getByRole('textbox', { name: /Tell Imaan/ }), 'change R1 to 10k')
    await user.click(screen.getByRole('button', { name: /Send message/ }))

    expect(await screen.findByText('Proposing a value change for R1.')).toBeInTheDocument()
    expect(await screen.findByText('R1 value → 10k')).toBeInTheDocument()
    const approveButton = await screen.findByRole('button', { name: /^Approve/ })
    await user.click(approveButton)

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/agent/approve', expect.objectContaining({ method: 'POST' })))
    expect(await screen.findByText(/Plan applied/)).toBeInTheDocument()
    expect(screen.getByRole('img', { name: /schematic/i })).toHaveAttribute('src', '/reference/schematic.svg?v=1')
    expect(pollCount).toBeGreaterThan(1)
  })
})