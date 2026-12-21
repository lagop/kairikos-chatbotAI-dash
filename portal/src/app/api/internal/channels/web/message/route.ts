import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { prisma, isDatabaseConfigured } from '@/lib/prisma';
import { resolveChatbotForChannel } from '@/lib/client-product-access';
import { authenticateInternalRequest, internalAuthFailureResponse } from '@/lib/internal-auth';
import { isReservedSessionId } from '@/lib/conversation-session-id';
import { openJson, sealJson } from '@/lib/personal-text-crypto';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

// =============================================================================
// Canales Fase 4 — POST /api/internal/channels/web/message
//
// Called by the n8n "Kairikos Webchat Multi-tenant" workflow once per
// turn (user message, then again for the bot's reply) to log the
// conversation into ChatbotConversation — the same table
// /portal/conversations and the Fase 7 digest already read. One row per
// widget session, upserted by (clientId, externalSessionId): appends to
// `transcript` and refreshes `duration` on every call, and only
// overwrites `outcome` when the caller actually sends one (n8n decides
// a conversation is resolved/escalated/fallback, not every turn).
//
// Not atomic (find-then-write, no SELECT ... FOR UPDATE) — acceptable
// here because a single browser tab's widget session sends turns
// sequentially, never concurrently, so there is no real race to guard
// against.
// =============================================================================

const BodySchema = z.object({
  publicToken: z.string().trim().min(1),
  // Llega desde el navegador vía n8n: ver conversation-session-id.ts.
  sessionId: z.string().trim().min(1).max(200).refine((id) => !isReservedSessionId(id)),
  role: z.enum(['user', 'assistant']),
  content: z.string().trim().min(1).max(4000),
  outcome: z.enum(['resolved', 'escalated', 'abandoned', 'fallback', 'unknown']).optional(),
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

  const embed = await prisma.chatWebEmbed.findUnique({ where: { publicToken: body.data.publicToken } });
  if (!embed) {
    return NextResponse.json({ error: 'not_found' }, { status: 404 });
  }
  if (embed.status !== 'active') {
    return NextResponse.json({ error: 'disabled' }, { status: 403 });
  }

  const now = new Date();
  const entry = { role: body.data.role, content: body.data.content, at: now.toISOString() };

  // Fase 4 multi-instancia — la conversación es del chatbot al que sirve
  // ESTE canal. Mismo motivo que en replyToIncomingMessage: la clave de
  // sesión es de quien escribe, no del negocio.
  const instance = await resolveChatbotForChannel(prisma, embed.clientId, embed.clientProductId);
  const existing = await prisma.chatbotConversation.findUnique({
    where: { clientId_externalSessionId: { clientId: embed.clientId, externalSessionId: body.data.sessionId } },
  });

  if (!existing) {
    const created = await prisma.chatbotConversation.create({
      data: {
        clientId: embed.clientId,
        clientProductId: instance?.clientProductId ?? null,
        tenantId: embed.tenantId,
        externalSessionId: body.data.sessionId,
        channel: 'web',
        startedAt: now,
        duration: 0,
        outcome: body.data.outcome ?? null,
        transcript: sealJson([entry]),
      },
    });
    return NextResponse.json({ ok: true, conversationId: created.id });
  }

  // Lanza si no se puede leer: guardar encima borraría el historial.
  const storedTranscript = openJson(existing.transcript);
  const priorTranscript = Array.isArray(storedTranscript) ? storedTranscript : [];
  const updated = await prisma.chatbotConversation.update({
    where: { id: existing.id },
    data: {
      duration: Math.max(0, Math.round((now.getTime() - existing.startedAt.getTime()) / 1000)),
      outcome: body.data.outcome ?? existing.outcome,
      channel: 'web',
      transcript: sealJson([...priorTranscript, entry] as Prisma.InputJsonValue),
    },
  });
  return NextResponse.json({ ok: true, conversationId: updated.id });
}

export function GET() {
  return NextResponse.json({ error: 'method_not_allowed' }, { status: 405 });
}
