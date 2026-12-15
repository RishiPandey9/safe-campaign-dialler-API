import { NextResponse } from 'next/server';

export class ApiError extends Error {
  readonly code: string;
  readonly status: number;
  readonly details?: unknown;

  constructor(code: string, status: number, message: string, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export function errorBody(code: string, message: string, details?: unknown) {
  return { error: details === undefined ? { code, message } : { code, message, details } };
}

function isDatabaseUnavailable(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { code?: string; message?: string };
  if (typeof e.message === 'string' && /ECONNREFUSED|ETIMEDOUT|ENOTFOUND|Connection terminated/i.test(e.message)) {
    return true;
  }
  // Class 08 = connection exception
  return typeof e.code === 'string' && e.code.startsWith('08');
}

export function toErrorResponse(err: unknown): NextResponse {
  if (err instanceof ApiError) {
    return NextResponse.json(errorBody(err.code, err.message, err.details), { status: err.status });
  }
  if (isDatabaseUnavailable(err)) {
    return NextResponse.json(errorBody('database_unavailable', 'Database is unavailable'), { status: 503 });
  }
  console.error('Unhandled error:', err);
  return NextResponse.json(errorBody('internal_error', 'Something went wrong'), { status: 500 });
}
