import { errorResponse } from '@engine/server/errors';
import { getEngineStatus } from '@engine/server/engine';

export const runtime = 'nodejs';

export async function GET(request: Request) {
  const project = new URL(request.url).searchParams.get('project') ?? 'reference';
  try {
    return Response.json(await getEngineStatus(project));
  } catch (error) {
    return errorResponse(error, 'Engine status failed');
  }
}
