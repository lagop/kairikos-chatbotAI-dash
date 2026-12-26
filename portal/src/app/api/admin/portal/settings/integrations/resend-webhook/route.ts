import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { prisma, isDatabaseConfigured } from '@/lib/prisma';
import { authenticateAdminRequest } from '@/lib/operator-session';
import { requireTotpStepUp } from '@/lib/operator-totp-stepup';
import {
  getIntegrationCredentialStatus,
  saveIntegrationCredential,
} from '@/lib/integration-credentials';
import { RESEND_WEBHOOK_TOOL_KEY } from '@/lib/email-delivery';
import { logError } from '@/lib/observability';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const DISPLAY_NAME = 'Resend (avisos de entrega)';

export async function GET(req: NextRequest) {
  const auth = await authenticateAdminRequest(req);
  if (!auth.ok) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  if (!isDatabaseConfigured) return NextResponse.json({ error: 'service_unavailable' }, { status: 503 });

  const status = await getIntegrationCredentialStatus(RESEND_WEBHOOK_TOOL_KEY);
  return NextResponse.json(status);
}

const BodySchema = z.object({ apiKey: z.string().trim().max(200).regex(/^whsec_[A-Za-z0-9+/=]{16,}$/) });

/**
 * POST /api/admin/portal/settings/integrations/resend-webhook
 *
 * 18/12/2026 — la clave con la que Resend firma sus avisos de entrega
 * (lib/email-delivery.ts). Empieza por `whsec_`; se exige el prefijo porque
 * pegar aquí la clave de API por error dejaría el webhook rechazándolo todo.
 * Sin variable de entorno de respaldo, como Pixabay.
 */
export async function POST(req: NextRequest) {
  const auth = await authenticateAdminRequest(req);
  if (!auth.ok) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  const stepUp = await requireTotpStepUp(req);
  if (!stepUp.ok) return NextResponse.json({ error: stepUp.error }, { status: stepUp.status });
  if (!isDatabaseConfigured) return NextResponse.json({ error: 'service_unavailable' }, { status: 503 });

  const body = BodySchema.safeParse(await req.json().catch(() => null));
  if (!body.success) {
    return NextResponse.json({ error: 'invalid_body', details: body.error.flatten() }, { status: 400 });
  }

  try {
    const operator = await prisma.operator.findUnique({ where: { id: auth.operatorId }, select: { email: true } });
    await saveIntegrationCredential(RESEND_WEBHOOK_TOOL_KEY, DISPLAY_NAME, body.data.apiKey, {
      operatorId: auth.operatorId,
      operatorEmail: operator?.email ?? null,
    });
  } catch (err) {
    logError('integration_credentials.save_failed', err, { toolKey: RESEND_WEBHOOK_TOOL_KEY });
    return NextResponse.json({ error: 'internal_error' }, { status: 500 });
  }

  return NextResponse.json({ ok: true, lastFour: body.data.apiKey.slice(-4) });
}
