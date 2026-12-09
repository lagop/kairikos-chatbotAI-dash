// =============================================================================
// De qué canal vino una conversación del chatbot, y cómo se llama en pantalla.
//
// 09/12/2026 — en Conversaciones, todo lo que llegaba por Messenger (y por
// Telegram) salía como «Otro», y el detalle decía «Canal: other». No era un
// fallo de guardado: desde la Fase 1.5 el motor (chatbot-conversation.ts)
// escribe ChatbotConversation.channel = 'messenger' en cada fila nueva. El
// listado y el detalle (lib/portal-data.ts) no leían esa columna: deducían el
// canal del prefijo de externalSessionId, con un mapa escrito cuando el tipo
// ConversationSummary['channel'] solo conocía whatsapp/web/instagram, y que
// mandaba `telegram-` y `messenger-` a 'other' a propósito. Las rutas
// /api/portal/conversations devolvían 'other' fijo.
//
// La regla ahora, en un solo sitio:
//   1. Si la fila trae `channel` y es uno de los cinco conocidos, manda ese.
//   2. Si no (filas anteriores a la Fase 1.5, con channel NULL), se deduce del
//      prefijo que escribe cada canal: `<canal>-<remitente>-<ms>`. El widget
//      web usa un id opaco sin prefijo, así que «ningún prefijo» es 'web'.
//   3. Sin columna ni id de sesión: 'other' — es la verdad, no hay señal.
//
// No hace falta migración de datos: el canal se calcula al leer, y las filas
// viejas de Messenger (channel NULL, prefijo `messenger-`) caen en la regla 2.
//
// Sin 'server-only': es puro y lo usan tanto libs de servidor como páginas.
// =============================================================================

export const CONVERSATION_CHANNELS = ['web', 'telegram', 'whatsapp', 'messenger', 'instagram'] as const;

export type KnownConversationChannel = (typeof CONVERSATION_CHANNELS)[number];
export type ConversationChannel = KnownConversationChannel | 'other';

function isKnownChannel(value: string): value is KnownConversationChannel {
  return (CONVERSATION_CHANNELS as readonly string[]).includes(value);
}

/** Prefijos que escribe cada canal con sesión por remitente; el web no tiene. */
const SESSION_PREFIX_CHANNELS: readonly KnownConversationChannel[] = ['whatsapp', 'instagram', 'messenger', 'telegram'];

export function resolveConversationChannel(
  storedChannel: string | null | undefined,
  externalSessionId: string | null | undefined,
): ConversationChannel {
  if (storedChannel && isKnownChannel(storedChannel)) return storedChannel;
  if (!externalSessionId) return 'other';
  for (const channel of SESSION_PREFIX_CHANNELS) {
    if (externalSessionId.startsWith(`${channel}-`)) return channel;
  }
  return 'web';
}

export const CONVERSATION_CHANNEL_LABEL: Record<ConversationChannel, string> = {
  web: 'Web',
  telegram: 'Telegram',
  whatsapp: 'WhatsApp',
  messenger: 'Messenger',
  instagram: 'Instagram',
  other: 'Otro',
};

export function conversationChannelLabel(channel: string | null | undefined): string {
  if (!channel) return CONVERSATION_CHANNEL_LABEL.other;
  return (CONVERSATION_CHANNEL_LABEL as Record<string, string>)[channel] ?? channel;
}
