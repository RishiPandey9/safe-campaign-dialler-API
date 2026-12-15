import { NextResponse } from 'next/server';
import { authenticate } from '@/lib/auth';
import { getCampaign } from '@/lib/campaigns';
import { toErrorResponse } from '@/lib/errors';

export async function GET(
  request: Request,
  ctx: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  try {
    const workspace = await authenticate(request);
    const { id } = await ctx.params;
    const campaign = await getCampaign(workspace.id, id);
    return NextResponse.json(campaign, { status: 200 });
  } catch (err) {
    return toErrorResponse(err);
  }
}
