// =============================================================================
// WP-25 follow-up — listConversations()/getConversation()/getBilling() must
// query Prisma directly when the DB is configured and the session resolves
// to a real database client, instead of relying exclusively on
// portalFetch(...), which is gated on
// `isBackendConfigured = Boolean(PORTAL_API_BASE_URL)`. That gate is false
// on Vercel production (see the KAIA-11955 comment on buildApiUrl() in
// portal-data.ts), so every real customer with a working NextAuth session
// and a real ChatbotClientUser row was silently served the Acme mock
// fixtures (MOCK_CONVERSATIONS / MOCK_BILLING) instead of their own data —
// the same bug class getOnboarding() had (see
// portal-onboarding-prisma.test.ts).
//
// Mirrors that file's mocking conventions, plus a mock of
// getBillingForClient() from stripe-billing.ts for the getBilling() cases.
// =============================================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const conversationFindMany = vi.fn();
const conversationFindFirst = vi.fn();
const chatbotClientFindUnique = vi.fn();
const resolveClientFromSession = vi.fn();
const getBillingForClient = vi.fn();
const fetchMock = vi.fn();

vi.mock('@/lib/prisma', () => ({
  prisma: {
    chatbotConversation: {
      findMany: (...args: unknown[]) => conversationFindMany(...args),
      findFirst: (...args: unknown[]) => conversationFindFirst(...args),
    },
    chatbotClient: {
      findUnique: (...args: unknown[]) => chatbotClientFindUnique(...args),
    },
  },
  isDatabaseConfigured: true,
}));

vi.mock('@/lib/portal-session', () => ({
  resolveClientFromSession: (...args: unknown[]) => resolveClientFromSession(...args),
}));

vi.mock('@/lib/stripe-billing', () => ({
  getBillingForClient: (...args: unknown[]) => getBillingForClient(...args),
}));

vi.mock('@/lib/supabase', () => ({
  isBackendConfigured: false,
  PORTAL_API_BASE_URL: '',
  SUPABASE_ANON_KEY: 'anon-test',
}));

vi.stubGlobal('fetch', fetchMock);

import { getBilling, getConversation, listConversations, MOCK_BILLING_EXPORT, MOCK_CONVERSATIONS } from '@/lib/portal-data';
import { sealJson, UNREADABLE_TEXT } from '@/lib/personal-text-crypto';

// Estos tests cifran: la configuración de vitest guarda en claro por defecto.
beforeEach(() => vi.stubEnv('PERSONAL_TEXT_ENCRYPTION_WRITES', 'on'));

function resetAll() {
  conversationFindMany.mockReset();
  conversationFindFirst.mockReset();
  chatbotClientFindUnique.mockReset();
  resolveClientFromSession.mockReset();
  getBillingForClient.mockReset();
  fetchMock.mockReset();
}

