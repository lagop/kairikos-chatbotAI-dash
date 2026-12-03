import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { prisma, isDatabaseConfigured } from '@/lib/prisma';
import { authenticateInternalRequest, internalAuthFailureResponse } from '@/lib/internal-auth';
import { replyOnMetaChannel } from '@/lib/meta-channel-inbound';
import { replyResultToResponse } from '@/lib/meta-channel-responses';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

// =============================================================================
// Fase 1.2 — POST /api/internal/channels/whatsapp/reply
//
// Genera la respuesta del bot para un mensaje entrante y guarda ambos
// turnos. n8n queda como transporte: recibe el webhook de la plataforma,
// llama aquí, y entrega el `reply` por la API del canal.
//
// Distinta de .../message, que sigue existiendo para el caso en que quien
// llama ya tiene la respuesta y solo quiere registrarla.
//
// El clientId se resuelve desde el phone_number_id, nunca del cuerpo —
// misma razón que en el resto de rutas internas.
// =============================================================================

const BodySchema = z.object({
  phoneNumberId: z.string().trim().min(1),
  from: z.string().trim().min(1),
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

  const result = await replyOnMetaChannel(prisma, {
    channel: 'whatsapp',
    externalId: body.data.phoneNumberId,
    senderId: body.data.from,
    text: body.data.text,
  });
  return replyResultToResponse(result);
}

export function GET() {
  return NextResponse.json({ error: 'method_not_allowed' }, { status: 405 });
}
