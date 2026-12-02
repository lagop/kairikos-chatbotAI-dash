import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { prisma, isDatabaseConfigured } from '@/lib/prisma';
import { authenticateAdminRequest } from '@/lib/operator-session';
import { requireTotpStepUp } from '@/lib/operator-totp-stepup';
import { connectChatbotWhatsappManually } from '@/lib/chatbot-meta-manual';
import { logError } from '@/lib/observability';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

// =============================================================================
// POST /api/admin/portal/clients/[id]/chatbot-whatsapp-manual — el operador
// conecta a mano un número de WhatsApp que ya está en la Cloud API al chatbot
// de un cliente (ver connectChatbotWhatsappManually en
// lib/chatbot-meta-manual.ts). Gemela de la de recall
// (/api/admin/portal/recall/[subscriptionId]/meta-manual).
//
// Exige TOTP: guarda un token de Meta con el que se envían mensajes en nombre
// de un negocio. El token nunca se devuelve ni se registra, y si el cuerpo no
// valida tampoco se devuelven los detalles de Zod (llevarían el token).
//
// El cliente viene de la URL (esto es admin); el chatbot, de clientProductId
// en el cuerpo, que el lib comprueba que es de ese cliente y está activo.
// =============================================================================

const META_ID = z.string().trim().regex(/^\d{5,25}$/);

const BodySchema = z.object({
  clientProductId: z.string().uuid().nullish(),
  wabaId: META_ID,
  phoneNumberId: META_ID,
  accessToken: z.string().trim().min(20).max(2000),
});

const ERROR_STATUS: Record<string, number> = {
  chatbot_not_found: 404,
  channel_not_in_plan: 403,
  token_not_verifiable: 502,
  token_invalid: 400,
  short_lived_token: 400,
  missing_permissions: 400,
  waba_not_accessible: 400,
  phone_not_in_waba: 400,
  whatsapp_number_in_use: 409,
  number_used_by_recall: 409,
  persist_failed: 500,
};

export async function POST(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const auth = await authenticateAdminRequest(req);
  if (!auth.ok) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  if (!isDatabaseConfigured) return NextResponse.json({ error: 'service_unavailable' }, { status: 503 });

  const stepUp = await requireTotpStepUp(req);
  if (!stepUp.ok) return NextResponse.json({ error: stepUp.error }, { status: stepUp.status });

  const { id: clientId } = await props.params;
  if (!clientId || clientId.length > 100) {
    return NextResponse.json({ error: 'chatbot_not_found' }, { status: 404 });
  }

  const body = BodySchema.safeParse(await req.json().catch(() => null));
  if (!body.success) {
    // Sin details: el cuerpo lleva un token y no se devuelve nada de él.
    return NextResponse.json({ error: 'invalid_body' }, { status: 400 });
  }

  const operator = await prisma.operator.findUnique({ where: { id: stepUp.operatorId }, select: { email: true } });

  try {
    const result = await connectChatbotWhatsappManually(prisma, {
      clientId,
      clientProductId: body.data.clientProductId ?? null,
      wabaId: body.data.wabaId,
      phoneNumberId: body.data.phoneNumberId,
      accessToken: body.data.accessToken,
      operator: { operatorId: stepUp.operatorId, email: operator?.email ?? null },
    });
    if (!result.ok) {
      return NextResponse.json(
        { error: result.error, ...(result.detail ? { detail: result.detail } : {}) },
        { status: ERROR_STATUS[result.error] ?? 400 },
      );
    }
    return NextResponse.json({
      ok: true,
      connectionId: result.connectionId,
      clientProductId: result.clientProductId,
      displayPhoneNumber: result.displayPhoneNumber,
    });
  } catch (err) {
    logError('chatbot_meta_manual.route_failed', err, { clientId });
    return NextResponse.json({ error: 'internal_error' }, { status: 500 });
  }
}
