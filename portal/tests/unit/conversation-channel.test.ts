// =============================================================================
// 09/12/2026 — lib/conversation-channel.ts.
//
// En Conversaciones, todo lo de Messenger salía como «Otro» y el detalle
// decía «Canal: other», aunque el motor guardaba channel = 'messenger'. El
// listado no leía esa columna y el mapa de prefijos mandaba `messenger-` y
// `telegram-` a 'other'.
// =============================================================================

import { describe, it, expect } from 'vitest';
import {
  resolveConversationChannel,
  conversationChannelLabel,
  CONVERSATION_CHANNELS,
  CONVERSATION_CHANNEL_LABEL,
} from '@/lib/conversation-channel';

describe('resolveConversationChannel', () => {
  it('Messenger guardado por el motor sale como Messenger, no como «Otro»', () => {
    expect(resolveConversationChannel('messenger', 'messenger-2468013579-1765200000000')).toBe('messenger');
  });

  it.each(CONVERSATION_CHANNELS)('la columna channel manda: %s', (channel) => {
    expect(resolveConversationChannel(channel, 'cualquier-cosa')).toBe(channel);
  });

  it.each([
    ['whatsapp-34600111222-1755000000000', 'whatsapp'],
    ['instagram-17800000000-1755000000000', 'instagram'],
    ['messenger-123456789-1755000000000', 'messenger'],
    ['telegram-987654321-1755000000000', 'telegram'],
    ['web-m1abc-x9y8z7w6', 'web'],
    ['a1b2c3d4-widget-session-id', 'web'],
  ])('filas sin columna (anteriores a la Fase 1.5): %s -> %s por el prefijo', (sessionId, expected) => {
    expect(resolveConversationChannel(null, sessionId)).toBe(expected);
  });

  it('sin columna ni id de sesión no hay señal: «otro»', () => {
    expect(resolveConversationChannel(null, null)).toBe('other');
    expect(resolveConversationChannel(undefined, undefined)).toBe('other');
  });

  it('un valor guardado desconocido no se enseña tal cual: se deduce del prefijo', () => {
    expect(resolveConversationChannel('sms', 'whatsapp-34600111222-1')).toBe('whatsapp');
  });
});

describe('conversationChannelLabel', () => {
  it('cada canal tiene su nombre en pantalla', () => {
    expect(conversationChannelLabel('messenger')).toBe('Messenger');
    expect(conversationChannelLabel('telegram')).toBe('Telegram');
    expect(conversationChannelLabel('instagram')).toBe('Instagram');
    expect(conversationChannelLabel('whatsapp')).toBe('WhatsApp');
    expect(conversationChannelLabel('web')).toBe('Web');
    expect(conversationChannelLabel('other')).toBe('Otro');
    expect(conversationChannelLabel(null)).toBe('Otro');
  });

  it('ningún canal conocido se queda sin etiqueta', () => {
    for (const channel of CONVERSATION_CHANNELS) {
      expect(CONVERSATION_CHANNEL_LABEL[channel]).toBeTruthy();
    }
  });
});
