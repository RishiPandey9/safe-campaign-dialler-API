import { describe, expect, it } from 'vitest';
import { normalizePhone } from '@/lib/phone';

describe('phone normalization', () => {
  it('phone-01 normalizes a 10-digit Indian mobile number', () => {
    expect(normalizePhone('9876543210')).toEqual({
      ok: true,
      e164: '+919876543210',
      isForeign: false,
    });
  });

  it('phone-02 accepts an E.164 Indian number unchanged', () => {
    expect(normalizePhone('+919876543210')).toEqual({
      ok: true,
      e164: '+919876543210',
      isForeign: false,
    });
  });

  it('phone-03 normalizes supported Indian formatting', () => {
    expect(normalizePhone('098765 43210')).toMatchObject({ ok: true, e164: '+919876543210' });
    expect(normalizePhone('+91-98765-43210')).toMatchObject({ ok: true, e164: '+919876543210' });
  });

  it('phone-04 rejects a number that is too short', () => {
    expect(normalizePhone('12345')).toEqual({ ok: false, reason: 'invalid_number' });
  });

  it('phone-05 rejects letters in a phone number', () => {
    expect(normalizePhone('98765abc10')).toEqual({ ok: false, reason: 'invalid_number' });
  });

  it('phone-06 rejects an empty phone cell as missing', () => {
    expect(normalizePhone('')).toEqual({ ok: false, reason: 'missing_phone' });
  });

  it('phone-07 accepts a valid foreign E.164 number and flags it', () => {
    expect(normalizePhone('+14155550100')).toEqual({
      ok: true,
      e164: '+14155550100',
      isForeign: true,
    });
  });

  it('phone-09 rejects a bare 10-digit number beginning with 1 through 5', () => {
    expect(normalizePhone('4155550100')).toEqual({ ok: false, reason: 'invalid_number' });
    expect(normalizePhone('+14155550100')).toMatchObject({ ok: true, isForeign: true });
  });
});
