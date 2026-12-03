// =============================================================================
// 03/12/2026 — lib/meta-webhook.ts: los avisos de Meta entran directamente en
// el portal (/api/webhooks/meta) en vez de pasar por n8n.
// =============================================================================

import { createHmac } from 'node:crypto';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockState = vi.hoisted(() => ({
  recall: vi.fn(),
  reply: vi.fn(),
  send: vi.fn(),
  logError: vi.fn(),
}));

vi.mock('@/lib/recall-whatsapp-inbound', () => ({
  handleRecallWhatsappMessage: (...args: unknown[]) => mockState.recall(...args),
}));
vi.mock('@/lib/meta-channel-inbound', () => ({
  replyOnMetaChannel: (...args: unknown[]) => mockState.reply(...args),
  sendOnMetaChannel: (...args: unknown[]) => mockState.send(...args),
}));
vi.mock('@/lib/observability', () => ({
  logError: (...args: unknown[]) => mockState.logError(...args),
}));

import {
  deriveMetaWebhookVerifyToken,
  isValidMetaSignature,
  isValidMetaVerifyToken,
  markMessageSeen,
  metaWebhookCallbackUrl,
  parseMetaWebhookEvents,
  processMetaInboundEvent,
  resetSeenMessageIds,
  type MetaInboundEvent,
} from '@/lib/meta-webhook';

const prisma = {} as never;
const SECRET = 'app_secret_123';

// Payloads con la forma real de Meta (recortados).
const whatsappText = {
  object: 'whatsapp_business_account',
  entry: [
    {
      id: 'waba_1',
      changes: [
        {
          field: 'messages',
          value: {
            messaging_product: 'whatsapp',
            metadata: { display_phone_number: '34600000000', phone_number_id: 'pn_1' },
            contacts: [{ wa_id: '34611111111', profile: { name: 'Ana' } }],
            messages: [
              { from: '34611111111', id: 'wamid.1', type: 'text', text: { body: ' Hola ' } },
              { from: '34611111111', id: 'wamid.2', type: 'audio', audio: { id: 'media_9', voice: true } },
              { from: '34611111111', id: 'wamid.3', type: 'image', image: { id: 'media_8' } },
            ],
          },
        },
        { field: 'smb_message_echoes', value: { metadata: { phone_number_id: 'pn_1' }, message_echoes: [] } },
      ],
    },
  ],
};

const whatsappStatus = {
  object: 'whatsapp_business_account',
  entry: [
    {
      id: 'waba_1',
      changes: [
        {
          field: 'messages',
          value: { metadata: { phone_number_id: 'pn_1' }, statuses: [{ id: 'wamid.0', status: 'delivered' }] },
        },
      ],
    },
  ],
};

const messengerBatch = {
  object: 'page',
  entry: [
    {
      id: 'page_1',
      time: 1,
      messaging: [
        { sender: { id: 'psid_1' }, recipient: { id: 'page_1' }, message: { mid: 'm_1', text: 'Hola' } },
        { sender: { id: 'psid_1' }, recipient: { id: 'page_1' }, read: { watermark: 1 } },
        { sender: { id: 'page_1' }, recipient: { id: 'psid_1' }, message: { mid: 'm_2', text: 'eco', is_echo: true } },
        { sender: { id: 'psid_1' }, recipient: { id: 'page_1' }, message: { mid: 'm_3', attachments: [{}] } },
      ],
    },
    {
      id: 'page_2',
      messaging: [{ sender: { id: 'psid_2' }, recipient: { id: 'page_2' }, message: { mid: 'm_4', text: '¿Horario?' } }],
    },
  ],
};

const instagramEcho = {
  object: 'instagram',
  entry: [
    {
      id: 'ig_1',
      messaging: [
        { sender: { id: 'igsid_1' }, recipient: { id: 'ig_1' }, message: { mid: 'i_1', text: 'Buenas' } },
        // Instagram entrega también lo que envía la cuenta, a veces sin is_echo.
        { sender: { id: 'ig_1' }, recipient: { id: 'igsid_1' }, message: { mid: 'i_2', text: 'Respuesta del bot' } },
      ],
    },
  ],
};

function sign(raw: string, secret = SECRET): string {
  return `sha256=${createHmac('sha256', secret).update(raw, 'utf8').digest('hex')}`;
}

