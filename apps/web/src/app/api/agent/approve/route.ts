import { approveProposal, getSession } from '@engine/server/agent/orchestrator';
import { errorResponse, HttpError, optionalString, readJsonBody } from '@engine/server/errors';

export const runtime = 'nodejs';

export async function POST(request: Request) {
  try {
    const body = await readJsonBody(request);
    const sessionId = optionalString(body, 'sessionId');
    const proposalId = optionalString(body, 'proposalId');
    if (!sessionId || !getSession(sessionId)) throw new HttpError(404, 'Unknown session');
    if (!proposalId) throw new HttpError(400, 'proposalId required');
    await approveProposal(sessionId, proposalId, body.approve === true);
    return Response.json({ ok: true });
  } catch (error) {
    return errorResponse(error, 'Approval failed');
  }
}
