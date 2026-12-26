import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { prisma, isDatabaseConfigured } from '@/lib/prisma';
import { authenticateAdminRequest } from '@/lib/operator-session';
import { requireTotpStepUp } from '@/lib/operator-totp-stepup';
import {
  getIntegrationCredentialStatus,
  saveIntegrationCredential,
} from '@/lib/integration-credentials';
import { logError } from '@/lib/observability';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const TOOL_KEY = 'microsoft_calendar';
const DISPLAY_NAME = 'Outlook / Microsoft 365 (citas del chatbot)';

export async function GET(req: NextRequest) {
  const auth = await authenticateAdminRequest(req);
  if (!auth.ok) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  if (!isDatabaseConfigured) return NextResponse.json({ error: 'service_unavailable' }, { status: 503 });

  const status = await getIntegrationCredentialStatus(TOOL_KEY);
  return NextResponse.json(status);
}

const BodySchema = z.object({
  clientId: z.string().trim().min(10),
  clientSecret: z.string().trim().min(10),
});

/**
 * POST /api/admin/portal/settings/integrations/microsoft-calendar
 *
 * Same posture as the google-business route: the DB-backed replacement
 * for an env pair — this one has NO env fallback on purpose (citas, fase B,
 * same as google-calendar):
 * a new env var needs four places, deploy.yml included. See lib/microsoft-calendar.ts.
 */
export async function POST(req: NextRequest) {
  const auth = await authenticateAdminRequest(req);
  if (!auth.ok) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  // Seguridad (22/09/2026): el secreto de la app de Microsoft: cambiarlo manda el consentimiento de los clientes a otra app. Pide TOTP reciente, no solo sesión.
  const stepUp = await requireTotpStepUp(req);
  if (!stepUp.ok) return NextResponse.json({ error: stepUp.error }, { status: stepUp.status });
  if (!isDatabaseConfigured) return NextResponse.json({ error: 'service_unavailable' }, { status: 503 });

  const body = BodySchema.safeParse(await req.json().catch(() => null));
  if (!body.success) {
    return NextResponse.json({ error: 'invalid_body', details: body.error.flatten() }, { status: 400 });
  }

  try {
    const operator = await prisma.operator.findUnique({ where: { id: auth.operatorId }, select: { email: true } });
    await saveIntegrationCredential(
      TOOL_KEY,
      DISPLAY_NAME,
      body.data.clientSecret,
      { operatorId: auth.operatorId, operatorEmail: operator?.email ?? null },
      body.data.clientId,
    );
  } catch (err) {
    logError('integration_credentials.save_failed', err, { toolKey: TOOL_KEY });
    return NextResponse.json({ error: 'internal_error' }, { status: 500 });
  }

  return NextResponse.json({ ok: true, clientId: body.data.clientId, lastFour: body.data.clientSecret.slice(-4) });
}
