import crypto from 'node:crypto';
import { query } from './db';
import { ApiError } from './errors';

export interface Workspace {
  id: string;
  name: string;
  balance_minutes: number;
  max_concurrent: number;
  active_calls: number;
}

export function generateApiKey(): string {
  return crypto.randomBytes(32).toString('base64url');
}

export function hashApiKey(apiKey: string): string {
  return crypto.createHash('sha256').update(apiKey).digest('hex');
}

function secretsMatch(candidate: string, expected: string): boolean {
  const candidateBytes = Buffer.from(candidate);
  const expectedBytes = Buffer.from(expected);
  return (
    expectedBytes.length > 0 &&
    candidateBytes.length === expectedBytes.length &&
    crypto.timingSafeEqual(candidateBytes, expectedBytes)
  );
}

export async function authenticate(request: Request): Promise<Workspace> {
  const header = request.headers.get('authorization') ?? '';
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  if (!match || !match[1]) {
    throw new ApiError('unauthorized', 401, 'Missing or invalid Authorization header');
  }
  const keyHash = hashApiKey(match[1].trim());
  const { rows } = await query<Workspace>(
    'select id, name, balance_minutes, max_concurrent, active_calls from workspaces where api_key_hash = $1',
    [keyHash],
  );
  const workspace = rows[0];
  if (!workspace) {
    throw new ApiError('unauthorized', 401, 'Invalid API key');
  }
  return workspace;
}

export function requireAdmin(request: Request): void {
  const token = request.headers.get('x-admin-token') ?? '';
  const expected = process.env.ADMIN_TOKEN ?? '';
  if (!secretsMatch(token, expected)) {
    throw new ApiError('unauthorized', 401, 'Invalid admin token');
  }
}

export function requireDiallerSecret(request: Request): void {
  const secret = request.headers.get('x-dialler-secret') ?? '';
  const expected = process.env.DIALLER_CALLBACK_SECRET ?? '';
  if (!secretsMatch(secret, expected)) {
    throw new ApiError('unauthorized', 401, 'Invalid dialler callback secret');
  }
}
