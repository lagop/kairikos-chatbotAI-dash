// =============================================================================
// WP-22b — unit tests for src/lib/review-request-campaign.ts.
//
// Covers: the review-gating policy invariant (every recipient gets the
// identical email — no branch anywhere on a satisfaction/experience
// field, because the code has no such field to branch on), recipient
// dedup, the review-URL cache-on-first-use behavior, per-request status
// bookkeeping, and retryFailedRequests only ever touching 'failed' rows.
//
// Resend itself is loaded via a dynamic `(0, eval)('require')` (see the
// file's own header comment — deliberate, to dodge Edge/webpack bundling
// of the SDK) rather than a static import, so these tests exercise
// sendReviewRequestEmail's REAL no-RESEND_API_KEY branch (a real,
// dev-environment code path) rather than mocking the Resend client
// itself — the orchestration logic in createCampaignWithRequests /
// retryFailedRequests is what's under test here, not Resend's wire
// format.
// =============================================================================

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const mockState = vi.hoisted(() => ({
  getValidAccessToken: vi.fn(),
  fetchLocationReviewUrl: vi.fn(),
  connectionUpdate: vi.fn(),
  campaignCreate: vi.fn(),
  requestCreateMany: vi.fn(),
  requestUpdate: vi.fn(),
  requestUpdateMany: vi.fn(),
  requestFindMany: vi.fn(),
  requestFindUnique: vi.fn(),
  requestCount: vi.fn(),
  optOutFindMany: vi.fn(),
  optOutUpsert: vi.fn(),
  queryRaw: vi.fn(),
  logError: vi.fn(),
  sendTemplate: vi.fn(),
}));

vi.mock('@/lib/google-business', () => ({
  getValidAccessToken: (...args: unknown[]) => mockState.getValidAccessToken(...args),
  fetchLocationReviewUrl: (...args: unknown[]) => mockState.fetchLocationReviewUrl(...args),
}));

vi.mock('@/lib/prisma', () => {
  const prisma = {
    googleBusinessConnection: { update: (...args: unknown[]) => mockState.connectionUpdate(...args) },
    reviewRequestCampaign: { create: (...args: unknown[]) => mockState.campaignCreate(...args) },
    reviewRequest: {
      createMany: (...args: unknown[]) => mockState.requestCreateMany(...args),
      update: (...args: unknown[]) => mockState.requestUpdate(...args),
      updateMany: (...args: unknown[]) => mockState.requestUpdateMany(...args),
      findMany: (...args: unknown[]) => mockState.requestFindMany(...args),
      findUnique: (...args: unknown[]) => mockState.requestFindUnique(...args),
      count: (...args: unknown[]) => mockState.requestCount(...args),
    },
    reviewRequestOptOut: {
      findMany: (...args: unknown[]) => mockState.optOutFindMany(...args),
      upsert: (...args: unknown[]) => mockState.optOutUpsert(...args),
    },
    $queryRaw: (...args: unknown[]) => mockState.queryRaw(...args),
    $transaction: async (fn: (tx: unknown) => unknown) => fn(prisma),
  };
  return { prisma };
});

vi.mock('@/lib/whatsapp-api', () => ({
  sendTemplate: (...args: unknown[]) => mockState.sendTemplate(...args),
}));

vi.mock('@/lib/observability', () => ({
  logError: (...args: unknown[]) => mockState.logError(...args),
}));

import { prisma as mockedPrisma } from '@/lib/prisma';
import {
  buildReviewRequestEmail,
  containsUrl,
  safeRecipientName,
  optOutByReviewToken,
  MAX_REQUESTS_PER_DAY,
  MAX_REQUESTS_PER_MONTH,
  sendReviewRequestEmail,
  createCampaignWithRequests,
  retryFailedRequests,
  isConsentBasis,
  isAddressable,
  dispatchReviewRequest,
  REVIEW_TEMPLATE,
} from '@/lib/review-request-campaign';

