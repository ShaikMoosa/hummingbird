import { getSession, startTurn, validateTurnMode } from '@engine/server/agent/orchestrator';
import { errorResponse, HttpError, optionalString, readJsonBody } from '@engine/server/errors';

export const runtime = 'nodejs';

export async function POST(request: Request) {
  try {
    const body = await readJsonBody(request);
    const sessionId = optionalString(body, 'sessionId');
    const session = sessionId ? getSession(sessionId) : null;
    if (!session) throw new HttpError(404, 'Unknown session');
    const text = optionalString(body, 'text')?.trim();
    if (!text) throw new HttpError(400, 'text required');
    const requested = optionalString(body, 'mode');
    const mode = requested === undefined ? undefined : validateTurnMode(requested);
    if (session.status === 'running' || session.status === 'awaiting_approval') {
      throw new HttpError(409, 'a turn is already in flight');
    }
    // Turn failures are streamed as session events, so the response only acknowledges the claim.
    void startTurn(session.id, text, mode).catch(() => {});
    return Response.json({ ok: true }, { status: 202 });
  } catch (error) {
    return errorResponse(error, 'Agent turn failed');
  }
}
