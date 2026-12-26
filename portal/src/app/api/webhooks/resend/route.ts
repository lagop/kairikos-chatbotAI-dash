import { NextResponse, type NextRequest } from 'next/server';
import { prisma, isDatabaseConfigured } from '@/lib/prisma';
import { resolveIntegrationSecret } from '@/lib/integration-credentials';
import {
  RESEND_WEBHOOK_TOOL_KEY,
  parseResendDeliveryEvent,
  recordDeliveryEvent,
  verifyResendWebhook,
} from '@/lib/email-delivery';
import { logError } from '@/lib/observability';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const ROUTE = '/api/webhooks/resend';

/**
 * POST /api/webhooks/resend — Resend cuenta qué pasó con cada correo
 * (lib/email-delivery.ts). Firmado por Resend; sin firma válida no se hace
 * nada. Todo lo que no sea 200 lo reintenta durante más de un día.
 */
export async function POST(req: NextRequest) {
  if (!isDatabaseConfigured) return new NextResponse('Service Unavailable', { status: 503 });

  let secret: string | null = null;
  try {
    secret = await resolveIntegrationSecret(RESEND_WEBHOOK_TOOL_KEY);
  } catch (err) {
    logError('resend_webhook.secret_unavailable', err, { route: ROUTE });
  }
  if (!secret) return new NextResponse('Service Unavailable', { status: 503 });

  const body = verifyResendWebhook(await req.text(), req.headers, secret);
  if (body === null) {
    logError('resend_webhook.bad_signature', new Error('invalid svix-signature'), { route: ROUTE }, 'warn');
    return new NextResponse('Forbidden', { status: 403 });
  }

  const event = parseResendDeliveryEvent(body);
  if (!event) return NextResponse.json({ ok: true, ignored: true });

  try {
    await recordDeliveryEvent(prisma, event);
  } catch (err) {
    logError('resend_webhook.record_failed', err, { route: ROUTE, kind: event.kind });
    return new NextResponse('Internal Server Error', { status: 500 });
  }
  return NextResponse.json({ ok: true });
}
