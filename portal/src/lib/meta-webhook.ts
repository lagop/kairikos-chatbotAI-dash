import 'server-only';
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { portalBaseUrl } from '@/lib/portal-base-url';
import { replyOnMetaChannel, sendOnMetaChannel, type MetaChannel } from '@/lib/meta-channel-inbound';
import { handleRecallWhatsappMessage } from '@/lib/recall-whatsapp-inbound';
import { logError } from '@/lib/observability';

// =============================================================================
// 03/12/2026 — los webhooks de Meta entran directamente en el portal.
//
// Hasta hoy los recibía n8n con dos flujos —`meta-whatsapp-inbound` para
// WhatsApp y `meta-multi-tenant` para Messenger e Instagram— que comprobaban la
// firma y llamaban a las rutas internas del portal. n8n no decidía nada, solo
// transportaba, y ese transporte falló sin que nadie lo viera: el flujo de
// Messenger e Instagram estuvo DESACTIVADO del 25/11 al 03/12 (se quedó sin
// versión activa al actualizarse n8n a 2.32.7) y Meta recibía un error en cada
// entrega. Se descubrió con el primer mensaje real de Messenger.
//
// Lo que se hace aquí es lo mismo que hacían los flujos, con tres arreglos que
// los flujos no tenían:
//
// - Se recorren TODAS las entradas y todos los mensajes del aviso. Los flujos
//   solo miraban `entry[0]` y `messages[0]`/`messaging[0]`, y Meta agrupa
//   varios eventos en un solo aviso cuando llegan seguidos.
// - Las notas de voz de WhatsApp llegan a recall. El flujo solo reenviaba
//   texto, así que la captura de trabajos por voz (Fase 2b) nunca pudo
//   funcionar en producción aunque la ruta las aceptaba.
// - Los ecos se descartan (`is_echo`, y en Instagram el remitente que es la
//   propia cuenta): Instagram manda en `messages` también lo que envía el
//   negocio, y contestarlos sería que el bot se hablara a sí mismo.
//
// La firma (`X-Hub-Signature-256`) se comprueba con el App Secret, el mismo
// que usa el resto de la integración (lib/meta-credentials.ts). El token de
// verificación del handshake se DERIVA de ese secreto en vez de ser una
// variable de entorno más: no hay que añadirlo en cuatro sitios (trampa 2 de
// CLAUDE.md), cambia solo si se rota el secreto, y el operador lo ve en
// Ajustes → Meta junto a la URL que hay que poner en Meta. Saberlo no da nada:
// solo permite contestar el handshake; lo que protege los mensajes es la firma.
// =============================================================================

export const META_WEBHOOK_PATH = '/api/webhooks/meta';

export function metaWebhookCallbackUrl(): string {
  return `${portalBaseUrl()}${META_WEBHOOK_PATH}`;
}

/** El token que hay que escribir en Meta como «Token de verificación». */
export function deriveMetaWebhookVerifyToken(appSecret: string): string {
  return createHmac('sha256', appSecret).update('kairikos:meta-webhook-verify:v1').digest('hex').slice(0, 32);
}

/** Comparación en tiempo constante de dos cadenas. */
function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a, 'utf8');
  const y = Buffer.from(b, 'utf8');
  return x.length === y.length && timingSafeEqual(x, y);
}

export function isValidMetaVerifyToken(received: string | null, appSecret: string): boolean {
  return Boolean(received) && safeEqual(received as string, deriveMetaWebhookVerifyToken(appSecret));
}

/**
 * Meta firma el cuerpo EXACTO que envía: hay que comprobarlo sobre los bytes
 * crudos, antes de parsear, o un JSON re-serializado nunca coincide.
 */
export function isValidMetaSignature(rawBody: string, header: string | null, appSecret: string): boolean {
  if (!header || !header.startsWith('sha256=')) return false;
  const expected = `sha256=${createHmac('sha256', appSecret).update(rawBody, 'utf8').digest('hex')}`;
  return safeEqual(header, expected);
}

export type MetaInboundEvent =
  | {
      channel: 'whatsapp';
      /** phone_number_id del negocio. */
      externalId: string;
      /** wa_id de quien escribe. */
      senderId: string;
      messageId: string | null;
      text: string | null;
      audioMediaId: string | null;
    }
  | {
      channel: 'messenger' | 'instagram';
      /** page id (messenger) | ig user id (instagram). */
      externalId: string;
      senderId: string;
      messageId: string | null;
      text: string;
    };

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/**
 * Lo que interesa de un aviso de Meta: los mensajes entrantes de texto (y las
 * notas de voz de WhatsApp). Todo lo demás —estados de entrega, lecturas,
 * reacciones, postbacks, ecos— se descarta sin error, igual que hacían los
 * flujos de n8n. Pura y exportada para poder probar los payloads reales sin
 * red ni base de datos.
 */
