import { NextResponse } from 'next/server';
import { z } from 'zod';
import { authenticate } from '@/lib/auth';
import { createCampaign } from '@/lib/campaigns';
import { toErrorResponse } from '@/lib/errors';
import { parseJsonText } from '@/lib/http';
import { withIdempotency } from '@/lib/idempotency';

const schema = z.object({
  name: z.string().trim().min(1).max(200),
});

export async function POST(request: Request): Promise<NextResponse> {
  try {
    const workspace = await authenticate(request);
    const rawBody = await request.text();
    return await withIdempotency(workspace.id, request, rawBody, async () => {
      const body = parseJsonText(rawBody, schema);
      const campaign = await createCampaign(workspace.id, body.name);
      return { status: 201, body: campaign };
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}
