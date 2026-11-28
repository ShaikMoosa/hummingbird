import { exportProject } from '@engine/server/exports';

export const runtime = 'nodejs';

export async function GET(request: Request, context: { params: Promise<{ format: string }> }) {
  const { format } = await context.params;
  const project = new URL(request.url).searchParams.get('project') ?? 'reference';
  try {
    const result = await exportProject(format, project);
    return new Response(Uint8Array.from(result.body).buffer, {
      headers: {
        'content-type': result.contentType,
        'content-disposition': `attachment; filename="${result.filename}"`,
        'cache-control': 'no-store',
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Export failed';
    return Response.json(
      { error: message },
      { status: message.startsWith('Unknown project') || message.startsWith('Unsupported export') ? 400 : 500 },
    );
  }
}
