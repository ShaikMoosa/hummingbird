import { startBuildJob } from '@engine/server/jobs';

export const runtime = 'nodejs';

export async function POST(request: Request) {
  try {
    const body = await request.json() as { project?: string };
    const job = startBuildJob(body.project ?? 'reference');
    return Response.json(job, { status: 202 });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Build job failed';
    return Response.json(
      { error: message },
      { status: message.startsWith('Unknown project') ? 400 : 500 },
    );
  }
}
