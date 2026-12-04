/** An error whose message is safe to show the client, with the HTTP status it maps to. */
export class HttpError extends Error {
  readonly status: number;
  readonly extra: Record<string, unknown>;

  constructor(status: number, message: string, extra: Record<string, unknown> = {}) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.extra = extra;
  }
}

export class UnknownProjectError extends HttpError {
  constructor(id: string) {
    super(400, `Unknown project: ${id.slice(0, 64)}`);
    this.name = 'UnknownProjectError';
  }
}

/**
 * Replace absolute Windows and POSIX paths with `[path]`, so server layout never reaches a client. A Windows
 * directory may contain single spaces (`C:\Program Files\KiCad\...`); the last segment may not.
 */
export function redactPaths(message: string): string {
  return message
    .replace(/[A-Za-z]:[\\/](?:[^\s'"\\/]+(?: [^\s'"\\/]+)*[\\/])*[^\s'"\\/]*/g, '[path]')
    .replace(/(?:[\\/][\w.-]+){2,}[\\/]*/g, '[path]');
}

const MAX_CLIENT_DETAIL = 300;

/**
 * The client-facing text for an unexpected failure: the caller's label plus the first line of the error,
 * with paths redacted. Engine errors carry the tool's whole stderr after their first line; that stays in the
 * server log.
 */
export function clientMessage(fallback: string, error: unknown): string {
  const raw = error instanceof Error ? error.message : '';
  const firstLine = raw.split(/\r?\n/, 1)[0]?.trim() ?? '';
  const detail = redactPaths(firstLine).slice(0, MAX_CLIENT_DETAIL);
  return detail ? `${fallback}: ${detail}` : fallback;
}

/** Parse a request body that must be a JSON object; anything else is the client's error, not ours. */
export async function readJsonBody(request: Request): Promise<Record<string, unknown>> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    throw new HttpError(400, 'Request body must be valid JSON');
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new HttpError(400, 'Request body must be a JSON object');
  }
  return body as Record<string, unknown>;
}

/** Read an optional string field from a parsed body, rejecting any other type. */
export function optionalString(body: Record<string, unknown>, key: string): string | undefined {
  const value = body[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'string') throw new HttpError(400, `${key} must be a string`);
  return value;
}

/**
 * Turn a thrown error into a JSON response. An `HttpError` keeps its status and message; anything else is
 * logged in full on the server and answered with a 500 carrying only `clientMessage`.
 */
export function errorResponse(error: unknown, fallback: string): Response {
  if (error instanceof HttpError) {
    return Response.json({ error: error.message, ...error.extra }, { status: error.status });
  }
  console.error(`${fallback}:`, error);
  return Response.json({ error: clientMessage(fallback, error) }, { status: 500 });
}
