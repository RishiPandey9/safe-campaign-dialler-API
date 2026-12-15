import { describe, expect, it } from 'vitest';
import { ApiError } from '@/lib/errors';
import { parseCsv } from '@/lib/csv';

describe('CSV parsing', () => {
  it('upload-01 rejects an empty file', () => {
    expect(() => parseCsv(' \r\n')).toThrowError(expect.objectContaining({ code: 'empty_file' }));
  });

  it('upload-02 accepts a header-only file with no rows', () => {
    expect(parseCsv('phone,name')).toEqual({ rows: [] });
  });

  it('upload-03 rejects a missing phone column', () => {
    try {
      parseCsv('name\nRishi');
      throw new Error('Expected parseCsv to reject the header');
    } catch (error) {
      expect(error).toBeInstanceOf(ApiError);
      expect((error as ApiError).code).toBe('missing_column');
    }
  });

  it('upload-04 ignores extra columns', () => {
    expect(parseCsv('phone,name,extra\n9876543210,Ada,ignored').rows).toEqual([
      { line: 2, phone: '9876543210', name: 'Ada' },
    ]);
  });

  it('upload-05 recognizes a UTF-8 BOM before the header', () => {
    expect(parseCsv('\uFEFFphone,name\n9876543210,Ada').rows).toEqual([
      { line: 2, phone: '9876543210', name: 'Ada' },
    ]);
  });

  it('upload-08 rejects more than 10,000 rows', () => {
    const rows = Array.from({ length: 10001 }, () => '9876543210').join('\n');
    expect(() => parseCsv(`phone\n${rows}`)).toThrowError(
      expect.objectContaining({ code: 'too_many_rows' }),
    );
  });

  it('upload-14 keeps newlines inside quoted fields as part of one CSV row', () => {
    expect(parseCsv('phone,name\n9876543210,"Ada\nLovelace"').rows).toEqual([
      { line: 2, phone: '9876543210', name: 'Ada\nLovelace' },
    ]);
  });
});
