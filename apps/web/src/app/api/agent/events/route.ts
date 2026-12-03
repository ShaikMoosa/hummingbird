import { getSession } from '@engine/server/agent/orchestrator';

export const runtime = 'nodejs';

export async function GET(request: Request) {
  const url = new URL(request.url);
  const sessionId = url.searchParams.get('sessionId') ?? '';
  const after = Number(url.searchParams.get('after') ?? '0');
  const from = Number.isFinite(after) && after > 0 ? Math.floor(after) : 0;
  const session = getSession(sessionId);
  if (!session) return Response.json({ error: 'Unknown session' }, { status: 404 });
  const events = session.events.filter((event) => event.seq >= from);
  return Response.json({ events, nextAfter: session.nextSeq, status: session.status });
}