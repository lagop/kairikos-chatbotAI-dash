import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { prisma, isDatabaseConfigured } from '@/lib/prisma';
import { getSession } from '@/lib/session';
import { resolveClientFromSession } from '@/lib/portal-session';
import { isProductContracted, resolveContractedInstance } from '@/lib/client-product-access';
import {
  BOOKING_LINK_ERROR_MESSAGES,
  getBookingLinkSettings,
  normalizeBookingLink,
  saveBookingLink,
} from '@/lib/chatbot-booking-link';
import { logError } from '@/lib/observability';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

// =============================================================================
// Citas, fase 0 (04/12/2026) — GET/PUT /api/portal/chatbot/booking-link
//
// El enlace de reservas de UN chatbot (multi-instancia: el id llega por
// `clientProductId`, como en la base de conocimiento; sin él vale el único que
// haya, y con dos se niega). Ver lib/chatbot-booking-link.ts y
// docs/plan-citas-chatbot.md.
//
// Se guarda al momento, sin revisión de operador: es un dato del propio
// negocio, validado aquí (https, longitud, host público), y el bot no lo
// reescribe — lo pega el servidor tal cual. `url: null` lo quita.
// =============================================================================

const PutSchema = z.object({
  url: z.string().max(2000).nullable(),
});

async function requireChatbotInstance(req: NextRequest) {
  const session = await getSession();
  if (!session.hasClientAccess) return null;
  const resolved = await resolveClientFromSession();
  if (!resolved || resolved.source !== 'database') return null;
  if (!(await isProductContracted(prisma, resolved.clientId, 'chatbot'))) return null;
  const instance = await resolveContractedInstance(prisma, {
    clientId: resolved.clientId,
    productCode: 'chatbot',
    clientProductId: req.nextUrl.searchParams.get('clientProductId'),
  });
  if (!instance) return null;
  return { clientId: resolved.clientId, clientProductId: instance.clientProductId };
}

export async function GET(req: NextRequest) {
  if (!isDatabaseConfigured) {
    return NextResponse.json({ error: 'service_unavailable' }, { status: 503 });
  }
  const auth = await requireChatbotInstance(req);
  if (!auth) return NextResponse.json({ error: 'forbidden' }, { status: 403 });

  const settings = await getBookingLinkSettings(prisma, auth.clientProductId);
  return NextResponse.json(settings);
}

export async function PUT(req: NextRequest) {
  if (!isDatabaseConfigured) {
    return NextResponse.json({ error: 'service_unavailable' }, { status: 503 });
  }
  const auth = await requireChatbotInstance(req);
  if (!auth) return NextResponse.json({ error: 'forbidden' }, { status: 403 });

  const body = PutSchema.safeParse(await req.json().catch(() => null));
  if (!body.success) {
    return NextResponse.json({ error: 'invalid_body' }, { status: 400 });
  }

  // El permiso es de la tarifa de ESTE chatbot (Product.features.bookingLink).
  // Quitar un enlace sí se deja siempre: alguien que bajó de tarifa tiene que
  // poder borrar el que dejó puesto, aunque ya no se ofrezca.
  const settings = await getBookingLinkSettings(prisma, auth.clientProductId);
  if (body.data.url !== null && !settings.allowed) {
    return NextResponse.json({ error: 'not_in_plan' }, { status: 403 });
  }

  let url: string | null = null;
  if (body.data.url !== null && body.data.url.trim().length > 0) {
    const checked = normalizeBookingLink(body.data.url);
    if (!checked.ok) {
      return NextResponse.json(
        { error: checked.error, message: BOOKING_LINK_ERROR_MESSAGES[checked.error] },
        { status: 400 },
      );
    }
    url = checked.url;
  }

  try {
    await saveBookingLink(prisma, {
      clientId: auth.clientId,
      clientProductId: auth.clientProductId,
      url,
      actorId: `client:${auth.clientId}`,
    });
  } catch (err) {
    logError('portal.chatbot_booking_link.save_failed', err, { clientProductId: auth.clientProductId });
    return NextResponse.json({ error: 'save_failed' }, { status: 500 });
  }
  return NextResponse.json({ ok: true, url });
}
