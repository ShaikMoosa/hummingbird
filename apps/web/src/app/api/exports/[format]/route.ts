import { errorResponse } from '@engine/server/errors';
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
        // A CSV cannot carry its own warnings; the count travels with the download, the text in the manifest.
        ...(result.warnings.length > 0 ? { 'x-export-warnings': String(result.warnings.length) } : {}),
      },
    });
  } catch (error) {
    return errorResponse(error, 'Export failed');
  }
}
