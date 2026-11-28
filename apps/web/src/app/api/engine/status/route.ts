import { getEngineStatus } from '@engine/server/engine';

export const runtime = 'nodejs';

export async function GET(request: Request) {
  const project = new URL(request.url).searchParams.get('project') ?? 'reference';
  try {
    return Response.json(await getEngineStatus(project));
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : 'Engine status failed' },
      { status: 400 },
    );
  }
}
