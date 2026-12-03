import { getSession, startTurn, validateTurnMode } from '@engine/server/agent/orchestrator';

export const runtime = 'nodejs';

export async function POST(request: Request) {
  let session;
  let text: string;
  let mode: string | undefined;
  try {
    const body = (await request.json()) as { sessionId?: string; text?: string; mode?: string };
    session = body.sessionId ? getSession(body.sessionId) : null;
    if (!session) return Response.json({ error: 'Unknown session' }, { status: 404 });
    if (typeof body.text !== 'string' || body.text.trim().length === 0) return Response.json({ error: 'text required' }, { status: 400 });
    if (body.mode !== undefined) mode = validateTurnMode(body.mode);
    text = body.text.trim();
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : 'Agent turn failed' }, { status: 400 });
  }
  if (session.status === 'running' || session.status === 'awaiting_approval') {
    return Response.json({ error: 'a turn is already in flight' }, { status: 409 });
  }
  // Turn failures are streamed as session events, so the response only acknowledges the claim.
  void startTurn(session.id, text, mode).catch(() => {});
  return Response.json({ ok: true }, { status: 202 });
}
