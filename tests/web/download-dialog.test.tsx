import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EditorShell } from '../../apps/web/src/components/editor/editor-shell'

const status = {
  project: 'reference',
  engine: { available: true },
  kicad: { available: true, version: '10.0.8' },
  files: { plan: true, schematic: true, pcb: true },
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('download dialog', () => {
  it('downloads a real export through the browser helper', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/api/engine/status')) return Response.json(status)
      return new Response('zip-data', { status: 200, headers: { 'content-type': 'application/zip' } })
    })
    vi.stubGlobal('fetch', fetchMock)
    vi.stubGlobal('URL', {
      ...URL,
      createObjectURL: vi.fn(() => 'blob:test'),
      revokeObjectURL: vi.fn(),
    })
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    const user = userEvent.setup()
    render(<EditorShell projectId="reference" />)

    await user.click(screen.getByRole('button', { name: 'Download' }))
    const dialog = await screen.findByRole('dialog', { name: /Download files/i })
    await user.click(within(dialog).getAllByRole('button', { name: 'Download' })[0]!)

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/exports/kicad?project=reference'))
    expect(click).toHaveBeenCalledOnce()
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:test')
  })

  it('shows export failures inline', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/api/engine/status')) return Response.json(status)
      return Response.json({ error: 'Export failed' }, { status: 500 })
    }))
    const user = userEvent.setup()
    render(<EditorShell projectId="reference" />)

    await user.click(screen.getByRole('button', { name: 'Download' }))
    const dialog = await screen.findByRole('dialog', { name: /Download files/i })
    await user.click(within(dialog).getAllByRole('button', { name: 'Download' })[0]!)

    expect(await screen.findByRole('alert')).toHaveTextContent('Export failed')
  })
})
