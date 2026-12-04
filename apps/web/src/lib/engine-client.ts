import type { DrcResult, EngineStatus, ErcResult, SchematicRegenerationResult } from '@engine/server/engine'
import type { EngineJob } from '@engine/server/jobs'

/** A non-2xx API answer, keeping its status so callers can tell "gone" (404) from a transient failure. */
export class RequestError extends Error {
  readonly status: number

  constructor(status: number, message: string) {
    super(message)
    this.name = 'RequestError'
    this.status = status
  }
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init)
  const text = await response.text()
  let body: (T & { error?: string }) | null = null
  try {
    body = text ? JSON.parse(text) as T & { error?: string } : {} as T & { error?: string }
  } catch {
    // A proxy or crash page is not JSON; report the HTTP status instead of a SyntaxError.
  }
  if (!response.ok) throw new RequestError(response.status, body?.error ?? (response.statusText || `HTTP ${response.status}`))
  if (body === null) throw new RequestError(response.status, 'Server returned a response that is not JSON')
  return body
}

export function fetchEngineStatus(projectId: string) {
  return requestJson<EngineStatus>(`/api/engine/status?project=${encodeURIComponent(projectId)}`)
}

export function runCheck(kind: 'erc' | 'drc', projectId: string) {
  const init = {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ project: projectId }),
  }
  return kind === 'erc'
    ? requestJson<ErcResult>(`/api/checks/${kind}`, init)
    : requestJson<DrcResult>(`/api/checks/${kind}`, init)
}

export function regenerateSchematic(projectId: string) {
  return requestJson<SchematicRegenerationResult>('/api/schematic/regenerate', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ project: projectId }),
  })
}

export function startBuild(projectId: string) {
  return requestJson<EngineJob>('/api/jobs/build', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ project: projectId }),
  })
}

export function fetchJob(id: string) {
  return requestJson<EngineJob>(`/api/jobs/${encodeURIComponent(id)}`)
}
