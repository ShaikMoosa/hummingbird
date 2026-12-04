import { errorResponse, optionalString, readJsonBody } from '@engine/server/errors';
import { regenerateSchematic, resolveProject } from '@engine/server/engine';

export const runtime = 'nodejs';

export async function POST(request: Request) {
  try {
    const body = await readJsonBody(request);
    const project = resolveProject(optionalString(body, 'project') ?? 'reference');
    return Response.json(await regenerateSchematic(project));
  } catch (error) {
    return errorResponse(error, 'Schematic regeneration failed');
  }
}