function baseConnection(overrides: Record<string, unknown> = {}) {
  return {
    id: 'conn_1',
    clientId: 'client_1',
    tenantId: 'tenant_1',
    googleAccountId: 'accounts/123',
    locationId: 'locations/456',
    reviewUrl: 'https://search.google.com/local/writereview?placeid=abc',
    status: 'active',
    refreshTokenCiphertext: Buffer.from('ct'),
    refreshTokenIv: Buffer.from('iv'),
    refreshTokenTag: Buffer.from('tag'),
    ...overrides,
  } as never;
}

/** Las filas que se reservaron, en orden. */
function createdRequests(): Record<string, unknown>[] {
  return mockState.requestCreateMany.mock.calls.flatMap((c) => c[0].data);
}

beforeEach(() => {
  mockState.getValidAccessToken.mockReset();
  mockState.fetchLocationReviewUrl.mockReset();
  mockState.connectionUpdate.mockReset().mockResolvedValue({});
  mockState.campaignCreate.mockReset().mockResolvedValue({ id: 'campaign_1' });
  mockState.requestCreateMany.mockReset().mockResolvedValue({ count: 0 });
  mockState.requestUpdate.mockReset().mockResolvedValue({});
  mockState.requestUpdateMany.mockReset().mockResolvedValue({ count: 1 });
  mockState.requestFindMany.mockReset().mockResolvedValue([]);
  mockState.requestFindUnique.mockReset().mockResolvedValue(null);
  mockState.requestCount.mockReset().mockResolvedValue(0);
  mockState.optOutFindMany.mockReset().mockResolvedValue([]);
  mockState.optOutUpsert.mockReset().mockResolvedValue({});
  mockState.queryRaw.mockReset().mockResolvedValue([]);
  mockState.logError.mockReset();
  delete process.env.RESEND_API_KEY;
});

afterEach(() => {
  delete process.env.RESEND_API_KEY;
});

describe('isConsentBasis', () => {
  it('accepts the two known bases and rejects anything else', () => {
    expect(isConsentBasis('customer_relationship')).toBe(true);
    expect(isConsentBasis('explicit_consent')).toBe(true);
    expect(isConsentBasis('marketing_list')).toBe(false);
  });
});

describe('buildReviewRequestEmail — review-gating policy', () => {
  it('renders the identical template shape regardless of recipient — no experience/satisfaction field exists to branch on', () => {
    const a = buildReviewRequestEmail({ recipientName: 'Ana', businessName: 'Clínica Orly', trackingUrl: 'https://portal.test/r/1' });
    const b = buildReviewRequestEmail({ recipientName: 'Carlos', businessName: 'Clínica Orly', trackingUrl: 'https://portal.test/r/2' });
    // Same subject and structure for every recipient — only the name and link vary.
    expect(a.subject).toBe(b.subject);
    expect(a.html).toContain('Dejar una reseña');
    expect(b.html).toContain('Dejar una reseña');
  });

  it('falls back to a generic greeting when no recipient name is given', () => {
    const result = buildReviewRequestEmail({ recipientName: null, businessName: 'X', trackingUrl: 'https://portal.test/r/1' });
    expect(result.text.startsWith('Hola,')).toBe(true);
  });
});

describe('sendReviewRequestEmail — guards (no Resend call)', () => {
  it('skips with no_recipient for an invalid address', async () => {
    const result = await sendReviewRequestEmail({ to: 'not-an-email', recipientName: null, businessName: 'X', trackingUrl: 'https://x' });
    expect(result).toEqual({ ok: true, skipped: true, messageId: null, reason: 'no_recipient' });
  });

  it('skips with no_api_key when RESEND_API_KEY is unset (the dev-environment default)', async () => {
    const result = await sendReviewRequestEmail({ to: 'ana@example.com', recipientName: 'Ana', businessName: 'X', trackingUrl: 'https://x' });
    expect(result).toEqual({ ok: true, skipped: true, messageId: null, reason: 'no_api_key' });
  });
});

