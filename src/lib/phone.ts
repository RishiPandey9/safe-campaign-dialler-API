import { parsePhoneNumberFromString } from 'libphonenumber-js';

export type PhoneResult =
  | { ok: true; e164: string; isForeign: boolean }
  | { ok: false; reason: 'missing_phone' | 'invalid_number' };

const INDIA_MOBILE = /^[6-9]\d{9}$/;

export function normalizePhone(raw: string | null | undefined): PhoneResult {
  if (raw === null || raw === undefined) {
    return { ok: false, reason: 'missing_phone' };
  }
  const trimmed = raw.trim();
  if (trimmed === '') {
    return { ok: false, reason: 'missing_phone' };
  }
  // Letters are never valid in a phone number.
  if (/[a-z]/i.test(trimmed)) {
    return { ok: false, reason: 'invalid_number' };
  }
  const cleaned = trimmed.replace(/[\s\-().]/g, '');
  if (!/^\+?\d+$/.test(cleaned)) {
    return { ok: false, reason: 'invalid_number' };
  }
  if (!cleaned.startsWith('+') && cleaned.length === 10 && /^[1-5]/.test(cleaned)) {
    return { ok: false, reason: 'invalid_number' };
  }

  let candidate: string | null = null;
  if (cleaned.startsWith('+')) {
    candidate = cleaned;
  } else if (INDIA_MOBILE.test(cleaned)) {
    candidate = `+91${cleaned}`;
  } else if (cleaned.length === 11 && cleaned.startsWith('0') && INDIA_MOBILE.test(cleaned.slice(1))) {
    candidate = `+91${cleaned.slice(1)}`;
  } else if (cleaned.length === 12 && cleaned.startsWith('91') && INDIA_MOBILE.test(cleaned.slice(2))) {
    candidate = `+${cleaned}`;
  } else {
    candidate = `+${cleaned}`;
  }

  const parsed = parsePhoneNumberFromString(candidate);
  if (!parsed || !parsed.isValid()) {
    return { ok: false, reason: 'invalid_number' };
  }
  const e164 = parsed.number;
  const isForeign = parsed.country !== 'IN' && !e164.startsWith('+91');
  return { ok: true, e164, isForeign };
}
