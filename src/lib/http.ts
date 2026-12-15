import { z } from 'zod';
import { ApiError } from './errors';

export function parseJsonText<T>(rawBody: string, schema: z.ZodType<T>): T {
  let json: unknown;
  try {
    json = rawBody.trim() === '' ? {} : JSON.parse(rawBody);
  } catch {
    throw new ApiError('invalid_body', 400, 'Request body must be valid JSON');
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) {
    throw new ApiError(
      'invalid_body',
      400,
      'Request body is invalid',
      parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    );
  }
  return parsed.data;
}

export async function readJson<T>(request: Request, schema: z.ZodType<T>): Promise<T> {
  return parseJsonText(await request.text(), schema);
}

export function normalizeOptionalName(value: string | undefined | null): string | null {
  const trimmed = (value ?? '').trim();
  return trimmed === '' ? null : trimmed;
}
