import { resolveProject, runDrc } from '@engine/server/engine';

export const runtime = 'nodejs';

export async function POST(request: Request) {
  try {
    const body = await request.json() as { project?: string };
    const project = resolveProject(body.project ?? 'reference');
    return Response.json(await runDrc(project));
  } catch (error) {
    const message = error instanceof Error ? error.message : 'DRC failed';
    return Response.json({ error: message }, { status: message.startsWith('Unknown project') ? 400 : 500 });
  }
}
