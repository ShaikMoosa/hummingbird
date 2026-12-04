import { act, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EditorProvider, MAX_JOB_POLL_FAILURES, useEditor } from '../../apps/web/src/components/editor/editor-provider'

const status = {
  project: 'reference',
  engine: { available: true },
  kicad: { available: true, version: '10.0.8' },
  files: { plan: true, schematic: true, pcb: true },
}

function wrapper({ children }: { children: ReactNode }) {
  return <EditorProvider projectId="reference">{children}</EditorProvider>
}

afterEach(() => vi.unstubAllGlobals())

describe('editor engine state', () => {
  it('stores live ERC results and clears the running state', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/api/engine/status')) return Response.json(status)
      return Response.json({ errors: 0, warnings: 2, violations: [] })
    }))
    const { result } = renderHook(() => useEditor(), { wrapper })
    await waitFor(() => expect(result.current.state.engineStatus.status).toBe('success'))

    await act(async () => result.current.runErc())

    expect(result.current.state.checks.erc.status).toBe('success')
    expect(result.current.state.checks.erc.result?.errors).toBe(0)
    expect(result.current.state.checks.erc.result?.warnings).toBe(2)
    expect(result.current.state.operation).toBeNull()
  })

  it('regenerates the schematic, stores ERC, and advances the preview revision', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/api/engine/status')) return Response.json(status)
      return Response.json({
        components: 19,
        nets: 17,
        erc: { errors: 0, warnings: 36, violations: [] },
        previewUrl: '/api/previews/schematic.svg?project=reference&v=2',
      })
    }))
    const { result } = renderHook(() => useEditor(), { wrapper })
    await waitFor(() => expect(result.current.state.engineStatus.status).toBe('success'))

    await act(async () => result.current.regenerateSchematic())

    expect(result.current.state.checks.erc.result?.errors).toBe(0)
    expect(result.current.state.previewRevision).toBe(1)
    expect(result.current.state.operation).toBeNull()
  })

  it('retries transient job polling failures without abandoning the server job', async () => {
    let polls = 0
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/api/engine/status')) return Response.json(status)
      if (url === '/api/jobs/build') return Response.json({ id: 'job-retry', project: 'reference', stage: 'queued', startedAt: new Date().toISOString() }, { status: 202 })
      polls += 1
      if (polls === 1) throw new Error('Temporary poll failure')
      return Response.json({
        id: 'job-retry',
        project: 'reference',
        stage: polls === 2 ? 'routing' : 'completed',
        startedAt: new Date().toISOString(),
        finishedAt: polls === 2 ? undefined : new Date().toISOString(),
        result: polls === 2 ? undefined : {
          build: { components: 19, nets: 17, unconnected: 0, boardPath: 'unrouted.kicad_pcb' },
          route: { unconnected: 0, errors: 0, routedPath: 'routed.kicad_pcb' },
          drc: { errors: 0, unconnected: 0, warnings: 66, violations: [] },
        },
      })
    }))
    const { result } = renderHook(() => useEditor(), { wrapper })
    await waitFor(() => expect(result.current.state.engineStatus.status).toBe('success'))

    await act(async () => result.current.startBuild())

    expect(polls).toBeGreaterThanOrEqual(3)
    expect(result.current.state.job?.id).toBe('job-retry')
    expect(result.current.state.job?.stage).toBe('completed')
    expect(result.current.state.operation).toBeNull()
  }, 8000)

  it('stops polling a job the server no longer knows and reports it failed', async () => {
    let polls = 0
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/api/engine/status')) return Response.json(status)
      if (url === '/api/jobs/build') return Response.json({ id: 'job-gone', project: 'reference', stage: 'queued', startedAt: new Date().toISOString() }, { status: 202 })
      polls += 1
      return Response.json({ error: 'Job not found' }, { status: 404 })
    }))
    const { result } = renderHook(() => useEditor(), { wrapper })
    await waitFor(() => expect(result.current.state.engineStatus.status).toBe('success'))

    await act(async () => result.current.startBuild())

    expect(polls).toBe(1)
    expect(result.current.state.job?.stage).toBe('failed')
    expect(result.current.state.job?.error).toMatch(/no longer knows this build job/)
    expect(result.current.state.operation).toBeNull()
  }, 8000)

  it('gives up after repeated poll failures instead of polling forever', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      let polls = 0
      vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input)
        if (url.includes('/api/engine/status')) return Response.json(status)
        if (url === '/api/jobs/build') return Response.json({ id: 'job-down', project: 'reference', stage: 'queued', startedAt: new Date().toISOString() }, { status: 202 })
        polls += 1
        return new Response('<html>Bad Gateway</html>', { status: 502, statusText: 'Bad Gateway' })
      }))
      const { result } = renderHook(() => useEditor(), { wrapper })
      await waitFor(() => expect(result.current.state.engineStatus.status).toBe('success'))

      const build = act(async () => result.current.startBuild())
      for (let i = 0; i < 10 && polls < MAX_JOB_POLL_FAILURES; i += 1) await vi.advanceTimersByTimeAsync(5000)
      await build

      expect(polls).toBe(MAX_JOB_POLL_FAILURES)
      expect(result.current.state.job?.stage).toBe('failed')
      expect(result.current.state.job?.error).toMatch(/Lost contact .*Bad Gateway/)
      expect(result.current.state.operation).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('polls build jobs until completion and stores final DRC', async () => {
    let polls = 0
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/api/engine/status')) return Response.json(status)
      if (url === '/api/jobs/build') return Response.json({ id: 'job-1', project: 'reference', stage: 'queued', startedAt: new Date().toISOString() }, { status: 202 })
      polls += 1
      return Response.json({
        id: 'job-1',
        project: 'reference',
        stage: polls === 1 ? 'routing' : 'completed',
        startedAt: new Date().toISOString(),
        finishedAt: polls === 1 ? undefined : new Date().toISOString(),
        result: polls === 1 ? undefined : {
          build: { components: 19, nets: 17, unconnected: 0, boardPath: 'unrouted.kicad_pcb' },
          route: { unconnected: 0, errors: 0, routedPath: 'routed.kicad_pcb' },
          drc: { errors: 0, unconnected: 0, warnings: 66, violations: [] },
        },
      })
    }))
    const { result } = renderHook(() => useEditor(), { wrapper })
    await waitFor(() => expect(result.current.state.engineStatus.status).toBe('success'))

    await act(async () => result.current.startBuild())

    expect(result.current.state.job?.stage).toBe('completed')
    expect(result.current.state.checks.drc.result?.errors).toBe(0)
    expect(result.current.state.operation).toBeNull()
  })
})