describe('createCampaignWithRequests', () => {
  it('returns no_recipients when the recipient list is empty after dedup', async () => {
    const result = await createCampaignWithRequests({
      connection: baseConnection(),
      businessName: 'X',
      campaignName: 'Test',
      consentBasis: 'customer_relationship',
      recipients: [],
    });
    expect(result).toEqual({ ok: false, error: 'no_recipients' });
    expect(mockState.campaignCreate).not.toHaveBeenCalled();
  });

  it('dedupes recipients case-insensitively before creating requests', async () => {
    await createCampaignWithRequests({
      connection: baseConnection(),
      businessName: 'X',
      campaignName: 'Test',
      consentBasis: 'customer_relationship',
      recipients: [{ recipient: 'Ana@Example.com' }, { recipient: 'ana@example.com' }, { recipient: 'carlos@example.com' }],
    });
    expect(createdRequests().map((r) => r.recipient)).toEqual(['ana@example.com', 'carlos@example.com']);
  });

  it('fetches and caches the review URL on the connection when not already set', async () => {
    mockState.getValidAccessToken.mockResolvedValueOnce('at_1');
    mockState.fetchLocationReviewUrl.mockResolvedValueOnce('https://search.google.com/local/writereview?placeid=xyz');
    await createCampaignWithRequests({
      connection: baseConnection({ reviewUrl: null }),
      businessName: 'X',
      campaignName: 'Test',
      consentBasis: 'customer_relationship',
      recipients: [{ recipient: 'ana@example.com' }],
    });
    expect(mockState.fetchLocationReviewUrl).toHaveBeenCalledWith('at_1', 'locations/456');
    expect(mockState.connectionUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: { reviewUrl: 'https://search.google.com/local/writereview?placeid=xyz' } }),
    );
  });

  it('returns no_review_url and creates no campaign when the review URL cannot be resolved', async () => {
    mockState.getValidAccessToken.mockResolvedValueOnce(null);
    const result = await createCampaignWithRequests({
      connection: baseConnection({ reviewUrl: null }),
      businessName: 'X',
      campaignName: 'Test',
      consentBasis: 'customer_relationship',
      recipients: [{ recipient: 'ana@example.com' }],
    });
    expect(result).toEqual({ ok: false, error: 'no_review_url' });
    expect(mockState.campaignCreate).not.toHaveBeenCalled();
  });

  it('creates one ReviewRequest per recipient and records the same consentBasis for every one (uniform treatment)', async () => {
    const result = await createCampaignWithRequests({
      connection: baseConnection(),
      businessName: 'X',
      campaignName: 'Test',
      consentBasis: 'explicit_consent',
      recipients: [{ recipient: 'ana@example.com' }, { recipient: 'carlos@example.com' }],
    });
    expect(result.ok).toBe(true);
    expect(createdRequests()).toHaveLength(2);
    for (const row of createdRequests()) {
      expect(row.consentBasis).toBe('explicit_consent');
      expect(row.channel).toBe('email');
    }
  });

  it('records every request as sent (with a skipped note) when RESEND_API_KEY is unset — the dev no-op path', async () => {
    const result = await createCampaignWithRequests({
      connection: baseConnection(),
      businessName: 'X',
      campaignName: 'Test',
      consentBasis: 'customer_relationship',
      recipients: [{ recipient: 'ana@example.com' }],
    });
    expect(result).toEqual({
      ok: true,
      campaignId: 'campaign_1',
      sent: 0,
      failed: 0,
      skipped: 1,
      skippedRecent: 0,
      skippedOptedOut: 0,
    });
    expect(mockState.requestUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'sent', sendError: 'skipped:no_api_key' }) }),
    );
  });
});

