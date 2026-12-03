import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { prisma, isDatabaseConfigured } from '@/lib/prisma';
import { authenticateInternalRequest, internalAuthFailureResponse } from '@/lib/internal-auth';
import { handleRecallWhatsappMessage } from '@/lib/recall-whatsapp-inbound';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

// =============================================================================
// WP-XX (Fase 10) — POST /api/internal/recall/whatsapp-reply
//
// The owner answers his 19:00 digest with "1 y 3". Meta delivers that to
// n8n, which already forwards inbound WhatsApp to
// /api/internal/channels/whatsapp/message (the chatbot conversation
// route). This is its sibling: n8n tries this one FIRST, and only falls
// through to the conversation route when this answers `handled: false`.
//
// That ordering, rather than a flag in n8n, is deliberate. Whether a
// message is a digest reply depends on facts only the portal has — is the
// sender this client's owner, and is there a digest from the last twenty
// hours he could be answering — and duplicating that test in a workflow
// is how the two definitions drift apart.
//
// A message that is NOT a digest reply is not an error. `handled: false`
// with 200 is the normal answer for "this is ordinary conversation", and
// n8n routes it onward.
//
// 03/12/2026 — la lógica vive en lib/recall-whatsapp-inbound.ts, que comparte
// con /api/webhooks/meta (Meta directo, sin n8n). Esta ruta queda para n8n
// mientras no se retire del todo.
// =============================================================================

const BodySchema = z.object({
  /** The Meta phone_number_id the message arrived on — identifies which
   *  client's WhatsApp this is. */
  phoneNumberId: z.string().trim().min(1),
  /** The sender's wa_id (their phone number). */
  from: z.string().trim().min(1),
  // Fase 2b — el texto deja de ser obligatorio porque ahora también entra
  // audio, y una nota de voz no trae ninguno.
  text: z.string().trim().min(1).max(1000).optional(),
  /** Fase 2b — el id del medio, cuando el mensaje es una nota de voz. */
  audioMediaId: z.string().trim().min(1).optional(),
})
  // Uno de los dos, pero no ninguno: un mensaje sin contenido no es un
  // mensaje, y aceptarlo dejaría que n8n reenviara ruido en silencio.
  .refine((b) => Boolean(b.text || b.audioMediaId), {
    message: 'text_or_audio_required',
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

  return NextResponse.json(await handleRecallWhatsappMessage(prisma, body.data));
}
