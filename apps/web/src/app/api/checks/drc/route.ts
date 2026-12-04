import { errorResponse, optionalString, readJsonBody } from '@engine/server/errors';
import { resolveProject, runDrc } from '@engine/server/engine';

export const runtime = 'nodejs';

export async function POST(request: Request) {
  try {
    const body = await readJsonBody(request);
    const project = resolveProject(optionalString(body, 'project') ?? 'reference');
    return Response.json(await runDrc(project));
  } catch (error) {
    return errorResponse(error, 'DRC failed');
  }
}
