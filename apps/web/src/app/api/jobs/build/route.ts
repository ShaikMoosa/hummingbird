import { errorResponse, optionalString, readJsonBody } from '@engine/server/errors';
import { startBuildJob } from '@engine/server/jobs';

export const runtime = 'nodejs';

export async function POST(request: Request) {
  try {
    const body = await readJsonBody(request);
    const job = startBuildJob(optionalString(body, 'project') ?? 'reference');
    return Response.json(job, { status: 202 });
  } catch (error) {
    return errorResponse(error, 'Build job failed');
  }
}
