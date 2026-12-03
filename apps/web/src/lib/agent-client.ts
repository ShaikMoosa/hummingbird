export interface AgentEvent {
  seq: number
  type: 'message' | 'tool_call' | 'tool_result' | 'proposal' | 'approval_required' | 'error' | 'done'
  text?: string
  tool?: string
  status?: 'running' | 'done' | 'error' | 'awaiting_approval'
  proposalId?: string
  summary?: string
  error?: string
}

export interface AgentEventsResponse {
  events: AgentEvent[]
  nextAfter: number
  status: string
}

async function post<T>(url: string, body: unknown): Promise<T> {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!response.ok) throw new Error(`Agent request failed (${response.status})`)
  return response.json() as Promise<T>
}

export function createAgentSession(project: string, mode: string, effort: string): Promise<{ id: string }> {
  return post<{ id: string }>('/api/agent/session', { project, mode, effort })
}

export function startAgentTurn(sessionId: string, text: string, mode?: string): Promise<{ ok: boolean }> {
  return post<{ ok: boolean }>('/api/agent/turn', { sessionId, text, mode })
}

export class AgentSessionGoneError extends Error {}

export async function fetchAgentEvents(sessionId: string, after: number, signal?: AbortSignal): Promise<AgentEventsResponse> {
  const response = await fetch(`/api/agent/events?sessionId=${encodeURIComponent(sessionId)}&after=${after}`, { signal })
  if (response.status === 404) throw new AgentSessionGoneError('Agent session expired, start a new chat')
  if (!response.ok) throw new Error(`Agent events failed (${response.status})`)
  return response.json() as Promise<AgentEventsResponse>
}

export function approveAgentProposal(sessionId: string, proposalId: string, approve: boolean): Promise<{ ok: boolean }> {
  return post<{ ok: boolean }>('/api/agent/approve', { sessionId, proposalId, approve })
}

export function cancelAgentTurn(sessionId: string): Promise<{ ok: boolean }> {
  return post<{ ok: boolean }>('/api/agent/cancel', { sessionId })
}