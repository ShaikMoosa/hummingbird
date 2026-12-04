import { cancelSession, getSession } from '@engine/server/agent/orchestrator';
import { errorResponse, HttpError, optionalString, readJsonBody } from '@engine/server/errors';

export const runtime = 'nodejs';

export async function POST(request: Request) {
  try {
    const body = await readJsonBody(request);
    const sessionId = optionalString(body, 'sessionId');
    if (!sessionId || !getSession(sessionId)) throw new HttpError(404, 'Unknown session');
    cancelSession(sessionId);
    return Response.json({ ok: true });
  } catch (error) {
    return errorResponse(error, 'Cancel failed');
  }
}
