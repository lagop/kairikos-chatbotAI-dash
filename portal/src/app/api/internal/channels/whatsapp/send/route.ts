import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { prisma, isDatabaseConfigured } from '@/lib/prisma';
import { authenticateInternalRequest, internalAuthFailureResponse } from '@/lib/internal-auth';
import { sendOnMetaChannel } from '@/lib/meta-channel-inbound';
import { sendResultToResponse } from '@/lib/meta-channel-responses';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

// =============================================================================
// Canales — POST /api/internal/channels/whatsapp/send
//
// Mirror of .../telegram/send — the only place the Meta access token is
// decrypted after connect time, and it never leaves this server. n8n
// asks the portal to send the reply on its behalf.
// =============================================================================

const BodySchema = z.object({
  phoneNumberId: z.string().trim().min(1),
  to: z.string().trim().min(1),
  text: z.string().trim().min(1).max(4000),
});

export async function POST(req: NextRequest) {
  const auth = authenticateInternalRequest(req);
  const authError = internalAuthFailureResponse(auth);
  if (authError) return authError;

  if (!isDatabaseConfigured) {
    return NextResponse.json({ error: 'service_unavailable' }, { status: 503 });
  }

  const body = BodySchema.safeParse(await req.json().catch(() => null));
  if (!body.success) {
    return NextResponse.json({ error: 'bad_request', details: body.error.flatten() }, { status: 400 });
  }

  const result = await sendOnMetaChannel(prisma, {
    channel: 'whatsapp',
    externalId: body.data.phoneNumberId,
    recipientId: body.data.to,
    text: body.data.text,
  });
  return sendResultToResponse(result);
}

export function GET() {
  return NextResponse.json({ error: 'method_not_allowed' }, { status: 405 });
}
