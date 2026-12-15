import { query } from './db';
import { ApiError } from './errors';

export interface CampaignRow {
  id: string;
  workspace_id: string;
  name: string;
  status: string;
  pause_reason: string | null;
  created_at: Date;
  updated_at: Date;
  started_at: Date | null;
  completed_at: Date | null;
}

export interface CampaignView {
  id: string;
  name: string;
  status: string;
  pauseReason: string | null;
  createdAt: Date;
  startedAt: Date | null;
  completedAt: Date | null;
  leads?: Record<string, number>;
  totalLeads?: number;
  activeCalls?: number;
  balanceMinutes?: number;
}

export function toCampaignView(row: CampaignRow): CampaignView {
  return {
    id: row.id,
    name: row.name,
    status: row.status,
    pauseReason: row.pause_reason,
    createdAt: row.created_at,
    startedAt: row.started_at,
    completedAt: row.completed_at,
  };
}

export async function createCampaign(workspaceId: string, name: string): Promise<CampaignView> {
  const { rows } = await query<CampaignRow>(
    'insert into campaigns (workspace_id, name) values ($1, $2) returning *',
    [workspaceId, name],
  );
  const row = rows[0];
  if (!row) throw new ApiError('internal_error', 500, 'Could not create campaign');
  return toCampaignView(row);
}

export async function getCampaign(workspaceId: string, campaignId: string): Promise<CampaignView> {
  const { rows } = await query<CampaignRow & { active_calls: number; balance_minutes: number }>(
    `select c.*, w.active_calls, w.balance_minutes
       from campaigns c
       join workspaces w on w.id = c.workspace_id
      where c.id = $1 and c.workspace_id = $2`,
    [campaignId, workspaceId],
  );
  const row = rows[0];
  if (!row) {
    throw new ApiError('not_found', 404, 'Campaign not found');
  }
  const counts = await query<{ status: string; count: number }>(
    'select status, count(*)::int as count from leads where campaign_id = $1 group by status',
    [campaignId],
  );
  const leads: Record<string, number> = {
    queued: 0,
    dialling: 0,
    retry_scheduled: 0,
    answered: 0,
    failed: 0,
    invalid_number: 0,
    dnc_blocked: 0,
  };
  let totalLeads = 0;
  for (const r of counts.rows) {
    leads[r.status] = r.count;
    totalLeads += r.count;
  }
  return {
    ...toCampaignView(row),
    leads,
    totalLeads,
    activeCalls: row.active_calls,
    balanceMinutes: row.balance_minutes,
  };
}

export async function startCampaign(workspaceId: string, campaignId: string): Promise<CampaignView> {
  const { rows } = await query<CampaignRow>(
    'select * from campaigns where id = $1 and workspace_id = $2',
    [campaignId, workspaceId],
  );
  const campaign = rows[0];
  if (!campaign) {
    throw new ApiError('not_found', 404, 'Campaign not found');
  }
  // LIFE-01: start on a running campaign is a no-op.
  if (campaign.status === 'running') {
    return toCampaignView(campaign);
  }
  if (campaign.status === 'completed') {
    throw new ApiError('campaign_completed', 409, 'Campaign is already completed');
  }
  const countRes = await query<{ total: number }>(
    'select count(*)::int as total from leads where campaign_id = $1',
    [campaignId],
  );
  const total = countRes.rows[0]?.total ?? 0;
  if (total === 0) {
    // LIFE-03: no leads, complete immediately.
    const updated = await query<CampaignRow>(
      `update campaigns
          set status = 'completed', pause_reason = null,
              started_at = coalesce(started_at, now()), completed_at = now(), updated_at = now()
        where id = $1
        returning *`,
      [campaignId],
    );
    const row = updated.rows[0];
    if (!row) throw new ApiError('internal_error', 500, 'Could not start campaign');
    return toCampaignView(row);
  }
  const updated = await query<CampaignRow>(
    `update campaigns
        set status = 'running', pause_reason = null,
            started_at = coalesce(started_at, now()), updated_at = now()
      where id = $1
      returning *`,
    [campaignId],
  );
  const row = updated.rows[0];
  if (!row) throw new ApiError('internal_error', 500, 'Could not start campaign');
  return toCampaignView(row);
}

export async function pauseCampaign(workspaceId: string, campaignId: string): Promise<CampaignView> {
  const { rows } = await query<CampaignRow>(
    'select * from campaigns where id = $1 and workspace_id = $2',
    [campaignId, workspaceId],
  );
  const campaign = rows[0];
  if (!campaign) {
    throw new ApiError('not_found', 404, 'Campaign not found');
  }
  if (campaign.status === 'paused' || campaign.status === 'draft' || campaign.status === 'completed') {
    return toCampaignView(campaign);
  }
  const updated = await query<CampaignRow>(
    `update campaigns
        set status = 'paused', pause_reason = 'manual', updated_at = now()
      where id = $1
      returning *`,
    [campaignId],
  );
  const row = updated.rows[0];
  if (!row) throw new ApiError('internal_error', 500, 'Could not pause campaign');
  return toCampaignView(row);
}

export async function listRunningCampaigns(
  workspaceId?: string,
): Promise<{ id: string; workspace_id: string }[]> {
  const { rows } = await query<{ id: string; workspace_id: string }>(
    `select id, workspace_id from campaigns
      where status = 'running' and ($1::uuid is null or workspace_id = $1)
      order by created_at`,
    [workspaceId ?? null],
  );
  return rows;
}
