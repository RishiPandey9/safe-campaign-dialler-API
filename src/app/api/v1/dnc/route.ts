import { NextResponse } from 'next/server';
import { z } from 'zod';
import { authenticate } from '@/lib/auth';
import { addDncNumbers, listDncNumbers } from '@/lib/dnc';
import { toErrorResponse } from '@/lib/errors';
import { parseJsonText } from '@/lib/http';
import { withOptionalIdempotency } from '@/lib/idempotency';

const schema = z
  .object({
    phone: z.string().optional(),
    phones: z.array(z.string()).optional(),
  })
  .refine((v) => (v.phone !== undefined) !== (v.phones !== undefined), {
    message: 'Send either "phone" or "phones"',
  });

export async function GET(request: Request): Promise<NextResponse> {
  try {
    const workspace = await authenticate(request);
    const phones = await listDncNumbers(workspace.id);
    return NextResponse.json({ phones }, { status: 200 });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function POST(request: Request): Promise<NextResponse> {
  try {
    const workspace = await authenticate(request);
    const rawBody = await request.text();
    return await withOptionalIdempotency(workspace.id, request, rawBody, async () => {
      const body = parseJsonText(rawBody, schema);
      const phones = body.phones ?? (body.phone !== undefined ? [body.phone] : []);
      const result = await addDncNumbers(workspace.id, phones);
      return { status: 200, body: result };
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}