export function parseMetaWebhookEvents(body: unknown): MetaInboundEvent[] {
  const root = asRecord(body);
  if (!root) return [];
  const object = root.object;
  const events: MetaInboundEvent[] = [];

  for (const rawEntry of asArray(root.entry)) {
    const entry = asRecord(rawEntry);
    if (!entry) continue;

    if (object === 'whatsapp_business_account') {
      for (const rawChange of asArray(entry.changes)) {
        const change = asRecord(rawChange);
        // Solo `messages`. Con Coexistence también llegan `smb_message_echoes`
        // (lo que el negocio escribe desde su app), que no son de un cliente.
        if (!change || change.field !== 'messages') continue;
        const value = asRecord(change.value);
        const phoneNumberId = asString(asRecord(value?.metadata)?.phone_number_id);
        if (!value || !phoneNumberId) continue;
        for (const rawMessage of asArray(value.messages)) {
          const message = asRecord(rawMessage);
          const from = asString(message?.from);
          if (!message || !from) continue;
          const text = message.type === 'text' ? asString(asRecord(message.text)?.body) : null;
          const audioMediaId = message.type === 'audio' ? asString(asRecord(message.audio)?.id) : null;
          if (!text && !audioMediaId) continue;
          events.push({
            channel: 'whatsapp',
            externalId: phoneNumberId,
            senderId: from,
            messageId: asString(message.id),
            text,
            audioMediaId,
          });
        }
      }
      continue;
    }

    if (object === 'page' || object === 'instagram') {
      const channel = object === 'page' ? 'messenger' : 'instagram';
      const externalId = asString(entry.id);
      if (!externalId) continue;
      for (const rawMessaging of asArray(entry.messaging)) {
        const messaging = asRecord(rawMessaging);
        const message = asRecord(messaging?.message);
        const senderId = asString(asRecord(messaging?.sender)?.id);
        if (!message || !senderId) continue;
        if (message.is_echo === true || senderId === externalId) continue;
        const text = asString(message.text);
        if (!text) continue;
        events.push({ channel, externalId, senderId, messageId: asString(message.mid), text });
      }
    }
  }

  return events;
}

// Meta reintenta un aviso si no recibe 200 a tiempo, y alguna vez lo entrega
// dos veces aunque sí lo reciba. Contestar dos veces al mismo mensaje es peor
// que no contestar, así que se recuerdan los ids ya vistos. En memoria a
// propósito: el portal corre en UN contenedor, y tras un reinicio lo peor que
// pasa es un duplicado que entonces ya se habría colado también por n8n.
const SEEN_TTL_MS = 60 * 60 * 1000;
const SEEN_MAX = 5000;
const seenMessageIds = new Map<string, number>();

/** true la primera vez que se ve un id; false si ya se procesó hace poco. */
export function markMessageSeen(id: string | null, now: number = Date.now()): boolean {
  if (!id) return true;
  const seenAt = seenMessageIds.get(id);
  if (seenAt !== undefined && now - seenAt < SEEN_TTL_MS) return false;
  seenMessageIds.set(id, now);
  if (seenMessageIds.size > SEEN_MAX) {
    for (const [key, at] of seenMessageIds) {
      if (now - at >= SEEN_TTL_MS || seenMessageIds.size > SEEN_MAX) seenMessageIds.delete(key);
      else break;
    }
  }
  return true;
}

/** Solo para tests. */
export function resetSeenMessageIds(): void {
  seenMessageIds.clear();
}

export type MetaEventOutcome =
  | { status: 'duplicate' }
  | { status: 'recall' }
  | { status: 'ignored'; reason: string }
  | { status: 'no_reply'; reason: string }
  | { status: 'sent'; messageId: string | null }
  | { status: 'send_failed'; error: string };

/**
 * Lo que hacían los flujos de n8n con un mensaje, en el mismo orden:
 * WhatsApp pregunta primero a recall (que puede ser la respuesta del dueño al
 * resumen, una baja, la elección de un hueco o una nota de voz) y solo si no
 * es para recall contesta el chatbot. Messenger e Instagram van directos al
 * chatbot. Nunca lanza: un fallo se registra y se sigue con el siguiente
 * evento.
 */
export async function processMetaInboundEvent(prisma: PrismaClient, event: MetaInboundEvent): Promise<MetaEventOutcome> {
  if (!markMessageSeen(event.messageId)) return { status: 'duplicate' };

  try {
    if (event.channel === 'whatsapp') {
      const recall = await handleRecallWhatsappMessage(prisma, {
        phoneNumberId: event.externalId,
        from: event.senderId,
        ...(event.text ? { text: event.text } : {}),
        ...(event.audioMediaId ? { audioMediaId: event.audioMediaId } : {}),
      });
      if (recall.handled) return { status: 'recall' };
      // Una nota de voz que no es del dueño no la entiende el chatbot, que
      // solo contesta texto. Lo mismo hacía el flujo, que ni la reenviaba.
      if (!event.text) return { status: 'ignored', reason: 'audio_not_for_recall' };
    }

    const text = event.text as string;
    const reply = await replyOnMetaChannel(prisma, {
      channel: event.channel as MetaChannel,
      externalId: event.externalId,
      senderId: event.senderId,
      text,
    });
    if (reply.kind !== 'reply') {
      if (reply.kind === 'failed' || reply.kind === 'ai_not_configured') {
        logError(
          'meta_webhook.reply_failed',
          new Error(reply.kind === 'failed' ? reply.error : 'ai_not_configured'),
          { channel: event.channel, conversationId: reply.conversationId },
          'warn',
        );
      }
      return { status: 'no_reply', reason: reply.kind };
    }
    if (!reply.reply.trim()) return { status: 'no_reply', reason: 'empty_reply' };

    const sent = await sendOnMetaChannel(prisma, {
      channel: event.channel as MetaChannel,
      externalId: event.externalId,
      recipientId: event.senderId,
      text: reply.reply,
    });
    return sent.ok ? { status: 'sent', messageId: sent.messageId } : { status: 'send_failed', error: sent.error };
  } catch (err) {
    logError('meta_webhook.process_failed', err, { channel: event.channel }, 'warn');
    return { status: 'ignored', reason: 'exception' };
  }
}