describe('listConversations (WP-25 follow-up, prisma read when DB configured + real session)', () => {
  beforeEach(resetAll);
  afterEach(resetAll);

  it('queries ChatbotConversation for the resolved database client, not the mock', async () => {
    resolveClientFromSession.mockResolvedValueOnce({
      clientId: 'client-real-1',
      email: 'owner@realclient.example.com',
      source: 'database',
    });
    conversationFindMany.mockResolvedValueOnce([
      {
        id: 'cnv-1',
        startedAt: new Date('2026-08-10T09:00:00.000Z'),
        duration: 90,
        outcome: 'resolved',
        externalSessionId: 'whatsapp-34600111222-1755000000000',
      },
    ]);

    const result = await listConversations('any-token');

    expect(conversationFindMany).toHaveBeenCalledTimes(1);
    const arg = conversationFindMany.mock.calls[0][0] as { where: { clientId: string } };
    expect(arg.where).toEqual({ clientId: 'client-real-1' });
    expect(result).toEqual([
      {
        id: 'cnv-1',
        startedAt: '2026-08-10T09:00:00.000Z',
        durationSeconds: 90,
        outcome: 'resolved',
        channel: 'whatsapp',
      },
    ]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ['whatsapp-34600111222-1755000000000', 'whatsapp'],
    ['instagram-17800000000-1755000000000', 'instagram'],
    ['telegram-987654321-1755000000000', 'telegram'],
    ['messenger-123456789-1755000000000', 'messenger'],
    ['a1b2c3d4-widget-session-id', 'web'],
    [null, 'other'],
  ])('infers channel %s -> %s from externalSessionId when the row has no channel value (pre-Fase-1.5 rows)', async (externalSessionId, expectedChannel) => {
    resolveClientFromSession.mockResolvedValueOnce({
      clientId: 'client-real-1',
      email: 'owner@realclient.example.com',
      source: 'database',
    });
    conversationFindMany.mockResolvedValueOnce([
      { id: 'cnv-1', startedAt: new Date('2026-08-10T09:00:00.000Z'), duration: 0, outcome: null, externalSessionId },
    ]);

    const result = await listConversations('any-token');
    expect(result[0].channel).toBe(expectedChannel);
  });

  // 09/12/2026 — el motor guarda channel = 'messenger'; el listado lo
  // ignoraba y lo enseñaba como «Otro». Ahora la columna manda.
  it('uses the stored channel column when present (Messenger no longer shows as "Otro")', async () => {
    resolveClientFromSession.mockResolvedValueOnce({
      clientId: 'client-real-1',
      email: 'owner@realclient.example.com',
      source: 'database',
    });
    conversationFindMany.mockResolvedValueOnce([
      {
        id: 'cnv-1',
        startedAt: new Date('2026-08-10T09:00:00.000Z'),
        duration: 0,
        outcome: null,
        externalSessionId: 'messenger-123456789-1755000000000',
        channel: 'messenger',
      },
    ]);

    const result = await listConversations('any-token');
    expect(result[0].channel).toBe('messenger');
    const arg = conversationFindMany.mock.calls[0][0] as { select: Record<string, boolean> };
    expect(arg.select.channel).toBe(true);
  });

  it('returns [] (not the mock) when the real client has no conversations yet', async () => {
    resolveClientFromSession.mockResolvedValueOnce({
      clientId: 'client-fresh',
      email: 'fresh@realclient.example.com',
      source: 'database',
    });
    conversationFindMany.mockResolvedValueOnce([]);

    const result = await listConversations('any-token');
    expect(result).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('falls back to legacy portalFetch/mock when resolveClientFromSession returns null', async () => {
    resolveClientFromSession.mockResolvedValueOnce(null);
    const result = await listConversations('any-token');
    expect(conversationFindMany).not.toHaveBeenCalled();
    expect(result).toBe(MOCK_CONVERSATIONS);
  });

  it('falls back to legacy portalFetch/mock when the resolved session is mock_dev', async () => {
    resolveClientFromSession.mockResolvedValueOnce({
      clientId: 'mock-client',
      email: 'dev@example.com',
      source: 'mock_dev',
    });
    const result = await listConversations('dev-mock');
    expect(conversationFindMany).not.toHaveBeenCalled();
    expect(result).toBe(MOCK_CONVERSATIONS);
  });

  it('falls back to legacy portalFetch/mock when Prisma throws', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    resolveClientFromSession.mockResolvedValueOnce({
      clientId: 'client-real-2',
      email: 'owner2@realclient.example.com',
      source: 'database',
    });
    conversationFindMany.mockRejectedValueOnce(new Error('connection terminated'));

    const result = await listConversations('any-token');
    expect(result).toBe(MOCK_CONVERSATIONS);
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining('[listConversations]'),
      expect.any(Error),
    );
    errorSpy.mockRestore();
  });
});

describe('getConversation (WP-25 follow-up, prisma read when DB configured + real session)', () => {
  beforeEach(resetAll);
  afterEach(resetAll);

  it('queries the resolved client scoped conversation and maps the transcript (real shape: a bare array, not {messages, channel})', async () => {
    // Regression test — found 2026-08-21 via manual QA. Every channel's
    // internal /message route (src/app/api/internal/channels/*/message/
    // route.ts) has only ever written `transcript` as a bare array of
    // turns, never the {messages: [...], channel} object shape this
    // function used to assume. That object shape was never real — every
    // one of the 12 rows in the dev DB is the bare-array shape.
    resolveClientFromSession.mockResolvedValueOnce({
      clientId: 'client-real-1',
      email: 'owner@realclient.example.com',
      source: 'database',
    });
    conversationFindFirst.mockResolvedValueOnce({
      id: 'cnv-1',
      startedAt: new Date('2026-08-10T09:00:00.000Z'),
      duration: 30,
      outcome: 'escalated',
      externalSessionId: 'whatsapp-34600111222-1755000000000',
      transcript: [{ id: 'm1', role: 'user', content: 'Hola', at: '2026-08-10T09:00:01.000Z' }],
    });

    const result = await getConversation('any-token', 'cnv-1');

    expect(conversationFindFirst).toHaveBeenCalledTimes(1);
    const arg = conversationFindFirst.mock.calls[0][0] as { where: { id: string; clientId: string } };
    expect(arg.where).toEqual({ id: 'cnv-1', clientId: 'client-real-1' });
    expect(result).toEqual({
      id: 'cnv-1',
      startedAt: '2026-08-10T09:00:00.000Z',
      endedAt: '2026-08-10T09:00:30.000Z',
      outcome: 'escalated',
      channel: 'whatsapp',
      messages: [{ id: 'm1', role: 'user', content: 'Hola', at: '2026-08-10T09:00:01.000Z' }],
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('fills in a missing `at` per-message timestamp with startedAt, and defaults role to user', async () => {
    resolveClientFromSession.mockResolvedValueOnce({
      clientId: 'client-real-1',
      email: 'owner@realclient.example.com',
      source: 'database',
    });
    conversationFindFirst.mockResolvedValueOnce({
      id: 'cnv-2',
      startedAt: new Date('2026-08-10T09:00:00.000Z'),
      duration: 0,
      outcome: null,
      externalSessionId: null,
      transcript: [{ role: 'user', content: '¿Tenéis hueco el viernes a las 18h?' }, { content: 'Sí, tenemos hueco.' }],
    });

    const result = await getConversation('any-token', 'cnv-2');
    expect(result?.channel).toBe('other');
    expect(result?.messages).toEqual([
      { id: 'm0', role: 'user', content: '¿Tenéis hueco el viernes a las 18h?', at: '2026-08-10T09:00:00.000Z' },
      { id: 'm1', role: 'user', content: 'Sí, tenemos hueco.', at: '2026-08-10T09:00:00.000Z' },
    ]);
  });

  it('returns an empty messages array (not a crash) when transcript is null', async () => {
    resolveClientFromSession.mockResolvedValueOnce({
      clientId: 'client-real-1',
      email: 'owner@realclient.example.com',
      source: 'database',
    });
    conversationFindFirst.mockResolvedValueOnce({
      id: 'cnv-3',
      startedAt: new Date('2026-08-10T09:00:00.000Z'),
      duration: 0,
      outcome: null,
      externalSessionId: null,
      transcript: null,
    });

    const result = await getConversation('any-token', 'cnv-3');
    expect(result?.messages).toEqual([]);
  });

  it('returns null (not the mock) when the real client has no conversation with that id', async () => {
    resolveClientFromSession.mockResolvedValueOnce({
      clientId: 'client-real-1',
      email: 'owner@realclient.example.com',
      source: 'database',
    });
    conversationFindFirst.mockResolvedValueOnce(null);

    const result = await getConversation('any-token', 'does-not-exist');
    expect(result).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('falls back to legacy portalFetch/mock when resolveClientFromSession returns null', async () => {
    resolveClientFromSession.mockResolvedValueOnce(null);
    const result = await getConversation('any-token', MOCK_CONVERSATIONS[0].id);
    expect(conversationFindFirst).not.toHaveBeenCalled();
    expect(result?.id).toBe(MOCK_CONVERSATIONS[0].id);
  });

  it('falls back to legacy portalFetch/mock when Prisma throws', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    resolveClientFromSession.mockResolvedValueOnce({
      clientId: 'client-real-1',
      email: 'owner@realclient.example.com',
      source: 'database',
    });
    conversationFindFirst.mockRejectedValueOnce(new Error('connection terminated'));

    const result = await getConversation('any-token', MOCK_CONVERSATIONS[0].id);
    expect(result?.id).toBe(MOCK_CONVERSATIONS[0].id);
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining('[getConversation]'),
      expect.any(Error),
    );
    errorSpy.mockRestore();
  });
});

describe('getBilling (WP-25 follow-up, prisma read when DB configured + real session)', () => {
  beforeEach(resetAll);
  afterEach(resetAll);

  it('projects ChatbotClient.tier + getBillingForClient() for the resolved database client, not the mock', async () => {
    resolveClientFromSession.mockResolvedValueOnce({
      clientId: 'client-real-1',
      email: 'owner@realclient.example.com',
      source: 'database',
    });
    chatbotClientFindUnique.mockResolvedValueOnce({ tier: 'premium' });
    getBillingForClient.mockResolvedValueOnce({
      tenantId: null,
      customer: { stripeCustomerId: 'cus_real_1', portalUrl: 'https://billing.stripe.com/p/session/cus_real_1' },
      subscriptions: [],
      oneTimePurchases: [],
      upcomingInvoice: { amountDueCents: 49900, currency: 'eur', dueAt: '2026-09-01T00:00:00.000Z' },
      recentInvoices: [],
    });

    const result = await getBilling('any-token');

    expect(getBillingForClient).toHaveBeenCalledWith('client-real-1');
    expect(result).toEqual({
      tier: 'premium',
      tierLabel: expect.any(String),
      monthlyFeeCents: expect.any(Number),
      currency: 'EUR',
      nextInvoiceDate: '2026-09-01T00:00:00.000Z',
      nextInvoiceAmountCents: 49900,
      stripeCustomerPortalUrl: 'https://billing.stripe.com/p/session/cus_real_1',
      stripeCustomerId: 'cus_real_1',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('falls back to legacy portalFetch/mock when resolveClientFromSession returns null', async () => {
    resolveClientFromSession.mockResolvedValueOnce(null);
    const result = await getBilling('any-token');
    expect(getBillingForClient).not.toHaveBeenCalled();
    expect(result).toBe(MOCK_BILLING_EXPORT);
  });

  it('falls back to legacy portalFetch/mock when the resolved session is mock_dev', async () => {
    resolveClientFromSession.mockResolvedValueOnce({
      clientId: 'mock-client',
      email: 'dev@example.com',
      source: 'mock_dev',
    });
    const result = await getBilling('dev-mock');
    expect(getBillingForClient).not.toHaveBeenCalled();
    expect(result).toBe(MOCK_BILLING_EXPORT);
  });

  it('falls back to legacy portalFetch/mock when getBillingForClient returns null', async () => {
    resolveClientFromSession.mockResolvedValueOnce({
      clientId: 'client-real-1',
      email: 'owner@realclient.example.com',
      source: 'database',
    });
    chatbotClientFindUnique.mockResolvedValueOnce({ tier: 'pro' });
    getBillingForClient.mockResolvedValueOnce(null);

    const result = await getBilling('any-token');
    expect(result).toBe(MOCK_BILLING_EXPORT);
  });

  it('falls back to legacy portalFetch/mock when Prisma throws', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    resolveClientFromSession.mockResolvedValueOnce({
      clientId: 'client-real-1',
      email: 'owner@realclient.example.com',
      source: 'database',
    });
    chatbotClientFindUnique.mockRejectedValueOnce(new Error('connection terminated'));

    const result = await getBilling('any-token');
    expect(result).toBe(MOCK_BILLING_EXPORT);
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining('[getBilling]'),
      expect.any(Error),
    );
    errorSpy.mockRestore();
  });

  it('falls back to starter tier when ChatbotClient.tier has an unrecognized value', async () => {
    resolveClientFromSession.mockResolvedValueOnce({
      clientId: 'client-real-1',
      email: 'owner@realclient.example.com',
      source: 'database',
    });
    chatbotClientFindUnique.mockResolvedValueOnce({ tier: 'legacy-unknown-tier' });
    getBillingForClient.mockResolvedValueOnce({
      tenantId: null,
      customer: { stripeCustomerId: null, portalUrl: null },
      subscriptions: [],
      oneTimePurchases: [],
      upcomingInvoice: null,
      recentInvoices: [],
    });

    const result = await getBilling('any-token');
    expect(result.tier).toBe('starter');
  });
});

describe('getConversation — conversación cifrada', () => {
  beforeEach(() => {
    resetAll();
    vi.stubEnv('PERSONAL_TEXT_ENCRYPTION_KEY', 'a1'.repeat(32));
    resolveClientFromSession.mockResolvedValueOnce({ clientId: 'client-real-1', email: 'a@b.example', source: 'database' });
    conversationFindFirst.mockResolvedValueOnce({
      id: 'cnv-1',
      startedAt: new Date('2026-08-10T09:00:00.000Z'),
      duration: 30,
      outcome: null,
      externalSessionId: 'whatsapp-34600111222-1755000000000',
      transcript: sealJson([{ role: 'user', content: 'Hola', at: '2026-08-10T09:00:01.000Z' }]),
    });
  });
  afterEach(() => vi.unstubAllEnvs());

  it('se lee', async () => {
    expect((await getConversation('t', 'cnv-1'))?.messages.map((m) => m.content)).toEqual(['Hola']);
  });

  it('si no se puede leer lo dice, y nunca enseña la conversación de muestra', async () => {
    vi.stubEnv('PERSONAL_TEXT_ENCRYPTION_KEY', '');
    const result = await getConversation('t', 'cnv-1');
    expect(result?.id).toBe('cnv-1');
    expect(result?.messages.map((m) => m.content)).toEqual([UNREADABLE_TEXT]);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
