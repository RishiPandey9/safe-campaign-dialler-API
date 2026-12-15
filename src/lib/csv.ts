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

interface CsvRecord {
  fields: string[];
  line: number;
}

function parseRecords(text: string): CsvRecord[] {
  const records: CsvRecord[] = [];
  let fields: string[] = [];
  let field = '';
  let inQuotes = false;
  let line = 1;
  let recordLine = 1;

  const finishField = () => {
    fields.push(field);
    field = '';
  };
  const finishRecord = () => {
    finishField();
    if (fields.some((value) => value.trim() !== '')) {
      records.push({ fields, line: recordLine });
    }
    fields = [];
    recordLine = line + 1;
  };

  for (let index = 0; index < text.length; index += 1) {
    const character = text[index]!;
    if (inQuotes) {
      if (character === '"' && text[index + 1] === '"') {
        field += '"';
        index += 1;
      } else if (character === '"') {
        inQuotes = false;
      } else {
        field += character;
        if (character === '\n') line += 1;
        else if (character === '\r' && text[index + 1] !== '\n') line += 1;
      }
      continue;
    }

    if (character === '"' && field === '') {
      inQuotes = true;
    } else if (character === ',') {
      finishField();
    } else if (character === '\n' || character === '\r') {
      finishRecord();
      if (character === '\r' && text[index + 1] === '\n') index += 1;
      line += 1;
      recordLine = line;
    } else {
      field += character;
    }
  }

  if (inQuotes) {
    throw new ApiError('invalid_csv', 400, 'The CSV contains an unterminated quoted field');
  }
  if (field !== '' || fields.length > 0) {
    finishRecord();
  }
  return records;
}

export function parseCsv(text: string): ParsedCsv {
  const withoutBom = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  if (withoutBom.trim() === '') {
    throw new ApiError('empty_file', 400, 'The CSV file is empty');
  }
  const records = parseRecords(withoutBom);
  const headerRecord = records[0];
  const header = (headerRecord?.fields ?? []).map((value) => value.trim().toLowerCase());
  const phoneIndex = header.indexOf('phone');
  if (phoneIndex === -1) {
    throw new ApiError('missing_column', 400, 'The CSV must have a "phone" column');
  }
  const nameIndex = header.indexOf('name');
  const dataRecords = records.slice(1);
  if (dataRecords.length > MAX_UPLOAD_ROWS) {
    throw new ApiError('too_many_rows', 413, `The CSV has more than ${MAX_UPLOAD_ROWS} rows`);
  }
  const rows: CsvLeadRow[] = [];
  dataRecords.forEach((record) => {
    const phone = (record.fields[phoneIndex] ?? '').trim();
    const name = nameIndex >= 0 ? (record.fields[nameIndex] ?? '').trim() : '';
    rows.push({ line: record.line, phone, name });
  });
  return { rows };
}
