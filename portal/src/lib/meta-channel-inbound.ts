import 'server-only';
import type { PrismaClient } from '@prisma/client';
import { resolveChatbotForChannel } from '@/lib/client-product-access';
import { replyToIncomingMessage } from '@/lib/chatbot-conversation';
import { markProspectReplied } from '@/lib/prospecting-replies';
import { decryptMetaToken } from '@/lib/meta-business';
import { sendMessage as sendWhatsApp } from '@/lib/whatsapp-api';
import { sendMessage as sendMessenger } from '@/lib/messenger-api';
import { sendMessage as sendInstagram } from '@/lib/instagram-api';
import { logError } from '@/lib/observability';

// =============================================================================
// 03/12/2026 — contestar y enviar por WhatsApp, Messenger e Instagram.
//
// Hasta hoy esto vivía repetido en seis rutas internas
// (/api/internal/channels/{whatsapp,messenger,instagram}/{reply,send}), a las
// que llamaba n8n después de recibir el webhook de Meta. Ahora los webhooks
// de Meta entran también directamente en el portal (/api/webhooks/meta, ver
// lib/meta-webhook.ts), que necesita EXACTAMENTE lo mismo: se sacó aquí para
// que las dos entradas no puedan contestar distinto. Las rutas internas solo
// traducen estos resultados a HTTP.
//
// El cliente sale SIEMPRE de la conexión (phone_number_id, page id o
// ig user id), nunca de quien llama — la misma regla que el resto de rutas
// internas.
// =============================================================================

export type MetaChannel = 'whatsapp' | 'messenger' | 'instagram';

export interface MetaChannelReplyInput {
  channel: MetaChannel;
  /** phone_number_id (whatsapp) | page id (messenger) | ig user id (instagram). */
  externalId: string;
  /** Quien escribe: wa_id en WhatsApp, PSID/IGSID en Messenger/Instagram. */
  senderId: string;
  text: string;
}

export type MetaChannelReplyResult =
  | { kind: 'not_found' }
  | { kind: 'disabled' }
  | {
      kind: 'reply';
      conversationId: string;
      reply: string;
      escalate: boolean;
      escalateReason: string | null;
    }
  /** Fase 3 — una persona tiene la conversación: no se envía nada. */
  | { kind: 'human_handoff'; conversationId: string }
  /** Tope del mes agotado: no se envía nada NI se reintenta. */
  | { kind: 'monthly_cap_reached'; conversationId: string }
  /** El turno del cliente quedó guardado; falta la clave de IA. */
  | { kind: 'ai_not_configured'; conversationId: string }
  | { kind: 'failed'; conversationId: string; error: string };

/**
 * Genera la respuesta del bot a un mensaje entrante y guarda los dos turnos.
 * No envía nada: eso es sendOnMetaChannel, para que quien llama decida.
 */
export async function replyOnMetaChannel(
  prisma: PrismaClient,
  input: MetaChannelReplyInput,
): Promise<MetaChannelReplyResult> {
  const connection = await prisma.metaChannelConnection.findFirst({
    where: { channel: input.channel, externalId: input.externalId },
  });
  if (!connection) return { kind: 'not_found' };
  if (connection.status !== 'active') return { kind: 'disabled' };

  if (input.channel === 'whatsapp') {
    // Fase 3.3 — antes de contestar: si este teléfono es un prospecto al que
    // la secuencia de prospección estaba escribiendo, se corta aquí. Va
    // primero a propósito, para que un fallo de la IA más abajo no deje al
    // prospecto recibiendo toques después de haber contestado.
    // markProspectReplied nunca lanza.
    await markProspectReplied(prisma, {
      clientId: connection.clientId,
      phone: input.senderId,
      message: input.text,
    });
  }

  // Fase 4 multi-instancia — contesta el chatbot al que sirve ESTE canal (el
  // ancla de la fase 1). Ver resolveChatbotForChannel y
  // ReplyToIncomingMessageInput.instance.
  const instance = await resolveChatbotForChannel(prisma, connection.clientId, connection.clientProductId);
  const result = await replyToIncomingMessage(prisma, {
    clientId: connection.clientId,
    instance,
    tenantId: connection.tenantId,
    channel: input.channel,
    key: { kind: 'inactivity', sessionPrefix: `${input.channel}-${input.senderId}-` },
    message: input.text,
  });

  if ('skipped' in result) {
    if (result.reason === 'human_handoff') return { kind: 'human_handoff', conversationId: result.conversationId };
    if (result.reason === 'monthly_cap_reached') {
      return { kind: 'monthly_cap_reached', conversationId: result.conversationId };
    }
    return { kind: 'ai_not_configured', conversationId: result.conversationId };
  }
  if (!result.ok) return { kind: 'failed', conversationId: result.conversationId, error: result.error };

  return {
    kind: 'reply',
    conversationId: result.conversationId,
    reply: result.reply,
    escalate: result.escalate,
    escalateReason: result.escalateReason,
  };
}

export interface MetaChannelSendInput {
  channel: MetaChannel;
  externalId: string;
  recipientId: string;
  text: string;
}

export type MetaChannelSendResult =
  | { ok: true; messageId: string | null }
  | { ok: false; error: 'not_found' | 'disabled' }
  | { ok: false; error: string; sendFailed: true };

/**
 * Envía un texto por el canal. Es el único sitio, junto con recall, donde se
 * descifra el token de Meta después del alta, y nunca sale del servidor.
 */
export async function sendOnMetaChannel(
  prisma: PrismaClient,
  input: MetaChannelSendInput,
): Promise<MetaChannelSendResult> {
  const connection = await prisma.metaChannelConnection.findFirst({
    where: { channel: input.channel, externalId: input.externalId },
  });
  if (!connection) return { ok: false, error: 'not_found' };
  if (connection.status !== 'active') return { ok: false, error: 'disabled' };

  const token = decryptMetaToken({
    ciphertext: connection.accessTokenCiphertext,
    iv: connection.accessTokenIv,
    tag: connection.accessTokenTag,
  });

  let result: { ok: true; messageId: string | null } | { ok: false; error: string };
  if (input.channel === 'whatsapp') {
    const r = await sendWhatsApp(token, input.externalId, input.recipientId, input.text);
    result = r.ok ? { ok: true, messageId: r.data.messages?.[0]?.id ?? null } : { ok: false, error: r.error };
  } else if (input.channel === 'messenger') {
    const r = await sendMessenger(token, input.externalId, input.recipientId, input.text);
    result = r.ok ? { ok: true, messageId: r.data.message_id ?? null } : { ok: false, error: r.error };
  } else {
    const r = await sendInstagram(token, input.externalId, input.recipientId, input.text);
    result = r.ok ? { ok: true, messageId: r.data.message_id ?? null } : { ok: false, error: r.error };
  }

  if (!result.ok) {
    logError(`channels.${input.channel}_send.failed`, new Error(result.error), { connectionId: connection.id }, 'warn');
    return { ok: false, error: result.error, sendFailed: true };
  }
  return result;
}
