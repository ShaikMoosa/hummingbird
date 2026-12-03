import { createSession, MAX_SESSIONS, SESSION_TTL_MS } from '@engine/server/agent/orchestrator';

export const runtime = 'nodejs';

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as { project?: string; mode?: string; effort?: string };
    const project = body.project ?? 'reference';
    if (project !== 'reference') return Response.json({ error: 'Unknown project' }, { status: 400 });
    const session = createSession(project, body.mode ?? 'plan', body.effort ?? 'Low');
    return Response.json({ id: session.id }, { status: 201 });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Agent session failed';
    if (message.startsWith('unsupported agent')) return Response.json({ error: message }, { status: 400 });
    if (message === 'agent session limit reached') {
      return Response.json({ error: message, retryAfterMs: SESSION_TTL_MS, maxSessions: MAX_SESSIONS }, { status: 429 });
    }
    return Response.json({ error: message }, { status: 500 });
  }
}
