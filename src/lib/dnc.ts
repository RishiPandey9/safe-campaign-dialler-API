import { query } from './db';
import { ApiError } from './errors';
import { normalizePhone } from './phone';

export interface DncAddResult {
  added: string[];
  rejected: { phone: string; reason: string }[];
}

export async function addDncNumbers(workspaceId: string, phones: string[]): Promise<DncAddResult> {
  const added: string[] = [];
  const rejected: { phone: string; reason: string }[] = [];
  const normalized: string[] = [];
  for (const raw of phones) {
    const res = normalizePhone(raw);
    if (!res.ok) {
      rejected.push({ phone: raw, reason: res.reason });
      continue;
    }
    normalized.push(res.e164);
  }
  for (const phone of normalized) {
    const res = await query(
      'insert into dnc_numbers (workspace_id, phone_e164) values ($1, $2) on conflict do nothing returning phone_e164',
      [workspaceId, phone],
    );
    if (res.rowCount === 1) added.push(phone);
  }
  return { added, rejected };
}

export async function removeDncNumber(workspaceId: string, rawPhone: string): Promise<string> {
  const res = normalizePhone(rawPhone);
  if (!res.ok) {
    throw new ApiError('not_found', 404, 'Number is not on the DNC list');
  }
  const deleted = await query<{ phone_e164: string }>(
    'delete from dnc_numbers where workspace_id = $1 and phone_e164 = $2 returning phone_e164',
    [workspaceId, res.e164],
  );
  const row = deleted.rows[0];
  if (!row) {
    throw new ApiError('not_found', 404, 'Number is not on the DNC list');
  }
  return row.phone_e164;
}

export async function listDncNumbers(workspaceId: string): Promise<string[]> {
  const res = await query<{ phone_e164: string }>(
    'select phone_e164 from dnc_numbers where workspace_id = $1 order by phone_e164',
    [workspaceId],
  );
  return res.rows.map((r) => r.phone_e164);
}
