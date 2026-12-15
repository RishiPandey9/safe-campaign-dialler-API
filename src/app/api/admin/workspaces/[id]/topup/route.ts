import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireAdmin } from '@/lib/auth';
import { getAppSettings } from '@/lib/config';
import { query } from '@/lib/db';
import { ApiError, toErrorResponse } from '@/lib/errors';
import { parseJsonText } from '@/lib/http';
import { withOptionalIdempotency } from '@/lib/idempotency';

const schema = z.object({
  minutes: z.number().int().positive().max(1000000),
});

export async function POST(
  request: Request,
  ctx: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  try {
    requireAdmin(request);
    const { id } = await ctx.params;
    const exists = await query<{ id: string }>('select id from workspaces where id = $1', [id]);
    if (!exists.rows[0]) {
      throw new ApiError('not_found', 404, 'Workspace not found');
    }
    const { reserveMinutes } = await getAppSettings();
    const rawBody = await request.text();
    return await withOptionalIdempotency(id, request, rawBody, async () => {
      const body = parseJsonText(rawBody, schema);
      const updated = await query<{ id: string; balance_minutes: number }>(
        'update workspaces set balance_minutes = balance_minutes + $2 where id = $1 returning id, balance_minutes',
        [id, body.minutes],
      );
      const workspace = updated.rows[0];
      if (!workspace) {
        throw new ApiError('not_found', 404, 'Workspace not found');
      }
      // BAL-05: top-up resumes campaigns paused for insufficient balance.
      let resumed = 0;
      if (workspace.balance_minutes >= reserveMinutes) {
        const res = await query(
          `update campaigns
              set status = 'running', pause_reason = null, updated_at = now()
            where workspace_id = $1
              and status = 'paused'
              and pause_reason = 'insufficient_balance'`,
          [id],
        );
        resumed = res.rowCount;
      }
      return {
        status: 200,
        body: { workspaceId: workspace.id, balanceMinutes: workspace.balance_minutes, resumedCampaigns: resumed },
      };
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}
