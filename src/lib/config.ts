import { query } from './db';

export const MAX_CONCURRENT = 5;
export const MAX_ATTEMPTS = 3;
export const BACKOFF_MINUTES = [5, 15] as const;
export const MAX_UPLOAD_ROWS = 10000;
export const DEFAULT_COUNTRY_CODE = '+91';
export const DIALLER_SEED = 42;

function readNumberSetting(name: string, defaultValue: number, nonNegative = false): number {
  const value = Number(process.env[name] ?? defaultValue);
  if (!Number.isFinite(value) || (nonNegative && value < 0)) {
    throw new Error(`${name} must be a finite${nonNegative ? ' non-negative' : ''} number`);
  }
  return value;
}

export function getBackoffScale(): number {
  return readNumberSetting('BACKOFF_SCALE', 1, true);
}

export function applyClockOffset(now = new Date()): Date {
  const offsetMinutes = readNumberSetting('CLOCK_OFFSET_MINUTES', 0);
  return new Date(now.getTime() + offsetMinutes * 60_000);
}

export interface AppSettings {
  reserveMinutes: number;
  callTimeoutMinutes: number;
  idempotencyTtlHours: number;
}

export async function getAppSettings(): Promise<AppSettings> {
  const { rows } = await query<{
    reserve_minutes: number;
    call_timeout_minutes: number;
    idempotency_ttl_hours: number;
  }>(
    'select reserve_minutes, call_timeout_minutes, idempotency_ttl_hours from app_settings where id = true',
  );
  const row = rows[0];
  if (!row) {
    throw new Error('Application settings are missing; run pnpm db:migrate.');
  }
  return {
    reserveMinutes: row.reserve_minutes,
    callTimeoutMinutes: row.call_timeout_minutes,
    idempotencyTtlHours: row.idempotency_ttl_hours,
  };
}

export const CALLING_WINDOW = {
  timezone: 'Asia/Kolkata',
  startHour: 9,
  endHour: 21,
} as const;
