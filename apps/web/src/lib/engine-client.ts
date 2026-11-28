import type { DrcResult, EngineStatus, ErcResult, SchematicRegenerationResult } from '@engine/server/engine'
import type { EngineJob } from '@engine/server/jobs'

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init)
  const text = await response.text()
  const body = text ? JSON.parse(text) as T & { error?: string } : {} as T & { error?: string }
  if (!response.ok) throw new Error(body.error ?? response.statusText)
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