// 26/12/2026 — topes, bajas y nombres.
describe('límites de las campañas', () => {
  const send = (recipients: { recipient: string; name?: string }[], over: Record<string, unknown> = {}) =>
    createCampaignWithRequests({
      connection: baseConnection(),
      businessName: 'X',
      campaignName: 'Test',
      consentBasis: 'customer_relationship',
      recipients,
      ...over,
    });

  it('se salta a los que se dieron de baja y a los ya invitados, y dice cuántos', async () => {
    mockState.optOutFindMany.mockResolvedValue([{ recipient: 'baja@example.com' }]);
    mockState.requestFindMany.mockResolvedValue([{ recipient: 'reciente@example.com' }]);
    const result = await send([
      { recipient: 'baja@example.com' },
      { recipient: 'reciente@example.com' },
      { recipient: 'nuevo@example.com' },
    ]);
    expect(result).toMatchObject({ ok: true, skippedRecent: 1, skippedOptedOut: 1 });
    expect(createdRequests().map((r) => r.recipient)).toEqual(['nuevo@example.com']);
  });

  it('un envío fallido no cuenta como invitación reciente; uno pendiente sí', async () => {
    await send([{ recipient: 'ana@example.com' }]);
    const where = mockState.requestFindMany.mock.calls[0][0].where;
    expect(where.campaign).toEqual({ clientId: 'client_1' });
    expect(where.OR).toEqual([
      { sentAt: { gte: expect.any(Date) } },
      { status: 'pending', createdAt: { gte: expect.any(Date) } },
    ]);
    const days = (Date.now() - where.OR[0].sentAt.gte.getTime()) / 86_400_000;
    expect(days).toBeCloseTo(90, 1);
  });

  it('si no queda nadie a quien escribir, no crea la campaña', async () => {
    mockState.optOutFindMany.mockResolvedValue([{ recipient: 'baja@example.com' }]);
    expect(await send([{ recipient: 'baja@example.com' }])).toEqual({
      ok: false,
      error: 'all_recipients_skipped',
      skippedRecent: 0,
      skippedOptedOut: 1,
    });
    expect(mockState.campaignCreate).not.toHaveBeenCalled();
  });

  it('abuso: muchas campañas seguidas topan con el límite del día sin mandar nada', async () => {
    mockState.requestCount.mockResolvedValue(MAX_REQUESTS_PER_DAY - 1);
    const result = await send([{ recipient: 'a@example.com' }, { recipient: 'b@example.com' }]);
    expect(result).toEqual({ ok: false, error: 'daily_limit', limit: MAX_REQUESTS_PER_DAY, remaining: 1 });
    expect(mockState.requestCreateMany).not.toHaveBeenCalled();
    expect(mockState.requestUpdate).not.toHaveBeenCalled();
  });

  it('y con el del mes, contado por cliente', async () => {
    mockState.requestCount.mockResolvedValueOnce(0).mockResolvedValueOnce(MAX_REQUESTS_PER_MONTH);
    expect(await send([{ recipient: 'a@example.com' }])).toMatchObject({ ok: false, error: 'monthly_limit', remaining: 0 });
    for (const [args] of mockState.requestCount.mock.calls) expect(args.where.campaign).toEqual({ clientId: 'client_1' });
  });

  it('bloquea la ficha del cliente antes de contar: dos campañas a la vez no se cuelan', async () => {
    await send([{ recipient: 'a@example.com' }]);
    expect(String(mockState.queryRaw.mock.calls[0][0])).toContain('FOR NO KEY UPDATE');
    expect(mockState.queryRaw.mock.invocationCallOrder[0]).toBeLessThan(mockState.requestCount.mock.invocationCallOrder[0]);
  });

  it('cada correo lleva su propio testigo de baja, distinto del id del enlace', async () => {
    await send([{ recipient: 'a@example.com' }, { recipient: 'b@example.com' }]);
    const [a, b] = createdRequests();
    expect(a.unsubscribeToken).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(a.unsubscribeToken).not.toBe(b.unsubscribeToken);
    expect(a.unsubscribeToken).not.toBe(a.id);
  });

  it('el pie del correo lleva la baja, en texto y en html', () => {
    const mail = buildReviewRequestEmail({ recipientName: 'Ana', businessName: 'X', trackingUrl: 'https://p/r/1', unsubscribeUrl: 'https://p/baja/abc' });
    expect(mail.text).toContain('https://p/baja/abc');
    expect(mail.html).toContain('href="https://p/baja/abc"');
  });

  it('un nombre con un enlace no llega al correo', async () => {
    await send([{ recipient: 'a@example.com', name: 'Gana 500€ en www.timo.top' }]);
    expect(createdRequests()[0].recipientName).toBeNull();
    const mail = buildReviewRequestEmail({ recipientName: 'http://timo.top', businessName: 'X', trackingUrl: 'https://p/r/1' });
    expect(mail.text.startsWith('Hola,')).toBe(true);
  });
});

