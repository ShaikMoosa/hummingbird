import { getSession, startTurn } from '@engine/server/agent/orchestrator';

export const runtime = 'nodejs';

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as { sessionId?: string; text?: string };
    if (!body.sessionId || !getSession(body.sessionId)) return Response.json({ error: 'Unknown session' }, { status: 404 });
    if (typeof body.text !== 'string' || body.text.trim().length === 0) return Response.json({ error: 'text required' }, { status: 400 });
    void startTurn(body.sessionId, body.text.trim());
    return Response.json({ ok: true }, { status: 202 });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Agent turn failed';
    return Response.json({ error: message }, { status: 500 });
  }
}