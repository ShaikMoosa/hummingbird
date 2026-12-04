import { afterEach, describe, expect, it, vi } from 'vitest'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createIsolatedWorkspace } from '../helpers/isolated-workspace'
import { resolveProject } from '@engine/server/engine'

const runDrc = vi.fn()
vi.mock('@engine/server/engine', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@engine/server/engine')>()
  return { ...actual, runDrc: (...args: unknown[]) => runDrc(...args) }
})

const { POST: drc } = await import('@/app/api/checks/drc/route')
const { POST: createAgentSession } = await import('@/app/api/agent/session/route')
const { POST: turn } = await import('@/app/api/agent/turn/route')
const { GET: exportFile } = await import('@/app/api/exports/[format]/route')
const { GET: preview } = await import('@/app/api/previews/[asset]/route')

function post(body: string) {
  return new Request('http://localhost/api', { method: 'POST', headers: { 'content-type': 'application/json' }, body })
}

describe('workspace preview API', () => {
  it('serves current workspace bytes for every allowed preview without caching or sniffing', async () => {
    const workspace = createIsolatedWorkspace()
    try {
      resolveProject('reference')
      for (const [asset, contentType] of [
        ['schematic.svg', 'image/svg+xml'],
        ['pcb-front.svg', 'image/svg+xml'],
        ['pcb-back.svg', 'image/svg+xml'],
        ['board.glb', 'model/gltf-binary'],
      ]) {
        const bytes = new Uint8Array([0, 1, 2, 127, 255])
        writeFileSync(join(workspace.root, 'apps', 'web', 'public', 'reference', asset!), bytes)
        const response = await preview(
          new Request(`http://localhost/api/previews/${asset}?project=reference`),
          { params: Promise.resolve({ asset: asset! }) },
        )
        expect(response.status).toBe(200)
        expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes)
        expect(response.headers.get('content-type')).toBe(contentType)
        expect(response.headers.get('cache-control')).toBe('no-store')
        expect(response.headers.get('x-content-type-options')).toBe('nosniff')
        expect(response.headers.get('content-security-policy')).toContain('sandbox')
      }
    } finally {
      workspace.cleanup()
    }
  })

  it('rejects unknown assets and projects without exposing arbitrary files', async () => {
    for (const asset of ['../secret', 'constructor', 'routed.kicad_pcb']) {
      const response = await preview(new Request('http://localhost/api/previews/unknown'), { params: Promise.resolve({ asset }) })
      expect(response.status).toBe(404)
      expect(await response.json()).toEqual({ error: 'Unknown preview' })
    }
    const response = await preview(
      new Request('http://localhost/api/previews/schematic.svg?project=../private'),
      { params: Promise.resolve({ asset: 'schematic.svg' }) },
    )
    expect(response.status).toBe(400)
  })
})

describe('API route errors', () => {
  afterEach(() => {
    runDrc.mockReset()
    vi.restoreAllMocks()
  })

  it('answers a malformed JSON body with 400, not 500', async () => {
    const response = await drc(post('{not json'))
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: 'Request body must be valid JSON' })
  })

  it('rejects a body that is not an object, and a field of the wrong type', async () => {
    expect((await drc(post('[]'))).status).toBe(400)
    const response = await drc(post(JSON.stringify({ project: 42 })))
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: 'project must be a string' })
  })

  it('maps an unknown project to 400 by type, not by message text', async () => {
    const response = await drc(post(JSON.stringify({ project: '../private' })))
    expect(response.status).toBe(400)
    expect((await response.json()).error).toMatch(/^Unknown project/)
    expect(runDrc).not.toHaveBeenCalled()
  })

  it('returns only a redacted first line of an engine failure and logs the rest', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    runDrc.mockRejectedValue(new Error(
      'humming-engine drc failed (exit 1): kicad-cli not found at C:\\Program Files\\KiCad\\bin\\kicad-cli.exe\n'
      + 'stack line /home/dev/hummingbird/target/release/humming-engine',
    ))
    const response = await drc(post('{}'))
    expect(response.status).toBe(500)
    const { error } = await response.json()
    expect(error).toBe('DRC failed: humming-engine drc failed (exit 1): kicad-cli not found at [path]')
    expect(error).not.toMatch(/Program Files|home\/dev|stack line/)
    expect(log).toHaveBeenCalledOnce()
  })

  it('keeps status and extra fields of typed agent errors', async () => {
    const response = await createAgentSession(post(JSON.stringify({ mode: 'sudo' })))
    expect(response.status).toBe(400)
    expect((await response.json()).error).toMatch(/^unsupported agent mode/)
    const missing = await turn(post(JSON.stringify({ sessionId: 'nope', text: 'hi' })))
    expect(missing.status).toBe(404)
  })

  it('refuses a cross-site simple request and a foreign origin before doing any work', async () => {
    const plain = new Request('http://localhost/api', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{}' })
    const response = await drc(plain)
    expect(response.status).toBe(415)
    expect(runDrc).not.toHaveBeenCalled()

    const foreign = new Request('http://localhost/api', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://evil.example' },
      body: '{}',
    })
    expect((await drc(foreign)).status).toBe(403)
    expect(runDrc).not.toHaveBeenCalled()
  })

  it('accepts JSON from its own origin, from no origin, and from an allowed extra origin', async () => {
    runDrc.mockResolvedValue({ errors: 0, warnings: 0, unconnected: 0, violations: [] })
    const from = (origin?: string) => new Request('http://localhost/api', {
      method: 'POST',
      headers: { 'content-type': 'application/json; charset=utf-8', ...(origin ? { origin } : {}) },
      body: '{}',
    })
    expect((await drc(from('http://localhost'))).status).toBe(200)
    expect((await drc(from())).status).toBe(200)
    vi.stubEnv('HUM_ALLOWED_ORIGINS', 'https://pcb.example.com')
    try {
      expect((await drc(from('https://pcb.example.com'))).status).toBe(200)
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('rejects an unsupported export format with 400', async () => {
    const response = await exportFile(
      new Request('http://localhost/api/exports/exe'),
      { params: Promise.resolve({ format: 'exe' }) },
    )
    expect(response.status).toBe(400)
    expect((await response.json()).error).toBe('Unsupported export: exe')
  })
})
