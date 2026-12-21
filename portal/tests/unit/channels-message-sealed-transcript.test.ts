// =============================================================================
// Las cinco rutas /message que usa n8n, con la conversación cifrada
// (18/12/2026). Leen el historial y lo reescriben entero: si lo tomaran por
// vacío, el mensaje siguiente lo borraría.
// =============================================================================

import type { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ find: vi.fn(), update: vi.fn(), create: vi.fn() }));
const connection = { id: 'x', clientId: 'c1', clientProductId: null, tenantId: null, status: 'active' };

vi.mock('@/lib/prisma', () => ({
  isDatabaseConfigured: true,
  prisma: {
    chatWebEmbed: { findUnique: async () => connection },
    metaChannelConnection: { findFirst: async () => connection, findUnique: async () => connection },
    telegramConnection: { findUnique: async () => connection },
    chatbotConversation: { findUnique: m.find, findFirst: m.find, update: m.update, create: m.create },
  },
}));
vi.mock('@/lib/client-product-access', () => ({ resolveChatbotForChannel: async () => null }));
vi.mock('@/lib/prospecting-replies', () => ({ markProspectReplied: async () => undefined }));

import { POST as instagram } from '@/app/api/internal/channels/instagram/message/route';
import { POST as messenger } from '@/app/api/internal/channels/messenger/message/route';
import { POST as telegram } from '@/app/api/internal/channels/telegram/message/route';
import { POST as web } from '@/app/api/internal/channels/web/message/route';
import { POST as whatsapp } from '@/app/api/internal/channels/whatsapp/message/route';
import { sealJson, isSealed, openJson } from '@/lib/personal-text-crypto';

// Estos tests cifran: la configuración de vitest guarda en claro por defecto.
beforeEach(() => vi.stubEnv('PERSONAL_TEXT_ENCRYPTION_WRITES', 'on'));

const TURNS = [{ role: 'user', content: 'Me duele una muela', at: 'x' }];
const CASES = [
  ['instagram', instagram, { igUserId: 'i', senderId: 's' }],
  ['messenger', messenger, { pageId: 'p', senderId: 's' }],
  ['telegram', telegram, { connectionId: '33333333-3333-4333-8333-333333333333', chatId: '1' }],
  ['web', web, { publicToken: 't', sessionId: 's1' }],
  ['whatsapp', whatsapp, { phoneNumberId: 'n', from: '34600' }],
] as const;

const request = (ids: object) =>
  ({
    json: async () => ({ ...ids, role: 'user', content: 'Hola' }),
    headers: { get: (h: string) => (h.toLowerCase() === 'x-kairikos-internal-key' ? 'clave' : null) },
  }) as unknown as NextRequest;

beforeEach(() => {
  vi.stubEnv('PORTAL_API_KEY', 'clave');
  vi.stubEnv('PERSONAL_TEXT_ENCRYPTION_KEY', 'a1'.repeat(32));
  m.create.mockReset();
  m.update.mockReset().mockResolvedValue({ id: 'conv' });
  m.find.mockReset().mockResolvedValue({ id: 'conv', startedAt: new Date(), duration: 0, outcome: null, transcript: sealJson(TURNS) });
});
afterEach(() => vi.unstubAllEnvs());

describe.each(CASES)('/message de %s con la conversación cifrada', (_name, post, ids) => {
  it('añade el turno sin perder los anteriores', async () => {
    expect((await post(request(ids))).status).toBe(200);
    const raw = m.update.mock.calls[0][0].data.transcript;
    expect(isSealed(raw)).toBe(true);
    const transcript = openJson(raw) as unknown[];
    expect(transcript).toHaveLength(2);
    expect(transcript[0]).toEqual(TURNS[0]);
  });

  it('si no se puede leer, falla sin escribir', async () => {
    vi.stubEnv('PERSONAL_TEXT_ENCRYPTION_KEY', '');
    await expect(post(request(ids))).rejects.toThrow('unreadable_personal_text');
    expect(m.update).not.toHaveBeenCalled();
    expect(m.create).not.toHaveBeenCalled();
  });
});
