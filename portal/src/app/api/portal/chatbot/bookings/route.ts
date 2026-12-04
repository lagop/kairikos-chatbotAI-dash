import { NextResponse } from 'next/server';
import { prisma, isDatabaseConfigured } from '@/lib/prisma';
import { requirePortalChatbotClient } from '@/lib/portal-chatbot-instance';
import { listBookingsForClient } from '@/lib/chatbot-bookings';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

// Citas, fase A (04/12/2026) — GET /api/portal/chatbot/bookings: las
// solicitudes de cita de los chatbots del cliente de la sesión, nunca de otro
// (el cliente sale de la sesión, no de la petición).
export async function GET() {
  if (!isDatabaseConfigured) return NextResponse.json({ error: 'service_unavailable' }, { status: 503 });
  const auth = await requirePortalChatbotClient();
  if (!auth) return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  return NextResponse.json({ bookings: await listBookingsForClient(prisma, auth.clientId) });
}
