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
    expect(screen.getByRole('img', { name: /schematic/i })).toHaveAttribute('src', '/api/previews/schematic.svg?project=reference&v=1')
    expect(pollCount).toBeGreaterThan(1)
  })

  it('aborts in-flight event polling when the panel unmounts', async () => {
    let signal: AbortSignal | undefined
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/api/engine/status')) return Response.json(status)
      if (url.includes('/api/agent/session')) return Response.json({ id: 's1' })
      if (url.includes('/api/agent/turn')) return Response.json({ ok: true })
      if (url.includes('/api/agent/events')) {
        signal = init?.signal ?? undefined
        return new Promise<Response>((resolve) => setTimeout(() => resolve(Response.json({ status: 'running', nextAfter: 0, events: [] })), 50))
      }
      return Response.json({})
    })
    vi.stubGlobal('fetch', fetchMock)
    const user = userEvent.setup()
    const { unmount } = render(<EditorShell projectId="reference" />)

    await user.type(screen.getByRole('textbox', { name: /Tell Imaan/ }), 'check the plan')
    await user.click(screen.getByRole('button', { name: /Send message/ }))

    await waitFor(() => expect(signal).toBeDefined())
    expect(signal?.aborted).toBe(false)
    unmount()
    expect(signal?.aborted).toBe(true)
  })
})
const jsonResponse = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

describe('Imaan turn lifecycle', () => {
  it('resolves the running tool card instead of leaving a spinner behind', async () => {
    let approved = false
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/api/engine/status')) return jsonResponse(status)
      if (url.includes('/api/agent/session')) return jsonResponse({ id: 's1' })
      if (url.includes('/api/agent/turn')) return jsonResponse({ ok: true }, 202)
      if (url.includes('/api/agent/approve')) { approved = true; return jsonResponse({ ok: true }) }
      if (url.includes('/api/agent/events')) {
        return approved
          ? jsonResponse({ status: 'done', nextAfter: 5, events: [{ seq: 4, type: 'tool_result', tool: 'plan_propose', status: 'done', text: 'Plan applied: R1 value → 10k' }] })
          : jsonResponse({ status: 'awaiting_approval', nextAfter: 4, events: [
              { seq: 1, type: 'tool_call', tool: 'plan_propose', status: 'running' },
              { seq: 2, type: 'proposal', proposalId: 'p1', tool: 'plan_propose', summary: 'R1 value → 10k' },
              { seq: 3, type: 'approval_required', proposalId: 'p1', tool: 'plan_propose' },
            ] })
      }
      return jsonResponse({})
    }))
    const user = userEvent.setup()
    const { container } = render(<EditorShell projectId="reference" />)
    await user.type(screen.getByRole('textbox', { name: /Tell Imaan/ }), 'change R1 to 10k')
    await user.click(screen.getByRole('button', { name: /Send message/ }))
    await user.click(await screen.findByRole('button', { name: /^Approve/ }))
    expect(await screen.findByText(/Plan applied/)).toBeInTheDocument()
    expect(container.querySelectorAll('[role="log"] .animate-spin')).toHaveLength(0)
  })

  it('sends the selected mode with every turn', async () => {
    let turnBody: Record<string, unknown> | undefined
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/api/engine/status')) return jsonResponse(status)
      if (url.includes('/api/agent/session')) return jsonResponse({ id: 's1' })
      if (url.includes('/api/agent/turn')) { turnBody = JSON.parse(String(init?.body ?? '{}')); return jsonResponse({ ok: true }, 202) }
      if (url.includes('/api/agent/events')) return jsonResponse({ status: 'done', nextAfter: 1, events: [{ seq: 0, type: 'done' }] })
      return jsonResponse({})
    }))
    const user = userEvent.setup()
    render(<EditorShell projectId="reference" />)
    await user.click(await screen.findByRole('button', { name: /Agent/ }))
    await user.click(screen.getByRole('menuitem', { name: 'Ask' }))
    await user.type(screen.getByRole('textbox', { name: /Tell Imaan/ }), 'what is R1?')
    await user.click(screen.getByRole('button', { name: /Send message/ }))
    await waitFor(() => expect(turnBody).toBeDefined())
    expect(turnBody!.mode).toBe('ask')
    expect(turnBody!.text).toBe('what is R1?')
  })

  it('starts a fresh session after Stop and posts the next message', async () => {
    let sessionCalls = 0
    const turnBodies: Record<string, unknown>[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/api/engine/status')) return jsonResponse(status)
      if (url.includes('/api/agent/session')) { sessionCalls++; return jsonResponse({ id: `s${sessionCalls}` }) }
      if (url.includes('/api/agent/turn')) { turnBodies.push(JSON.parse(String(init?.body))); return jsonResponse({ ok: true }, 202) }
      if (url.includes('/api/agent/cancel')) return jsonResponse({ ok: true })
      if (url.includes('/api/agent/events')) return jsonResponse({ status: 'running', nextAfter: 0, events: [] })
      return jsonResponse({})
    }))
    const user = userEvent.setup()
    render(<EditorShell projectId="reference" />)
    await user.type(screen.getByRole('textbox', { name: /Tell Imaan/ }), 'check the plan')
    await user.click(screen.getByRole('button', { name: /Send message/ }))
    await user.click(await screen.findByRole('button', { name: /Stop agent/ }))
    await user.type(screen.getByRole('textbox', { name: /Tell Imaan/ }), 'change R1 to 10k')
    await user.click(screen.getByRole('button', { name: /Send message/ }))
    await waitFor(() => expect(turnBodies).toHaveLength(2))
    expect(sessionCalls).toBe(2)
    expect(turnBodies[1].text).toBe('change R1 to 10k')
  })

  it('stops polling when the session has been pruned', async () => {
    let eventsCalls = 0
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/api/engine/status')) return jsonResponse(status)
      if (url.includes('/api/agent/session')) return jsonResponse({ id: 's1' })
      if (url.includes('/api/agent/turn')) return jsonResponse({ ok: true }, 202)
      if (url.includes('/api/agent/events')) { eventsCalls++; return jsonResponse({ error: 'Unknown session' }, 404) }
      return jsonResponse({})
    }))
    const user = userEvent.setup()
    render(<EditorShell projectId="reference" />)
    await user.type(screen.getByRole('textbox', { name: /Tell Imaan/ }), 'check the plan')
    await user.click(screen.getByRole('button', { name: /Send message/ }))
    expect(await screen.findByText(/session expired/i)).toBeInTheDocument()
    await new Promise((resolve) => setTimeout(resolve, 400))
    expect(eventsCalls).toBe(1)
  })
})
