import { NextResponse } from 'next/server';
import { z } from 'zod';
import { authenticate } from '@/lib/auth';
import { toErrorResponse } from '@/lib/errors';
import { parseJsonText } from '@/lib/http';
import { withIdempotency } from '@/lib/idempotency';
import { uploadLeads } from '@/lib/leads';
import { ApiError } from '@/lib/errors';

const jsonSchema = z.union([
  z.object({ csv: z.string() }),
  z.object({ leads: z.string() }),
]);

async function readCsv(request: Request, rawBody: string): Promise<string> {
  const contentType = (request.headers.get('content-type') ?? '').toLowerCase();
  if (contentType.includes('application/json')) {
    const body = parseJsonText(rawBody, jsonSchema);
    return 'csv' in body ? body.csv : body.leads;
  }
  if (contentType.includes('multipart/form-data')) {
    const formData = await request.formData();
    const file = formData.get('file');
    if (!file || typeof file === 'string' || typeof file.text !== 'function') {
      throw new ApiError('missing_file', 400, 'Multipart upload requires a file field');
    }
    return file.text();
  }
  return rawBody;
}

export async function POST(
  request: Request,
  ctx: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  try {
    const workspace = await authenticate(request);
    const { id } = await ctx.params;
    const rawBody = await request.clone().text();
    return await withIdempotency(workspace.id, request, rawBody, async () => {
      const csvText = await readCsv(request, rawBody);
      const summary = await uploadLeads(workspace.id, id, csvText);
      return { status: 200, body: summary };
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}
