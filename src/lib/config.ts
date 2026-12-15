export const MAX_CONCURRENT = 5;
export const RESERVE_MINUTES = 3;
export const MAX_ATTEMPTS = 3;
export const BACKOFF_MINUTES = [5, 15] as const;
export const CALL_TIMEOUT_MINUTES = 10;
export const MAX_UPLOAD_ROWS = 10000;
export const IDEMPOTENCY_TTL_HOURS = 24;
export const DEFAULT_COUNTRY_CODE = '+91';
export const DIALLER_SEED = 42;

export const CALLING_WINDOW = {
  timezone: 'Asia/Kolkata',
  startHour: 9,
  endHour: 21,
} as const;
