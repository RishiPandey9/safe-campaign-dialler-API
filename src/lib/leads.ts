import { parseCsv } from './csv';
import { query, withTransaction } from './db';
import { ApiError } from './errors';
import { normalizePhone } from './phone';

export interface RejectedRow {
  line: number;
  phone: string;
  reason: 'missing_phone' | 'invalid_number';
}

export interface UploadSummary {
  campaignId: string;
  accepted: number;
  duplicatesRemoved: number;
  dncBlocked: number;
  foreignNumbers: number;
  rejected: RejectedRow[];
}

interface ValidLead {
  e164: string;
  name: string | null;
  isForeign: boolean;
}

interface CampaignRow {
  id: string;
  status: string;
}

export async function uploadLeads(
  workspaceId: string,
  campaignId: string,
  csvText: string,
): Promise<UploadSummary> {
  const campaignRes = await query<CampaignRow>(
    'select id, status from campaigns where id = $1 and workspace_id = $2',
    [campaignId, workspaceId],
  );
  const campaign = campaignRes.rows[0];
  if (!campaign) {
    throw new ApiError('not_found', 404, 'Campaign not found');
  }
  if (campaign.status === 'running') {
    throw new ApiError('campaign_running', 409, 'Cannot upload leads to a running campaign');
  }

  const { rows } = parseCsv(csvText);
  const rejected: RejectedRow[] = [];
  const seen = new Set<string>();
  const unique: ValidLead[] = [];
  let duplicatesRemoved = 0;

  for (const row of rows) {
    const result = normalizePhone(row.phone || undefined);
    if (!result.ok) {
      if (row.phone.trim() === '') {
        rejected.push({ line: row.line, phone: '', reason: 'missing_phone' });
      } else {
        rejected.push({ line: row.line, phone: row.phone, reason: result.reason });
      }
      continue;
    }
    if (seen.has(result.e164)) {
      duplicatesRemoved += 1;
      continue;
    }
    seen.add(result.e164);
    unique.push({
      e164: result.e164,
      name: row.name === '' ? null : row.name,
      isForeign: result.isForeign,
    });
  }

  if (unique.length === 0) {
    return {
      campaignId,
      accepted: 0,
      duplicatesRemoved,
      dncBlocked: 0,
      foreignNumbers: 0,
      rejected,
    };
  }

  const phones = unique.map((u) => u.e164);
  const dncRes = await query<{ phone_e164: string }>(
    'select phone_e164 from dnc_numbers where workspace_id = $1 and phone_e164 = any($2::text[])',
    [workspaceId, phones],
  );
  const dncSet = new Set(dncRes.rows.map((r) => r.phone_e164));

  const dialable = unique.filter((u) => !dncSet.has(u.e164));
  const blocked = unique.filter((u) => dncSet.has(u.e164));

  const inserted = await withTransaction(async (client) => {
    const insertedPhones: string[] = [];
    const batchSize = 500;
    for (let i = 0; i < dialable.length; i += batchSize) {
      const batch = dialable.slice(i, i + batchSize);
      const params: unknown[] = [campaignId, workspaceId];
      const values = batch
        .map((lead, idx) => {
          const base = params.length;
          params.push(lead.e164, lead.name, lead.isForeign);
          return `($1, $2, $${base + 1}, $${base + 2}, $${base + 3}, 'queued')`;
        })
        .join(', ');
      const res = await client.query<{ phone_e164: string }>(
        `insert into leads (campaign_id, workspace_id, phone_e164, name, is_foreign, status)
         values ${values}
         on conflict (campaign_id, phone_e164) do nothing
         returning phone_e164`,
        params,
      );
      for (const row of res.rows) insertedPhones.push(row.phone_e164);
    }
    for (let i = 0; i < blocked.length; i += batchSize) {
      const batch = blocked.slice(i, i + batchSize);
      const params: unknown[] = [campaignId, workspaceId];
      const values = batch
        .map((lead) => {
          const base = params.length;
          params.push(lead.e164, lead.name, lead.isForeign);
          return `($1, $2, $${base + 1}, $${base + 2}, $${base + 3}, 'dnc_blocked')`;
        })
        .join(', ');
      await client.query(
        `insert into leads (campaign_id, workspace_id, phone_e164, name, is_foreign, status)
         values ${values}
         on conflict (campaign_id, phone_e164) do nothing`,
        params,
      );
    }
    return insertedPhones;
  });

  const foreignSet = new Set(dialable.filter((u) => u.isForeign).map((u) => u.e164));
  const foreignNumbers = inserted.filter((p) => foreignSet.has(p)).length;

  return {
    campaignId,
    accepted: inserted.length,
    duplicatesRemoved,
    dncBlocked: blocked.length,
    foreignNumbers,
    rejected,
  };
}
