import 'server-only';
import { NextResponse } from 'next/server';
import type { MetaChannelReplyResult, MetaChannelSendResult } from '@/lib/meta-channel-inbound';

// =============================================================================
// 03/12/2026 — cómo contestan por HTTP las rutas internas de WhatsApp,
// Messenger e Instagram (las que usa n8n) a los resultados de
// lib/meta-channel-inbound.ts. Son las mismas respuestas que daban antes de
// sacar la lógica a ese lib; solo se escribieron una vez en vez de seis.
// =============================================================================

export function replyResultToResponse(result: MetaChannelReplyResult): NextResponse {
  switch (result.kind) {
    case 'not_found':
      return NextResponse.json({ error: 'not_found' }, { status: 404 });
    case 'disabled':
      return NextResponse.json({ error: 'disabled' }, { status: 403 });
    case 'human_handoff':
      // Fase 3 — un traspaso a humano NO es un fallo: una persona tiene la
      // conversación y va a contestar ella desde el portal. Se responde 200
      // con reply nulo para que quien llama no envíe nada y, sobre todo, para
      // que no lo reintente: un reintento contra un 503 volvería a mandar el
      // mismo mensaje del cliente.
      return NextResponse.json({ ok: true, conversationId: result.conversationId, reply: null, handledBy: 'human' });
    case 'monthly_cap_reached':
      // El tope del mes, igual que el traspaso: 200 con reply nulo. NO 503,
      // porque un 503 invita a reintentar y el tope seguirá agotado; el turno
      // del cliente ya quedó guardado. Ver lib/chatbot-usage.ts.
      return NextResponse.json({
        ok: true,
        conversationId: result.conversationId,
        reply: null,
        reason: 'monthly_cap_reached',
      });
    case 'ai_not_configured':
      // El turno del cliente sí quedó guardado; lo que falta es la clave de IA.
      return NextResponse.json(
        { error: 'service_unavailable', detail: 'ai_not_configured', conversationId: result.conversationId },
        { status: 503 },
      );
    case 'failed':
      return NextResponse.json(
        { error: 'reply_failed', detail: result.error, conversationId: result.conversationId },
        { status: 502 },
      );
    case 'reply':
      return NextResponse.json({
        ok: true,
        conversationId: result.conversationId,
        reply: result.reply,
        escalate: result.escalate,
        escalateReason: result.escalateReason,
      });
  }
}

export function sendResultToResponse(result: MetaChannelSendResult): NextResponse {
  if (result.ok) return NextResponse.json({ ok: true, messageId: result.messageId });
  if ('sendFailed' in result) return NextResponse.json({ ok: false, error: result.error }, { status: 502 });
  if (result.error === 'not_found') return NextResponse.json({ error: 'not_found' }, { status: 404 });
  return NextResponse.json({ error: 'disabled' }, { status: 403 });
}
