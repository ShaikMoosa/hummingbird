import { cancelSession, getSession } from '@engine/server/agent/orchestrator';

export const runtime = 'nodejs';

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as { sessionId?: string };
    if (!body.sessionId || !getSession(body.sessionId)) return Response.json({ error: 'Unknown session' }, { status: 404 });
    cancelSession(body.sessionId);
    return Response.json({ ok: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Cancel failed';
    return Response.json({ error: message }, { status: 500 });
  }
}