describe('firma y token de verificación', () => {
  it('acepta la firma de Meta calculada sobre el cuerpo crudo', () => {
    const raw = JSON.stringify(messengerBatch);
    expect(isValidMetaSignature(raw, sign(raw), SECRET)).toBe(true);
  });

  it('rechaza firma ausente, sin prefijo, de otro secreto o de otro cuerpo', () => {
    const raw = JSON.stringify(messengerBatch);
    expect(isValidMetaSignature(raw, null, SECRET)).toBe(false);
    expect(isValidMetaSignature(raw, sign(raw).slice('sha256='.length), SECRET)).toBe(false);
    expect(isValidMetaSignature(raw, sign(raw, 'otro'), SECRET)).toBe(false);
    expect(isValidMetaSignature(`${raw} `, sign(raw), SECRET)).toBe(false);
  });

  it('el token de verificación es estable, depende del secreto y no lo revela', () => {
    const token = deriveMetaWebhookVerifyToken(SECRET);
    expect(token).toMatch(/^[0-9a-f]{32}$/);
    expect(deriveMetaWebhookVerifyToken(SECRET)).toBe(token);
    expect(deriveMetaWebhookVerifyToken('otro')).not.toBe(token);
    expect(token).not.toContain(SECRET);
    expect(isValidMetaVerifyToken(token, SECRET)).toBe(true);
    expect(isValidMetaVerifyToken('x', SECRET)).toBe(false);
    expect(isValidMetaVerifyToken(null, SECRET)).toBe(false);
  });

  it('la URL de callback es la del portal', () => {
    expect(metaWebhookCallbackUrl()).toMatch(/\/api\/webhooks\/meta$/);
  });
});

describe('parseMetaWebhookEvents', () => {
  it('WhatsApp: texto y notas de voz; ni imágenes ni ecos de Coexistence', () => {
    expect(parseMetaWebhookEvents(whatsappText)).toEqual([
      { channel: 'whatsapp', externalId: 'pn_1', senderId: '34611111111', messageId: 'wamid.1', text: 'Hola', audioMediaId: null },
      { channel: 'whatsapp', externalId: 'pn_1', senderId: '34611111111', messageId: 'wamid.2', text: null, audioMediaId: 'media_9' },
    ]);
  });

  it('WhatsApp: un aviso de estado no es un mensaje', () => {
    expect(parseMetaWebhookEvents(whatsappStatus)).toEqual([]);
  });

  it('Messenger: todas las entradas y mensajes, sin lecturas, ecos ni adjuntos', () => {
    expect(parseMetaWebhookEvents(messengerBatch)).toEqual([
      { channel: 'messenger', externalId: 'page_1', senderId: 'psid_1', messageId: 'm_1', text: 'Hola' },
      { channel: 'messenger', externalId: 'page_2', senderId: 'psid_2', messageId: 'm_4', text: '¿Horario?' },
    ]);
  });

  it('Instagram: descarta lo que envía la propia cuenta aunque no venga marcado como eco', () => {
    expect(parseMetaWebhookEvents(instagramEcho)).toEqual([
      { channel: 'instagram', externalId: 'ig_1', senderId: 'igsid_1', messageId: 'i_1', text: 'Buenas' },
    ]);
  });

  it('cuerpos raros no lanzan', () => {
    for (const body of [null, 'x', 42, [], {}, { object: 'page' }, { object: 'page', entry: 'x' }, { object: 'user', entry: [{}] }]) {
      expect(parseMetaWebhookEvents(body)).toEqual([]);
    }
  });
});

describe('markMessageSeen', () => {
  beforeEach(() => resetSeenMessageIds());

  it('la segunda vez dentro de la hora es un duplicado; pasada la hora, no', () => {
    expect(markMessageSeen('m', 0)).toBe(true);
    expect(markMessageSeen('m', 1000)).toBe(false);
    expect(markMessageSeen('m', 60 * 60 * 1000 + 1)).toBe(true);
  });

  it('sin id no se puede deduplicar: siempre pasa', () => {
    expect(markMessageSeen(null)).toBe(true);
    expect(markMessageSeen(null)).toBe(true);
  });
});

