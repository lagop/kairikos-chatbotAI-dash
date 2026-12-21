import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { prisma, isDatabaseConfigured } from '@/lib/prisma';
import { resolveChatbotForChannel } from '@/lib/client-product-access';
import { authenticateInternalRequest, internalAuthFailureResponse } from '@/lib/internal-auth';
import { openJson, sealJson } from '@/lib/personal-text-crypto';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

// =============================================================================
// Canales — POST /api/internal/channels/instagram/message
//
// Mirror of .../messenger/message, same inactivity-bounded session logic.
// =============================================================================

const INACTIVITY_MS = 6 * 60 * 60_000;

const BodySchema = z.object({
  igUserId: z.string().trim().min(1),
  senderId: z.string().trim().min(1),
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

  const connection = await prisma.metaChannelConnection.findFirst({
    where: { channel: 'instagram', externalId: body.data.igUserId },
  });
  if (!connection) {
    return NextResponse.json({ error: 'not_found' }, { status: 404 });
  }
  if (connection.status !== 'active') {
    return NextResponse.json({ error: 'disabled' }, { status: 403 });
  }

  const now = new Date();
  const sessionPrefix = `instagram-${body.data.senderId}-`;
  const entry = { role: body.data.role, content: body.data.content, at: now.toISOString() };

  // Fase 4 multi-instancia — la conversación es del chatbot al que sirve
  // ESTE canal. Mismo motivo que en replyToIncomingMessage: la clave de
  // sesión es de quien escribe, no del negocio.
  const instance = await resolveChatbotForChannel(prisma, connection.clientId, connection.clientProductId);
  const latest = await prisma.chatbotConversation.findFirst({
    where: {
      clientId: connection.clientId,
      externalSessionId: { startsWith: sessionPrefix },
      // El prefijo solo no basta — ver conversation-session-id.ts.
      channel: 'instagram',
      ...(instance ? { clientProductId: instance.clientProductId } : {}),
    },
    orderBy: { startedAt: 'desc' },
  });
  const lastActivityMs = latest ? latest.startedAt.getTime() + (latest.duration ?? 0) * 1000 : null;
  const isFresh = latest !== null && lastActivityMs !== null && now.getTime() - lastActivityMs <= INACTIVITY_MS;

  if (!isFresh) {
    const created = await prisma.chatbotConversation.create({
      data: {
        clientId: connection.clientId,
        clientProductId: instance?.clientProductId ?? null,
        tenantId: connection.tenantId,
        externalSessionId: `${sessionPrefix}${now.getTime()}`,
        channel: 'instagram',
        startedAt: now,
        duration: 0,
        outcome: body.data.outcome ?? null,
        transcript: sealJson([entry]),
      },
    });
    return NextResponse.json({ ok: true, conversationId: created.id });
  }

  // Lanza si no se puede leer: guardar encima borraría el historial.
  const storedTranscript = openJson(latest!.transcript);
  const priorTranscript = Array.isArray(storedTranscript) ? storedTranscript : [];
  const updated = await prisma.chatbotConversation.update({
    where: { id: latest!.id },
    data: {
      duration: Math.max(0, Math.round((now.getTime() - latest!.startedAt.getTime()) / 1000)),
      outcome: body.data.outcome ?? latest!.outcome,
      channel: 'instagram',
      transcript: sealJson([...priorTranscript, entry] as Prisma.InputJsonValue),
    },
  });
  return NextResponse.json({ ok: true, conversationId: updated.id });
}

export function GET() {
  return NextResponse.json({ error: 'method_not_allowed' }, { status: 405 });
}
