import { readPreview } from '@engine/server/engine';
import { errorResponse } from '@engine/server/errors';

export const runtime = 'nodejs';

export async function GET(request: Request, context: { params: Promise<{ asset: string }> }) {
  const { asset } = await context.params;
  const project = new URL(request.url).searchParams.get('project') ?? 'reference';
  try {
    const result = await readPreview(project, asset);
    return new Response(Uint8Array.from(result.body).buffer, {
      headers: {
        'content-type': result.contentType,
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
        'content-security-policy': "default-src 'none'; sandbox",
      },
    });
  } catch (error) {
    return errorResponse(error, 'Preview failed');
  }
}
