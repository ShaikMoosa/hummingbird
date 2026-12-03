import { approveProposal, getSession } from '@engine/server/agent/orchestrator';

export const runtime = 'nodejs';

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as { sessionId?: string; proposalId?: string; approve?: boolean };
    if (!body.sessionId || !getSession(body.sessionId)) return Response.json({ error: 'Unknown session' }, { status: 404 });
    if (!body.proposalId) return Response.json({ error: 'proposalId required' }, { status: 400 });
    await approveProposal(body.sessionId, body.proposalId, body.approve === true);
    return Response.json({ ok: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Approval failed';
    return Response.json({ error: message }, { status: 500 });
  }
}