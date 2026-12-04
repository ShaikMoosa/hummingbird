import { errorResponse, optionalString, readJsonBody } from '@engine/server/errors';
import { resolveProject, runErc } from '@engine/server/engine';

export const runtime = 'nodejs';

export async function POST(request: Request) {
  try {
    const body = await readJsonBody(request);
    const project = resolveProject(optionalString(body, 'project') ?? 'reference');
    return Response.json(await runErc(project));
  } catch (error) {
    return errorResponse(error, 'ERC failed');
  }
}
