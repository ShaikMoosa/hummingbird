import { createSession } from '@engine/server/agent/orchestrator';
import { errorResponse, optionalString, readJsonBody, UnknownProjectError } from '@engine/server/errors';

export const runtime = 'nodejs';

export async function POST(request: Request) {
  try {
    const body = await readJsonBody(request);
    const project = optionalString(body, 'project') ?? 'reference';
    if (project !== 'reference') throw new UnknownProjectError(project);
    const session = createSession(project, optionalString(body, 'mode') ?? 'plan', optionalString(body, 'effort') ?? 'Low');
    return Response.json({ id: session.id }, { status: 201 });
  } catch (error) {
    return errorResponse(error, 'Agent session failed');
  }
}
