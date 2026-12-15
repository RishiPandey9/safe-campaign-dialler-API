import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireDiallerSecret } from '@/lib/auth';
import { handleDiallerCallback } from '@/lib/callbacks';
import { toErrorResponse } from '@/lib/errors';
import { readJson } from '@/lib/http';

const schema = z.object({
  callId: z.string().uuid(),
  outcome: z.enum(['answered', 'busy', 'no_answer', 'failed', 'invalid_number', 'dnc']),
  seconds: z.number().int().min(0).max(86400).default(0),
});

export async function POST(request: Request): Promise<NextResponse> {
  try {
    requireDiallerSecret(request);
    const body = await readJson(request, schema);
    const result = await handleDiallerCallback(
      { callId: body.callId, outcome: body.outcome, seconds: body.seconds ?? 0 },
      new Date(),
    );
    return NextResponse.json(result, { status: 200 });
  } catch (err) {
    return toErrorResponse(err);
  }
}
