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

describe('editor engine commands', () => {
  it('runs ERC from the Tools menu and shows the live result', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/api/engine/status')) return Response.json(status)
      return Response.json({ errors: 0, warnings: 1, violations: [] })
    })
    vi.stubGlobal('fetch', fetchMock)
    const user = userEvent.setup()
    render(<EditorShell projectId="reference" />)
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining('/api/engine/status'), undefined))

    await user.click(screen.getByRole('button', { name: /Tools/ }))
    await user.click(await screen.findByRole('menuitem', { name: 'Run ERC' }))

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/checks/erc', expect.objectContaining({ method: 'POST' })))
    expect(await screen.findByText('ERC 0')).toBeInTheDocument()
  })

  it('regenerates the schematic and cache-busts the preview', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/api/engine/status')) return Response.json(status)
      return Response.json({
        components: 19,
        nets: 17,
        erc: { errors: 0, warnings: 0, violations: [] },
        previewUrl: '/api/previews/schematic.svg?project=reference&v=2',
      })
    })
    vi.stubGlobal('fetch', fetchMock)
    const user = userEvent.setup()
    render(<EditorShell projectId="reference" />)

    expect(screen.getByRole('img', { name: /schematic/i })).toHaveAttribute('src', '/api/previews/schematic.svg?project=reference&v=0')

    await user.click(screen.getByRole('button', { name: /Commands/ }))
    await user.click(await screen.findByRole('option', { name: 'Regenerate schematic' }))

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/schematic/regenerate', expect.objectContaining({ method: 'POST' })))
    await waitFor(() => expect(screen.getByRole('img', { name: /schematic/i })).toHaveAttribute('src', '/api/previews/schematic.svg?project=reference&v=1'))
  })

  it('starts a build and route job from the command palette', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/api/engine/status')) return Response.json(status)
      return Response.json({
        id: 'job-1',
        project: 'reference',
        stage: 'completed',
        startedAt: new Date().toISOString(),
        finishedAt: new Date().toISOString(),
        result: {
          build: { components: 19, nets: 17, unconnected: 0, boardPath: 'unrouted.kicad_pcb' },
          route: { unconnected: 0, errors: 0, routedPath: 'routed.kicad_pcb' },
          drc: { errors: 0, unconnected: 0, warnings: 66, violations: [] },
        },
      }, { status: 202 })
    })
    vi.stubGlobal('fetch', fetchMock)
    const user = userEvent.setup()
    render(<EditorShell projectId="reference" />)

    await user.click(screen.getByRole('button', { name: /Commands/ }))
    await user.click(await screen.findByRole('option', { name: 'Build and route board' }))

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/jobs/build', expect.objectContaining({ method: 'POST' })))
    expect(await screen.findByText('DRC 0')).toBeInTheDocument()
  })

  it('refreshes an open PCB preview after the native build completes', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/api/engine/status')) return Response.json(status)
      return Response.json({
        id: 'job-1',
        project: 'reference',
        stage: 'completed',
        startedAt: new Date().toISOString(),
        finishedAt: new Date().toISOString(),
        result: {
          build: { components: 19, nets: 17, unconnected: 0, boardPath: 'unrouted.kicad_pcb' },
          route: { unconnected: 0, errors: 0, routedPath: 'routed.kicad_pcb' },
          drc: { errors: 0, unconnected: 0, warnings: 0, violations: [] },
        },
      }, { status: 202 })
    })
    vi.stubGlobal('fetch', fetchMock)
    const user = userEvent.setup()
    render(<EditorShell projectId="reference" />)

    await user.click(screen.getByRole('tab', { name: 'PCB' }))
    expect(screen.getByRole('img', { name: 'PCB front' })).toHaveAttribute('src', '/api/previews/pcb-front.svg?project=reference&v=0')
    await user.click(screen.getByRole('button', { name: 'Back' }))
    expect(screen.getByRole('img', { name: 'PCB back' })).toHaveAttribute('src', '/api/previews/pcb-back.svg?project=reference&v=0')

    await user.click(screen.getByRole('button', { name: /Commands/ }))
    await user.click(await screen.findByRole('option', { name: 'Build and route board' }))

    expect(await screen.findByText('DRC 0')).toBeInTheDocument()
    expect(screen.getByRole('img', { name: 'PCB back' })).toHaveAttribute('src', '/api/previews/pcb-back.svg?project=reference&v=1')
    await user.click(screen.getByRole('button', { name: 'Front' }))
    expect(screen.getByRole('img', { name: 'PCB front' })).toHaveAttribute('src', '/api/previews/pcb-front.svg?project=reference&v=1')
  })

  it('shows a DRC API failure in the status bar', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/api/engine/status')) return Response.json(status)
      return Response.json({ error: 'KiCad DRC failed' }, { status: 500 })
    }))
    const user = userEvent.setup()
    render(<EditorShell projectId="reference" />)

    await user.click(screen.getByRole('button', { name: /Tools/ }))
    await user.click(await screen.findByRole('menuitem', { name: 'Run DRC' }))

    expect(await screen.findByText('DRC error')).toBeInTheDocument()
  })
})
