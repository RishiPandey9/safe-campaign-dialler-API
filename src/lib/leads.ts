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
  alreadyInCampaign: number;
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
  if (campaign.status === 'completed') {
    throw new ApiError('campaign_completed', 409, 'Cannot upload leads to a completed campaign');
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
      alreadyInCampaign: 0,
      dncBlocked: 0,
      foreignNumbers: 0,
      rejected,
    };
  }

  const existingRes = await query<{ phone_e164: string }>(
    'select phone_e164 from leads where campaign_id = $1 and phone_e164 = any($2::text[])',
    [campaignId, unique.map((u) => u.e164)],
  );
  const existingSet = new Set(existingRes.rows.map((row) => row.phone_e164));
  const notAlreadyInCampaign = unique.filter((lead) => !existingSet.has(lead.e164));
  let alreadyInCampaign = existingSet.size;
  const phones = notAlreadyInCampaign.map((u) => u.e164);
  const dncRes = await query<{ phone_e164: string }>(
    'select phone_e164 from dnc_numbers where workspace_id = $1 and phone_e164 = any($2::text[])',
    [workspaceId, phones],
  );
  const dncSet = new Set(dncRes.rows.map((r) => r.phone_e164));

  const dialable = notAlreadyInCampaign.filter((u) => !dncSet.has(u.e164));
  const blocked = notAlreadyInCampaign.filter((u) => dncSet.has(u.e164));

  const inserted = await withTransaction(async (client) => {
    const insertedPhones: string[] = [];
    const insertedBlockedPhones: string[] = [];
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
      const res = await client.query<{ phone_e164: string }>(
        `insert into leads (campaign_id, workspace_id, phone_e164, name, is_foreign, status)
         values ${values}
         on conflict (campaign_id, phone_e164) do nothing
         returning phone_e164`,
        params,
      );
      for (const row of res.rows) insertedBlockedPhones.push(row.phone_e164);
    }
    return { insertedPhones, insertedBlockedPhones };
  });

  alreadyInCampaign += dialable.length - inserted.insertedPhones.length;
  alreadyInCampaign += blocked.length - inserted.insertedBlockedPhones.length;
  const foreignSet = new Set(dialable.filter((u) => u.isForeign).map((u) => u.e164));
  const foreignNumbers = inserted.insertedPhones.filter((p) => foreignSet.has(p)).length;

  return {
    campaignId,
    accepted: inserted.insertedPhones.length,
    duplicatesRemoved,
    alreadyInCampaign,
    dncBlocked: inserted.insertedBlockedPhones.length,
    foreignNumbers,
    rejected,
  };
}
