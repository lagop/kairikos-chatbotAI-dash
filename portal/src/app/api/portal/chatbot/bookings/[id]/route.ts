import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { prisma, isDatabaseConfigured } from '@/lib/prisma';
import { requirePortalChatbotClient } from '@/lib/portal-chatbot-instance';
import { decideBooking } from '@/lib/chatbot-bookings';
import { logError } from '@/lib/observability';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

// =============================================================================
// Citas, fase A (04/12/2026) — POST /api/portal/chatbot/bookings/:id
// { decision: 'confirm' | 'reject' | 'cancel' }
//
// La decisión es del negocio. decideBooking comprueba que la solicitud es de
// ESTE cliente (si no, 404: no se distingue «no existe» de «no es tuya») y que
// la transición está permitida, y después cambia el evento en Google. Si
// Google falla, el estado cambia igual y `calendarSynced: false` le dice a la
// pantalla que avise de cambiarlo a mano.
//
// Fase C: después se avisa a la persona por su chat, y `customerNotice` le
// dice a la pantalla si le llegó o si tiene que avisar el negocio.
// =============================================================================

const BodySchema = z.object({ decision: z.enum(['confirm', 'reject', 'cancel']) });

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  if (!isDatabaseConfigured) return NextResponse.json({ error: 'service_unavailable' }, { status: 503 });
  const auth = await requirePortalChatbotClient();
  if (!auth) return NextResponse.json({ error: 'forbidden' }, { status: 403 });

  const { id } = await ctx.params;
  if (!z.string().uuid().safeParse(id).success) return NextResponse.json({ error: 'not_found' }, { status: 404 });
  const body = BodySchema.safeParse(await req.json().catch(() => null));
  if (!body.success) return NextResponse.json({ error: 'invalid_body' }, { status: 400 });

  try {
    const result = await decideBooking(prisma, { clientId: auth.clientId, bookingId: id, decision: body.data.decision });
    if (!result.ok) {
      return NextResponse.json({ error: result.error }, { status: result.error === 'not_found' ? 404 : 409 });
    }
    return NextResponse.json(result);
  } catch (err) {
    logError('portal.chatbot_bookings.decide_failed', err, { bookingId: id });
    return NextResponse.json({ error: 'save_failed' }, { status: 500 });
  }
}