describe('processMetaInboundEvent', () => {
  const waText: MetaInboundEvent = {
    channel: 'whatsapp',
    externalId: 'pn_1',
    senderId: '34611111111',
    messageId: 'wamid.1',
    text: 'Hola',
    audioMediaId: null,
  };
  const msg: MetaInboundEvent = { channel: 'messenger', externalId: 'page_1', senderId: 'psid_1', messageId: 'm_1', text: 'Hola' };

  beforeEach(() => {
    resetSeenMessageIds();
    mockState.recall.mockReset().mockResolvedValue({ handled: false, reason: 'no_subscription' });
    mockState.reply.mockReset().mockResolvedValue({
      kind: 'reply',
      conversationId: 'c_1',
      reply: '¡Hola! ¿En qué te puedo ayudar?',
      escalate: false,
      escalateReason: null,
    });
    mockState.send.mockReset().mockResolvedValue({ ok: true, messageId: 'out_1' });
    mockState.logError.mockReset();
  });

  it('WhatsApp: pregunta primero a recall y, si no es suyo, contesta el chatbot y lo envía', async () => {
    expect(await processMetaInboundEvent(prisma, waText)).toEqual({ status: 'sent', messageId: 'out_1' });
    expect(mockState.recall).toHaveBeenCalledWith(prisma, { phoneNumberId: 'pn_1', from: '34611111111', text: 'Hola' });
    expect(mockState.reply).toHaveBeenCalledWith(prisma, {
      channel: 'whatsapp',
      externalId: 'pn_1',
      senderId: '34611111111',
      text: 'Hola',
    });
    expect(mockState.send).toHaveBeenCalledWith(prisma, {
      channel: 'whatsapp',
      externalId: 'pn_1',
      recipientId: '34611111111',
      text: '¡Hola! ¿En qué te puedo ayudar?',
    });
    expect(mockState.recall.mock.invocationCallOrder[0]).toBeLessThan(mockState.reply.mock.invocationCallOrder[0]);
  });

  it('WhatsApp: si recall se lo queda, el chatbot no contesta', async () => {
    mockState.recall.mockResolvedValue({ handled: true, outcome: {} });
    expect(await processMetaInboundEvent(prisma, waText)).toEqual({ status: 'recall' });
    expect(mockState.reply).not.toHaveBeenCalled();
    expect(mockState.send).not.toHaveBeenCalled();
  });

  it('WhatsApp: la nota de voz llega a recall; si no es del dueño, no la contesta nadie', async () => {
    const audio: MetaInboundEvent = { ...waText, messageId: 'wamid.2', text: null, audioMediaId: 'media_9' };
    expect(await processMetaInboundEvent(prisma, audio)).toEqual({ status: 'ignored', reason: 'audio_not_for_recall' });
    expect(mockState.recall).toHaveBeenCalledWith(prisma, { phoneNumberId: 'pn_1', from: '34611111111', audioMediaId: 'media_9' });
    expect(mockState.reply).not.toHaveBeenCalled();
  });

  it('Messenger: no pasa por recall', async () => {
    expect(await processMetaInboundEvent(prisma, msg)).toEqual({ status: 'sent', messageId: 'out_1' });
    expect(mockState.recall).not.toHaveBeenCalled();
    expect(mockState.send).toHaveBeenCalledWith(prisma, {
      channel: 'messenger',
      externalId: 'page_1',
      recipientId: 'psid_1',
      text: '¡Hola! ¿En qué te puedo ayudar?',
    });
  });

  it('el mismo mensaje dos veces se contesta una', async () => {
    await processMetaInboundEvent(prisma, msg);
    expect(await processMetaInboundEvent(prisma, msg)).toEqual({ status: 'duplicate' });
    expect(mockState.reply).toHaveBeenCalledTimes(1);
  });

  it('traspaso a humano o tope del mes: no se envía nada', async () => {
    for (const kind of ['human_handoff', 'monthly_cap_reached'] as const) {
      resetSeenMessageIds();
      mockState.reply.mockResolvedValue({ kind, conversationId: 'c_1' });
      expect(await processMetaInboundEvent(prisma, msg)).toEqual({ status: 'no_reply', reason: kind });
    }
    expect(mockState.send).not.toHaveBeenCalled();
    expect(mockState.logError).not.toHaveBeenCalled();
  });

  it('un fallo de la IA se registra y no se envía nada', async () => {
    mockState.reply.mockResolvedValue({ kind: 'failed', conversationId: 'c_1', error: 'timeout' });
    expect(await processMetaInboundEvent(prisma, msg)).toEqual({ status: 'no_reply', reason: 'failed' });
    expect(mockState.logError).toHaveBeenCalledWith('meta_webhook.reply_failed', expect.any(Error), expect.any(Object), 'warn');
    expect(mockState.send).not.toHaveBeenCalled();
  });

  it('nunca lanza', async () => {
    mockState.reply.mockRejectedValue(new Error('boom'));
    expect(await processMetaInboundEvent(prisma, msg)).toEqual({ status: 'ignored', reason: 'exception' });
    expect(mockState.logError).toHaveBeenCalledWith('meta_webhook.process_failed', expect.any(Error), expect.any(Object), 'warn');
  });
});
