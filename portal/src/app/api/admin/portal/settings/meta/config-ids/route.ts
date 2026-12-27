import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { prisma, isDatabaseConfigured } from '@/lib/prisma';
import { authenticateAdminRequest } from '@/lib/operator-session';
import { requireTotpStepUp } from '@/lib/operator-totp-stepup';
import { saveMetaConfigIds } from '@/lib/meta-credentials';
import { logError } from '@/lib/observability';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const BodySchema = z.object({
  configId: z.string().min(1),
  // Opcional: recall usa la misma configuración que el chatbot salvo que se
  // indique otra (ver recallSignupConfigId en meta-signup-extras.ts).
  coexistenceConfigId: z
    .string()
    .nullish()
    .transform((v) => (v && v.trim() ? v.trim() : null)),
  // 02/12/2026 — opcional: Messenger e Instagram del chatbot (variación
  // General de Facebook Login for Business). Vacío = sin botón para ellos.
  pagesConfigId: z
    .string()
    .nullish()
    .transform((v) => (v && v.trim() ? v.trim() : null)),
});

/**
 * POST /api/admin/portal/settings/meta/config-ids
 *
 * Saves the two Embedded Signup Configuration ids (standard chatbot
 * channels + recall's Coexistence). Deliberately lighter than the app
 * credential route: neither value is secret, so no verify-against-Meta
 * round trip — see saveMetaConfigIds's header for the full reasoning.
 * TOTP since 2026-12-26 (pre-launch audit): not secret, but changing them
 * breaks every new client's WhatsApp/Messenger connection.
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
  const { configId, coexistenceConfigId, pagesConfigId } = body.data;

  const { operatorId } = auth;
  try {
    const operator = await prisma.operator.findUnique({ where: { id: operatorId }, select: { email: true } });
    await saveMetaConfigIds(
      { configId, coexistenceConfigId, pagesConfigId },
      { operatorId, operatorEmail: operator?.email ?? null },
    );
  } catch (err) {
    logError('meta_credentials.save_config_ids_failed', err, {});
    return NextResponse.json({ error: 'internal_error' }, { status: 500 });
  }

  return NextResponse.json({ ok: true, configId, coexistenceConfigId, pagesConfigId });
}