describe('containsUrl / safeRecipientName', () => {
  it.each(['http://x', 'HTTPS://x.es', 'www.timo.ru', 'gana en timo.com ya', 'timo.top/abc', '//evil'])('%s es un enlace', (v) => {
    expect(containsUrl(v)).toBe(true);
  });
  it.each(['Ana García', 'Mª Carmen', 'Ma.Carmen', 'J.Pérez', 'Dr. López', "O'Neill", 'Construcciones S.L.'])('%s es un nombre', (v) => {
    expect(containsUrl(v)).toBe(false);
    expect(safeRecipientName(v)).toBe(v);
  });
  it('quita saltos de línea y rechaza los larguísimos', () => {
    expect(safeRecipientName('Ana\n\nGarcía')).toBe('Ana García');
    expect(safeRecipientName('a'.repeat(81))).toBeNull();
  });
});

describe('optOutByReviewToken', () => {
  const TOKEN = 'a'.repeat(32);
  it('apunta la baja para el negocio de esa invitación', async () => {
    mockState.requestFindUnique.mockResolvedValue({ recipient: 'ana@example.com', campaign: { clientId: 'client_9' } });
    expect(await optOutByReviewToken(mockedPrisma as never, TOKEN)).toEqual({ ok: true });
    expect(mockState.optOutUpsert.mock.calls[0][0].create).toEqual({ clientId: 'client_9', recipient: 'ana@example.com' });
  });
  it('un testigo desconocido o mal formado no escribe nada', async () => {
    expect(await optOutByReviewToken(mockedPrisma as never, TOKEN)).toEqual({ ok: false });
    expect(await optOutByReviewToken(mockedPrisma as never, "' OR 1=1")).toEqual({ ok: false });
    expect(mockState.requestFindUnique).toHaveBeenCalledTimes(1);
    expect(mockState.optOutUpsert).not.toHaveBeenCalled();
  });
});

describe('retryFailedRequests', () => {
  const CAMPAIGN = { id: 'campaign_1', clientId: 'client_1' };

  it('no reintenta a quien se dio de baja después del fallo', async () => {
    mockState.requestFindMany.mockResolvedValueOnce([{ id: 'r1', recipient: 'ana@example.com', recipientName: null }]);
    mockState.optOutFindMany.mockResolvedValue([{ recipient: 'ana@example.com' }]);
    expect(await retryFailedRequests(CAMPAIGN, 'X')).toEqual({ retried: 0, sent: 0, failed: 0, skipped: 1 });
    expect(mockState.requestUpdate).not.toHaveBeenCalled();
  });

  it('dos clics a la vez: quien no reclama la fila no envía', async () => {
    mockState.requestFindMany.mockResolvedValueOnce([{ id: 'r1', recipient: 'ana@example.com', recipientName: null }]);
    mockState.requestUpdateMany.mockResolvedValue({ count: 0 });
    expect(await retryFailedRequests(CAMPAIGN, 'X')).toMatchObject({ sent: 0, skipped: 1 });
    expect(mockState.requestUpdate).not.toHaveBeenCalled();
  });

  it('only queries and touches requests currently in failed status', async () => {
    mockState.requestFindMany.mockResolvedValueOnce([
      { id: 'req_failed_1', recipient: 'ana@example.com', recipientName: 'Ana' },
    ]);
    const result = await retryFailedRequests(CAMPAIGN, 'X');
    expect(mockState.requestFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { campaignId: 'campaign_1', status: 'failed' } }),
    );
    expect(result.retried).toBe(1);
  });

  it('un WhatsApp sin respuesta se da por enviado: no vuelve a «failed»', async () => {
    mockState.requestFindMany.mockResolvedValueOnce([
      { id: 'r1', recipient: '+34600111222', recipientName: null, channel: 'whatsapp' },
    ]);
    mockState.sendTemplate.mockResolvedValueOnce({ ok: false, error: 'timeout', maybeSent: true });
    await retryFailedRequests(CAMPAIGN, 'X', { token: 't', phoneNumberId: 'p' });
    expect(mockState.requestUpdate).toHaveBeenLastCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'sent', sendError: 'maybe_sent:timeout' }) }),
    );
  });

  it('returns zero retried when there are no failed requests', async () => {
    mockState.requestFindMany.mockResolvedValueOnce([]);
    const result = await retryFailedRequests(CAMPAIGN, 'X');
    expect(result).toEqual({ retried: 0, sent: 0, failed: 0, skipped: 0 });
    expect(mockState.requestUpdate).not.toHaveBeenCalled();
  });
});

