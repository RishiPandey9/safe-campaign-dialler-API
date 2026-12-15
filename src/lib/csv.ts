import { MAX_UPLOAD_ROWS } from './config';
import { ApiError } from './errors';

export interface CsvLeadRow {
  line: number;
  phone: string;
  name: string;
}

export interface ParsedCsv {
  rows: CsvLeadRow[];
}

/** Splits one CSV line into fields, supporting quoted values and escaped quotes. */
export function splitCsvLine(line: string): string[] {
  const fields: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          current += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      fields.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  fields.push(current);
  return fields;
}

export function parseCsv(text: string): ParsedCsv {
  const withoutBom = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  if (withoutBom.trim() === '') {
    throw new ApiError('empty_file', 400, 'The CSV file is empty');
  }
  const rawLines = withoutBom.split(/\r\n|\n|\r/);
  // Drop trailing empty lines.
  while (rawLines.length > 0 && rawLines[rawLines.length - 1]!.trim() === '') {
    rawLines.pop();
  }
  const headerLine = rawLines[0] ?? '';
  const header = splitCsvLine(headerLine).map((h) => h.trim().toLowerCase());
  const phoneIndex = header.indexOf('phone');
  if (phoneIndex === -1) {
    throw new ApiError('missing_column', 400, 'The CSV must have a "phone" column');
  }
  const nameIndex = header.indexOf('name');
  const dataLines = rawLines.slice(1);
  if (dataLines.length > MAX_UPLOAD_ROWS) {
    throw new ApiError('too_many_rows', 413, `The CSV has more than ${MAX_UPLOAD_ROWS} rows`);
  }
  const rows: CsvLeadRow[] = [];
  dataLines.forEach((raw, index) => {
    if (raw.trim() === '') return;
    const fields = splitCsvLine(raw);
    const phone = (fields[phoneIndex] ?? '').trim();
    const name = nameIndex >= 0 ? (fields[nameIndex] ?? '').trim() : '';
    rows.push({ line: index + 2, phone, name });
  });
  return { rows };
}
