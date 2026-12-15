import { NextResponse } from 'next/server';
import { authenticate } from '@/lib/auth';
import { pauseCampaign } from '@/lib/campaigns';
import { toErrorResponse } from '@/lib/errors';
import { withOptionalIdempotency } from '@/lib/idempotency';

export async function POST(
  request: Request,
  ctx: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  try {
    const workspace = await authenticate(request);
    const { id } = await ctx.params;
    const rawBody = await request.text();
    return await withOptionalIdempotency(workspace.id, request, rawBody, async () => {
      const campaign = await pauseCampaign(workspace.id, id);
      return { status: 200, body: campaign };
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}