// =============================================================================
// WP-XX (Fase 10) — the channel dispatcher.
//
// The schema always said a new channel "needs no schema change". These
// tests pin the three places that were nonetheless hard-wired to email,
// and above all that adding WhatsApp did not change what the email path
// does.
// =============================================================================

describe('isAddressable', () => {
  it('judges a recipient by the channel it will be sent on', () => {
    expect(isAddressable('email', 'ana@example.com')).toBe(true);
    expect(isAddressable('email', '+34651234567')).toBe(false);
    expect(isAddressable('whatsapp', '+34651234567')).toBe(true);
    expect(isAddressable('whatsapp', '34651234567')).toBe(true);
    // The old inline includes('@') made every channel an email channel,
    // which would have let an address through as a phone number.
    expect(isAddressable('whatsapp', 'ana@example.com')).toBe(false);
    expect(isAddressable('whatsapp', '')).toBe(false);
  });
});

describe('dispatchReviewRequest on whatsapp', () => {
  beforeEach(() => {
    mockState.sendTemplate.mockReset().mockResolvedValue({ ok: true, data: { messages: [{ id: 'wamid.1' }] } });
  });

  it('sends the approved template with the tracking id on the BUTTON, not in the body', async () => {
    const result = await dispatchReviewRequest(
      'whatsapp',
      {
        to: '+34651234567',
        recipientName: null,
        businessName: 'Fontanería Aurora',
        trackingUrl: 'https://portal.kairikos.com/r/req_1',
        trackingSuffix: 'req_1',
      },
      { token: 'tok', phoneNumberId: 'phone_1' },
    );

    expect(result).toEqual({ ok: true, messageId: 'wamid.1' });
    const [token, phoneNumberId, to, template] = mockState.sendTemplate.mock.calls[0];
    expect([token, phoneNumberId, to]).toEqual(['tok', 'phone_1', '+34651234567']);
    expect(template.name).toBe(REVIEW_TEMPLATE.name);
    expect(template.bodyParams).toEqual(['Fontanería Aurora']);
    // A raw URL in a body parameter renders as plain text and Meta
    // flags it; the dynamic URL button is the supported mechanism.
    expect(template.buttonUrlSuffix).toBe('req_1');
  });

  it('treats a missing sender as skipped, not failed', async () => {
    const result = await dispatchReviewRequest(
      'whatsapp',
      { to: '+34651234567', recipientName: null, businessName: 'X', trackingUrl: 'u' },
    );
    // Marking it failed would invite a retry that cannot work either —
    // same treatment the email path gives a missing RESEND_API_KEY.
    expect(result).toMatchObject({ ok: true, skipped: true, reason: 'no_api_key' });
    expect(mockState.sendTemplate).not.toHaveBeenCalled();
  });

  it('skips a recipient that is not a number at all', async () => {
    const result = await dispatchReviewRequest(
      'whatsapp',
      { to: 'ana@example.com', recipientName: null, businessName: 'X', trackingUrl: 'u' },
      { token: 'tok', phoneNumberId: 'phone_1' },
    );
    expect(result).toMatchObject({ ok: true, skipped: true, reason: 'no_recipient' });
  });

  it('surfaces a Meta rejection as a failure the caller can persist', async () => {
    mockState.sendTemplate.mockResolvedValue({ ok: false, error: 'template paused', code: 132015 });
    const result = await dispatchReviewRequest(
      'whatsapp',
      { to: '+34651234567', recipientName: null, businessName: 'X', trackingUrl: 'u' },
      { token: 'tok', phoneNumberId: 'phone_1' },
    );
    expect(result).toEqual({ ok: false, error: 'template paused' });
  });
});
