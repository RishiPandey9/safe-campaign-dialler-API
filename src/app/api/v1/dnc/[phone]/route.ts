import { NextResponse } from 'next/server';
import { authenticate } from '@/lib/auth';
import { removeDncNumber } from '@/lib/dnc';
import { toErrorResponse } from '@/lib/errors';
import { withOptionalIdempotency } from '@/lib/idempotency';

export async function DELETE(
  request: Request,
  ctx: { params: Promise<{ phone: string }> },
): Promise<NextResponse> {
  try {
    const workspace = await authenticate(request);
    const { phone } = await ctx.params;
    const rawBody = await request.text();
    return await withOptionalIdempotency(workspace.id, request, rawBody, async () => {
      const removed = await removeDncNumber(workspace.id, decodeURIComponent(phone));
      return { status: 200, body: { removed } };
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}
