// =============================================================================
// WP: conexión de canales — unit tests for:
//   POST /api/portal/channels/meta/complete-signup
//   POST /api/portal/channels/meta/disconnect
// =============================================================================

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { NextRequest } from 'next/server';

const mockState = vi.hoisted(() => ({
  getSession: vi.fn(),
  resolveClientFromSession: vi.fn(),
  isProductContracted: vi.fn(),
  getAllowedChannelsForClient: vi.fn(),
  isMetaSignupConfigured: vi.fn(),
  exchangeCodeForToken: vi.fn(),
  exchangeForLongLivedToken: vi.fn(),
  inspectAccessToken: vi.fn(),
  verifyBrowserUserToken: vi.fn(),
  fetchPagesWithInstagram: vi.fn(),
  encryptMetaToken: vi.fn(),
  decryptMetaToken: vi.fn(),
  revokeMetaAccess: vi.fn(),
  subscribeWaba: vi.fn(),
  unsubscribeWaba: vi.fn(),
  getPhoneNumberInfo: vi.fn(),
  getPhoneNumbersForWaba: vi.fn(),
  registerPhoneNumber: vi.fn(),
  deriveWhatsAppTwoStepPin: vi.fn(),
  metaFindFirst: vi.fn(),
  metaFindMany: vi.fn(),
  subscribePage: vi.fn(),
  deliverChannelEvent: vi.fn(),
  findUniqueClient: vi.fn(),
  metaUpsert: vi.fn(),
  metaFindUnique: vi.fn(),
  metaUpdate: vi.fn(),
  isDatabaseConfigured: true,
}));

vi.mock('@/lib/session', () => ({
  getSession: (...args: unknown[]) => mockState.getSession(...args),
}));

vi.mock('@/lib/portal-session', () => ({
  resolveClientFromSession: (...args: unknown[]) => mockState.resolveClientFromSession(...args),
}));

vi.mock('@/lib/client-product-access', () => ({
  isProductContracted: (...args: unknown[]) => mockState.isProductContracted(...args),
  // Fase 4 multi-instancia — las superficies de Meta se conectan a UN
  // chatbot. Atado al mismo mock para conservar la intencion de cada caso.
  resolveContractedInstance: async () =>
    (await mockState.isProductContracted())
      ? {
          clientProductId: '33333333-3333-4333-8333-333333333333',
          clientId: 'client_1',
          clientSiteId: null,
          tenantId: 'tenant_1',
          code: 'chatbot',
          tier: 'premium',
          status: 'active',
        }
      : null,
}));

vi.mock('@/lib/channel-access', () => ({
  getAllowedChannelsForClient: (...args: unknown[]) => mockState.getAllowedChannelsForClient(...args),
}));

vi.mock('@/lib/meta-business', () => ({
  isMetaSignupConfigured: (...args: unknown[]) => mockState.isMetaSignupConfigured(...args),
  exchangeCodeForToken: (...args: unknown[]) => mockState.exchangeCodeForToken(...args),
  exchangeForLongLivedToken: (...args: unknown[]) => mockState.exchangeForLongLivedToken(...args),
  inspectAccessToken: (...args: unknown[]) => mockState.inspectAccessToken(...args),
  verifyBrowserUserToken: (...args: unknown[]) => mockState.verifyBrowserUserToken(...args),
  fetchPagesWithInstagram: (...args: unknown[]) => mockState.fetchPagesWithInstagram(...args),
  encryptMetaToken: (...args: unknown[]) => mockState.encryptMetaToken(...args),
  decryptMetaToken: (...args: unknown[]) => mockState.decryptMetaToken(...args),
  revokeMetaAccess: (...args: unknown[]) => mockState.revokeMetaAccess(...args),
}));

vi.mock('@/lib/whatsapp-api', () => ({
  subscribeWaba: (...args: unknown[]) => mockState.subscribeWaba(...args),
  unsubscribeWaba: (...args: unknown[]) => mockState.unsubscribeWaba(...args),
  getPhoneNumberInfo: (...args: unknown[]) => mockState.getPhoneNumberInfo(...args),
  getPhoneNumbersForWaba: (...args: unknown[]) => mockState.getPhoneNumbersForWaba(...args),
  registerPhoneNumber: (...args: unknown[]) => mockState.registerPhoneNumber(...args),
}));

vi.mock('@/lib/whatsapp-two-step-pin', () => ({
  deriveWhatsAppTwoStepPin: (...args: unknown[]) => mockState.deriveWhatsAppTwoStepPin(...args),
}));

vi.mock('@/lib/messenger-api', () => ({
  subscribePage: (...args: unknown[]) => mockState.subscribePage(...args),
}));

vi.mock('@/lib/channel-webhook', () => ({
  deliverChannelEvent: (...args: unknown[]) => mockState.deliverChannelEvent(...args),
}));

vi.mock('@/lib/prisma', () => ({
  get isDatabaseConfigured() {
    return mockState.isDatabaseConfigured;
  },
  prisma: {
    chatbotClient: { findUnique: (...args: unknown[]) => mockState.findUniqueClient(...args) },
    metaChannelConnection: {
      upsert: (...args: unknown[]) => mockState.metaUpsert(...args),
      findUnique: (...args: unknown[]) => mockState.metaFindUnique(...args),
      findFirst: (...args: unknown[]) => mockState.metaFindFirst(...args),
      findMany: (...args: unknown[]) => mockState.metaFindMany(...args),
      update: (...args: unknown[]) => mockState.metaUpdate(...args),
    },
  },
}));

const SESSION_OK = { hasClientAccess: true };
const SESSION_DENIED = { hasClientAccess: false };
const RESOLVED = { clientId: 'client_1', email: 'a@b.com', source: 'database' as const };

function jsonRequest(body: unknown): NextRequest {
  return { json: async () => body } as unknown as NextRequest;
}

beforeEach(() => {
  mockState.getSession.mockReset().mockResolvedValue(SESSION_OK);
  mockState.resolveClientFromSession.mockReset().mockResolvedValue(RESOLVED);
  mockState.isProductContracted.mockReset().mockResolvedValue(true);
  mockState.getAllowedChannelsForClient.mockReset().mockResolvedValue(['whatsapp', 'messenger', 'instagram']);
  mockState.isMetaSignupConfigured.mockReset().mockReturnValue(true);
  mockState.exchangeCodeForToken.mockReset().mockResolvedValue({ accessToken: 'short_lived', expiresIn: 5400 });
  mockState.exchangeForLongLivedToken.mockReset().mockResolvedValue({ accessToken: 'long_lived', expiresIn: 5183944 });
  // null = debug_token no respondió: se cae al expires_in de siempre.
  mockState.inspectAccessToken.mockReset().mockResolvedValue(null);
  mockState.verifyBrowserUserToken.mockReset().mockResolvedValue(true);
  mockState.fetchPagesWithInstagram.mockReset().mockResolvedValue([]);
  mockState.encryptMetaToken
    .mockReset()
    .mockReturnValue({ ciphertext: Buffer.from('c'), iv: Buffer.from('i'), tag: Buffer.from('t') });
  mockState.decryptMetaToken.mockReset().mockReturnValue('long_lived');
  mockState.revokeMetaAccess.mockReset().mockResolvedValue(true);
  mockState.subscribeWaba.mockReset().mockResolvedValue({ ok: true, data: { success: true } });
  mockState.unsubscribeWaba.mockReset().mockResolvedValue({ ok: true, data: { success: true } });
  mockState.getPhoneNumberInfo
    .mockReset()
    .mockResolvedValue({ ok: true, data: { display_phone_number: '+34600112233', verified_name: 'Fontanería Aurora', quality_rating: 'GREEN' } });
  mockState.subscribePage.mockReset().mockResolvedValue({ ok: true, data: { success: true } });
  mockState.deliverChannelEvent.mockReset().mockResolvedValue({ ok: true, deliveryId: 'dlv_1', status: 'delivered' });
  mockState.findUniqueClient.mockReset().mockResolvedValue({ tenantId: 'tenant_1' });
  mockState.metaUpsert.mockReset().mockResolvedValue({ id: 'conn_1' });
  mockState.metaFindUnique.mockReset().mockResolvedValue(null);
  mockState.metaFindFirst.mockReset().mockResolvedValue(null);
  mockState.getPhoneNumbersForWaba.mockReset().mockResolvedValue({ ok: true, data: { data: [{ id: '400500600', display_phone_number: '+34 600 11 22 33' }] } });
  mockState.metaUpdate.mockReset().mockResolvedValue({});
  mockState.registerPhoneNumber.mockReset().mockResolvedValue({ ok: true, data: { success: true } });
  mockState.deriveWhatsAppTwoStepPin.mockReset().mockReturnValue('123456');
  mockState.metaFindMany.mockReset().mockResolvedValue([]);
  mockState.isDatabaseConfigured = true;
});

afterEach(() => {
  vi.clearAllMocks();
});

describe('POST /api/portal/channels/meta/complete-signup', () => {
  it('401s without a real session', async () => {
    mockState.getSession.mockResolvedValue(SESSION_DENIED);
    const { POST } = await import('@/app/api/portal/channels/meta/complete-signup/route');
    const res = await POST(jsonRequest({ code: 'x' }));
    expect(res.status).toBe(401);
  });

  it('503s when Meta signup is not configured', async () => {
    mockState.isMetaSignupConfigured.mockReturnValue(false);
    const { POST } = await import('@/app/api/portal/channels/meta/complete-signup/route');
    const res = await POST(jsonRequest({ code: 'x' }));
    expect(res.status).toBe(503);
  });

  it('403s when the client has no active chatbot product', async () => {
    mockState.isProductContracted.mockResolvedValue(false);
    const { POST } = await import('@/app/api/portal/channels/meta/complete-signup/route');
    const res = await POST(jsonRequest({ code: 'x' }));
    expect(res.status).toBe(403);
  });

  it('403s with channel_not_in_plan when the tier includes no Meta channel at all', async () => {
    mockState.getAllowedChannelsForClient.mockResolvedValue(['web']);
    const { POST } = await import('@/app/api/portal/channels/meta/complete-signup/route');
    const res = await POST(jsonRequest({ code: 'x' }));
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error).toBe('channel_not_in_plan');
  });

  it('400s on an invalid body', async () => {
    const { POST } = await import('@/app/api/portal/channels/meta/complete-signup/route');
    const res = await POST(jsonRequest({}));
    expect(res.status).toBe(400);
  });

  it('502s when the code exchange fails', async () => {
    mockState.exchangeCodeForToken.mockResolvedValue(null);
    const { POST } = await import('@/app/api/portal/channels/meta/complete-signup/route');
    const res = await POST(jsonRequest({ code: 'bad_code' }));
    expect(res.status).toBe(502);
  });

  // WP-XX — Meta has always returned `expires_in` on the exchange and the
  // portal always discarded it, so nothing knew when a connection would
  // die. For a product that sends on a schedule that is a guaranteed
  // silent outage ~60 days after every connection.
  it('persists the token expiry instead of discarding it', async () => {
    mockState.exchangeForLongLivedToken.mockResolvedValue({ accessToken: 'long_lived', expiresIn: 5184000 });
    const before = Date.now();

    const { POST } = await import('@/app/api/portal/channels/meta/complete-signup/route');
    await POST(jsonRequest({ code: 'auth_code', whatsapp: { wabaId: '100200300', phoneNumberId: '400500600' } }));

    const { create, update } = mockState.metaUpsert.mock.calls[0][0];
    for (const data of [create, update]) {
      const expiresAt = data.tokenExpiresAt as Date;
      expect(expiresAt).toBeInstanceOf(Date);
      // ~60 days out, allowing for the clock moving during the test.
      expect(expiresAt.getTime()).toBeGreaterThanOrEqual(before + 5184000 * 1000 - 5000);
    }
    // A reconnect is a fresh token with a fresh clock, so the operator
    // must be warned again about THIS one.
    expect(update.expiryWarnedAt).toBeNull();
  });

  it('leaves the expiry unknown rather than inventing one when Meta omits it', async () => {
    mockState.exchangeCodeForToken.mockResolvedValue({ accessToken: 'short_lived', expiresIn: null });
    mockState.exchangeForLongLivedToken.mockResolvedValue({ accessToken: 'long_lived', expiresIn: null });

    const { POST } = await import('@/app/api/portal/channels/meta/complete-signup/route');
    await POST(jsonRequest({ code: 'auth_code', whatsapp: { wabaId: '100200300', phoneNumberId: '400500600' } }));

    expect(mockState.metaUpsert.mock.calls[0][0].create.tokenExpiresAt).toBeNull();
  });

  it('resolves and stores the real phone number, which the portal never knew before', async () => {
    const { POST } = await import('@/app/api/portal/channels/meta/complete-signup/route');
    await POST(jsonRequest({ code: 'auth_code', whatsapp: { wabaId: '100200300', phoneNumberId: '400500600' } }));

    expect(mockState.getPhoneNumberInfo).toHaveBeenCalledWith('long_lived', '400500600');
    expect(mockState.metaUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          displayPhoneNumber: '+34600112233',
          verifiedName: 'Fontanería Aurora',
          qualityRating: 'GREEN',
          // Relabelled with something a human can read instead of the
          // WABA id.
          label: 'WhatsApp +34600112233',
        }),
      }),
    );
  });

  it('still connects when the number lookup fails — a missing label must not fail the connection', async () => {
    mockState.getPhoneNumberInfo.mockResolvedValue({ ok: false, error: 'meta_down' });

    const { POST } = await import('@/app/api/portal/channels/meta/complete-signup/route');
    const res = await POST(jsonRequest({ code: 'auth_code', whatsapp: { wabaId: '100200300', phoneNumberId: '400500600' } }));

    expect(res.status).toBe(200);
    expect((await res.json()).connected).toHaveLength(1);
  });

  it('connects the WhatsApp surface when provided and allowed, storing wabaId and subscribing the app', async () => {
    const { POST } = await import('@/app/api/portal/channels/meta/complete-signup/route');
    const res = await POST(jsonRequest({ code: 'auth_code', whatsapp: { wabaId: '100200300', phoneNumberId: '400500600' } }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.connected).toEqual([{ channel: 'whatsapp', externalId: '400500600', label: 'WhatsApp (100200300)' }]);
    expect(mockState.metaUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { clientId_channel_externalId: { clientId: 'client_1', channel: 'whatsapp', externalId: '400500600' } },
        // Fase 4 multi-instancia — la conexion queda atribuida al chatbot en los
        // dos caminos: es el ancla desde la que las rutas internas sabran que
        // bot contesta a este numero.
        update: expect.objectContaining({ wabaId: '100200300', clientProductId: '33333333-3333-4333-8333-333333333333' }),
        create: expect.objectContaining({ wabaId: '100200300', clientProductId: '33333333-3333-4333-8333-333333333333' }),
      }),
    );
    expect(mockState.subscribeWaba).toHaveBeenCalledWith('long_lived', '100200300');
    expect(mockState.deliverChannelEvent).toHaveBeenCalledWith({
      connectionType: 'meta',
      connectionId: 'conn_1',
      clientId: 'client_1',
      payload: { event: 'connected', channel: 'whatsapp', externalId: '400500600', label: 'WhatsApp (100200300)' },
    });
  });

  it('never calls subscribeWaba for messenger/instagram surfaces', async () => {
    mockState.fetchPagesWithInstagram.mockResolvedValue([
      { pageId: 'page_1', pageName: 'Peluquería Aurora', instagramAccountId: 'ig_1' },
    ]);
    const { POST } = await import('@/app/api/portal/channels/meta/complete-signup/route');
    await POST(jsonRequest({ code: 'auth_code' }));
    expect(mockState.subscribeWaba).not.toHaveBeenCalled();
  });

  it('still connects the surface, recording lastSyncError, when subscribeWaba fails — the token IS valid', async () => {
    mockState.subscribeWaba.mockResolvedValue({ ok: false, error: 'Invalid OAuth access token' });
    const { POST } = await import('@/app/api/portal/channels/meta/complete-signup/route');
    const res = await POST(jsonRequest({ code: 'auth_code', whatsapp: { wabaId: '100200300', phoneNumberId: '400500600' } }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.connected).toEqual([{ channel: 'whatsapp', externalId: '400500600', label: 'WhatsApp (100200300)' }]);
    expect(mockState.metaUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'conn_1' }, data: { lastSyncError: 'Invalid OAuth access token' } }),
    );
  });

  it('connects messenger and instagram for every discovered page, subscribing the underlying page for both', async () => {
    mockState.fetchPagesWithInstagram.mockResolvedValue([
      { pageId: 'page_1', pageName: 'Peluquería Aurora', instagramAccountId: 'ig_1' },
      { pageId: 'page_2', pageName: 'Aurora Spa', instagramAccountId: null },
    ]);
    const { POST } = await import('@/app/api/portal/channels/meta/complete-signup/route');
    const res = await POST(jsonRequest({ code: 'auth_code' }));
    const body = await res.json();
    expect(body.connected).toEqual([
      { channel: 'messenger', externalId: 'page_1', label: 'Peluquería Aurora' },
      { channel: 'instagram', externalId: 'ig_1', label: 'Peluquería Aurora' },
      { channel: 'messenger', externalId: 'page_2', label: 'Aurora Spa' },
    ]);
    // Called once for the messenger surface and once more for the
    // instagram surface sharing the same page — subscribed_apps is
    // idempotent, so this is deliberate, not a bug.
    expect(mockState.subscribePage).toHaveBeenCalledWith('long_lived', 'page_1');
    expect(mockState.subscribePage).toHaveBeenCalledWith('long_lived', 'page_2');
    expect(mockState.subscribePage).toHaveBeenCalledTimes(3);
  });

  it('still connects the surface, recording lastSyncError, when subscribePage fails', async () => {
    mockState.fetchPagesWithInstagram.mockResolvedValue([
      { pageId: 'page_1', pageName: 'Peluquería Aurora', instagramAccountId: null },
    ]);
    mockState.subscribePage.mockResolvedValue({ ok: false, error: 'Invalid OAuth access token' });
    const { POST } = await import('@/app/api/portal/channels/meta/complete-signup/route');
    const res = await POST(jsonRequest({ code: 'auth_code' }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.connected).toEqual([{ channel: 'messenger', externalId: 'page_1', label: 'Peluquería Aurora' }]);
    expect(mockState.metaUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'conn_1' }, data: { lastSyncError: 'Invalid OAuth access token' } }),
    );
  });

  it('reports blocked channels instead of connecting them when the tier excludes them', async () => {
    mockState.getAllowedChannelsForClient.mockResolvedValue(['messenger']);
    mockState.fetchPagesWithInstagram.mockResolvedValue([
      { pageId: 'page_1', pageName: 'Peluquería Aurora', instagramAccountId: 'ig_1' },
    ]);
    const { POST } = await import('@/app/api/portal/channels/meta/complete-signup/route');
    const res = await POST(jsonRequest({ code: 'auth_code', whatsapp: { wabaId: '100200300', phoneNumberId: '400500600' } }));
    const body = await res.json();
    expect(body.connected).toEqual([{ channel: 'messenger', externalId: 'page_1', label: 'Peluquería Aurora' }]);
    expect(body.blocked.sort()).toEqual(['instagram', 'whatsapp']);
  });

  it('409s when nothing ends up connected', async () => {
    mockState.getAllowedChannelsForClient.mockResolvedValue(['whatsapp']);
    mockState.fetchPagesWithInstagram.mockResolvedValue([]);
    const { POST } = await import('@/app/api/portal/channels/meta/complete-signup/route');
    const res = await POST(jsonRequest({ code: 'auth_code' }));
    expect(res.status).toBe(409);
  });

  // Seguridad (22/09/2026) — el número llega en el cuerpo. Antes se guardaba
  // sin comprobar que perteneciera a la cuenta que acaba de autorizar Meta.
  describe('el número de WhatsApp tiene que ser de quien conecta', () => {
    it('comprueba el número contra las cuentas que ve el token recién emitido', async () => {
      const { POST } = await import('@/app/api/portal/channels/meta/complete-signup/route');
      await POST(jsonRequest({ code: 'auth_code', whatsapp: { wabaId: '100200300', phoneNumberId: '400500600' } }));
      expect(mockState.getPhoneNumbersForWaba).toHaveBeenCalledWith('long_lived', '100200300');
    });

    it('400 phone_not_in_waba con el número de otro negocio, sin guardar nada', async () => {
      const { POST } = await import('@/app/api/portal/channels/meta/complete-signup/route');
      const res = await POST(jsonRequest({ code: 'auth_code', whatsapp: { wabaId: '100200300', phoneNumberId: '999888777' } }));
      expect(res.status).toBe(400);
      expect((await res.json()).error).toBe('phone_not_in_waba');
      expect(mockState.metaUpsert).not.toHaveBeenCalled();
      expect(mockState.subscribeWaba).not.toHaveBeenCalled();
    });

    it('502 sin guardar nada si el token no puede ver esa cuenta de WhatsApp', async () => {
      mockState.getPhoneNumbersForWaba.mockResolvedValue({ ok: false, error: '(#100) Unsupported get request' });
      const { POST } = await import('@/app/api/portal/channels/meta/complete-signup/route');
      const res = await POST(jsonRequest({ code: 'auth_code', whatsapp: { wabaId: '555666777', phoneNumberId: '400500600' } }));
      expect(res.status).toBe(502);
      expect(mockState.metaUpsert).not.toHaveBeenCalled();
    });

    it('409 si el número ya está activo en otro cliente — no se reparten sus mensajes entre dos cuentas', async () => {
      mockState.metaFindFirst.mockResolvedValue({ id: 'conn_de_otro' });
      const { POST } = await import('@/app/api/portal/channels/meta/complete-signup/route');
      const res = await POST(jsonRequest({ code: 'auth_code', whatsapp: { wabaId: '100200300', phoneNumberId: '400500600' } }));
      expect(res.status).toBe(409);
      expect((await res.json()).error).toBe('whatsapp_number_in_use');
      expect(mockState.metaFindFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { channel: 'whatsapp', externalId: '400500600', status: 'active', NOT: { clientId: 'client_1' } },
        }),
      );
      expect(mockState.metaUpsert).not.toHaveBeenCalled();
    });

    it('400 si los ids no son numéricos: wabaId acaba dentro de una ruta de la Graph API', async () => {
      const { POST } = await import('@/app/api/portal/channels/meta/complete-signup/route');
      const res = await POST(jsonRequest({ code: 'auth_code', whatsapp: { wabaId: 'me/accounts?x=', phoneNumberId: '400500600' } }));
      expect(res.status).toBe(400);
      expect(mockState.exchangeCodeForToken).not.toHaveBeenCalled();
    });
  });

  it('falls back to the short-lived token when the long-lived exchange fails — if Meta says it does not expire', async () => {
    mockState.exchangeForLongLivedToken.mockResolvedValue(null);
    mockState.inspectAccessToken.mockResolvedValue({ isValid: true, expiresAt: null, type: 'SYSTEM_USER' });
    const { POST } = await import('@/app/api/portal/channels/meta/complete-signup/route');
    const res = await POST(jsonRequest({ code: 'auth_code', whatsapp: { wabaId: '100200300', phoneNumberId: '400500600' } }));
    expect(res.status).toBe(200);
    expect(mockState.encryptMetaToken).toHaveBeenCalledWith('short_lived');
  });

  // 2026-09-15 — lo que pasó en producción: el intercambio largo no dio
  // nada, se guardó el token de ~1 hora y la conexión murió en silencio.
  it('rechaza la conexión, sin guardar nada, si el token que queda caduca en horas', async () => {
    mockState.exchangeForLongLivedToken.mockResolvedValue(null);
    const { POST } = await import('@/app/api/portal/channels/meta/complete-signup/route');
    const res = await POST(jsonRequest({ code: 'auth_code', whatsapp: { wabaId: '100200300', phoneNumberId: '400500600' } }));
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: 'meta_api_error', detail: 'short_lived_token' });
    expect(mockState.metaUpsert).not.toHaveBeenCalled();
  });

  it('la fecha real de debug_token manda sobre expires_in', async () => {
    const realExpiry = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
    mockState.exchangeForLongLivedToken.mockResolvedValue({ accessToken: 'long_lived', expiresIn: null });
    mockState.inspectAccessToken.mockResolvedValue({ isValid: true, expiresAt: realExpiry, type: 'USER' });
    const { POST } = await import('@/app/api/portal/channels/meta/complete-signup/route');
    await POST(jsonRequest({ code: 'auth_code', whatsapp: { wabaId: '100200300', phoneNumberId: '400500600' } }));
    expect(mockState.inspectAccessToken).toHaveBeenCalledWith('long_lived');
    expect(mockState.metaUpsert.mock.calls[0][0].create.tokenExpiresAt).toEqual(realExpiry);
  });
});

describe('POST /api/portal/channels/meta/disconnect', () => {
  it('401s without a real session', async () => {
    mockState.getSession.mockResolvedValue(SESSION_DENIED);
    const { POST } = await import('@/app/api/portal/channels/meta/disconnect/route');
    const res = await POST(jsonRequest({ connectionId: '00000000-0000-0000-0000-000000000001' }));
    expect(res.status).toBe(401);
  });

  it('400s on an invalid body', async () => {
    const { POST } = await import('@/app/api/portal/channels/meta/disconnect/route');
    const res = await POST(jsonRequest({ connectionId: 'not-a-uuid' }));
    expect(res.status).toBe(400);
  });

  it('404s when the connection does not belong to this client', async () => {
    mockState.metaFindUnique.mockResolvedValue({ id: 'conn_1', clientId: 'someone_else', status: 'active' });
    const { POST } = await import('@/app/api/portal/channels/meta/disconnect/route');
    const res = await POST(jsonRequest({ connectionId: '00000000-0000-0000-0000-000000000001' }));
    expect(res.status).toBe(404);
  });

  it('404s when the connection does not exist', async () => {
    mockState.metaFindUnique.mockResolvedValue(null);
    const { POST } = await import('@/app/api/portal/channels/meta/disconnect/route');
    const res = await POST(jsonRequest({ connectionId: '00000000-0000-0000-0000-000000000001' }));
    expect(res.status).toBe(404);
  });

  it('is idempotent when already revoked, without re-revoking or re-delivering', async () => {
    mockState.metaFindUnique.mockResolvedValue({ id: 'conn_1', clientId: 'client_1', status: 'revoked' });
    const { POST } = await import('@/app/api/portal/channels/meta/disconnect/route');
    const res = await POST(jsonRequest({ connectionId: '00000000-0000-0000-0000-000000000001' }));
    const body = await res.json();
    expect(body).toEqual({ ok: true, status: 'revoked', alreadyRevoked: true });
    expect(mockState.revokeMetaAccess).not.toHaveBeenCalled();
    expect(mockState.deliverChannelEvent).not.toHaveBeenCalled();
  });

  it('revokes at Meta best-effort and marks the row revoked locally regardless', async () => {
    mockState.metaFindUnique.mockResolvedValue({
      id: 'conn_1',
      clientId: 'client_1',
      status: 'active',
      channel: 'messenger',
      externalId: 'page_1',
      accessTokenCiphertext: Buffer.from('c'),
      accessTokenIv: Buffer.from('i'),
      accessTokenTag: Buffer.from('t'),
    });
    const { POST } = await import('@/app/api/portal/channels/meta/disconnect/route');
    const res = await POST(jsonRequest({ connectionId: '00000000-0000-0000-0000-000000000001' }));
    const body = await res.json();
    expect(body).toEqual({ ok: true, status: 'revoked', revokedAtMeta: true });
    expect(mockState.metaUpdate).toHaveBeenCalledWith({ where: { id: 'conn_1' }, data: { status: 'revoked' } });
    expect(mockState.unsubscribeWaba).not.toHaveBeenCalled();
  });

  it('unsubscribes the WABA before revoking when disconnecting a whatsapp connection', async () => {
    mockState.metaFindUnique.mockResolvedValue({
      id: 'conn_1',
      clientId: 'client_1',
      status: 'active',
      channel: 'whatsapp',
      externalId: '400500600',
      wabaId: '100200300',
      accessTokenCiphertext: Buffer.from('c'),
      accessTokenIv: Buffer.from('i'),
      accessTokenTag: Buffer.from('t'),
    });
    const { POST } = await import('@/app/api/portal/channels/meta/disconnect/route');
    const res = await POST(jsonRequest({ connectionId: '00000000-0000-0000-0000-000000000001' }));
    expect(res.status).toBe(200);
    expect(mockState.unsubscribeWaba).toHaveBeenCalledWith('long_lived', '100200300');
    expect(mockState.metaUpdate).toHaveBeenCalledWith({ where: { id: 'conn_1' }, data: { status: 'revoked' } });
  });

  it('still revokes locally when unsubscribeWaba fails — never blocks the disconnect', async () => {
    mockState.metaFindUnique.mockResolvedValue({
      id: 'conn_1',
      clientId: 'client_1',
      status: 'active',
      channel: 'whatsapp',
      externalId: '400500600',
      wabaId: '100200300',
      accessTokenCiphertext: Buffer.from('c'),
      accessTokenIv: Buffer.from('i'),
      accessTokenTag: Buffer.from('t'),
    });
    mockState.unsubscribeWaba.mockResolvedValue({ ok: false, error: 'network down' });
    const { POST } = await import('@/app/api/portal/channels/meta/disconnect/route');
    const res = await POST(jsonRequest({ connectionId: '00000000-0000-0000-0000-000000000001' }));
    expect(res.status).toBe(200);
    expect(mockState.metaUpdate).toHaveBeenCalledWith({ where: { id: 'conn_1' }, data: { status: 'revoked' } });
  });

  it('still marks the row revoked locally even when the remote revoke throws', async () => {
    mockState.metaFindUnique.mockResolvedValue({
      id: 'conn_1',
      clientId: 'client_1',
      status: 'active',
      channel: 'messenger',
      externalId: 'page_1',
      accessTokenCiphertext: Buffer.from('c'),
      accessTokenIv: Buffer.from('i'),
      accessTokenTag: Buffer.from('t'),
    });
    mockState.decryptMetaToken.mockImplementation(() => {
      throw new Error('decrypt failed');
    });
    const { POST } = await import('@/app/api/portal/channels/meta/disconnect/route');
    const res = await POST(jsonRequest({ connectionId: '00000000-0000-0000-0000-000000000001' }));
    expect(res.status).toBe(200);
    expect(mockState.metaUpdate).toHaveBeenCalled();
  });
});

// =============================================================================
// 02/12/2026 — dos flujos (dos botones, dos configuraciones de Meta) y token de
// página para Messenger e Instagram.
// =============================================================================
describe('POST /api/portal/channels/meta/complete-signup — flujos separados', () => {
  const WHATSAPP = { wabaId: '100200300', phoneNumberId: '400500600' };

  it("flow 'whatsapp': conecta el número y NO toca las páginas", async () => {
    mockState.fetchPagesWithInstagram.mockResolvedValue([
      { pageId: 'page_1', pageName: 'Aurora', instagramAccountId: 'ig_1', pageAccessToken: 'pt' },
    ]);
    const { POST } = await import('@/app/api/portal/channels/meta/complete-signup/route');
    const res = await POST(jsonRequest({ code: 'auth_code', flow: 'whatsapp', whatsapp: WHATSAPP }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.connected.map((c: { channel: string }) => c.channel)).toEqual(['whatsapp']);
    expect(mockState.fetchPagesWithInstagram).not.toHaveBeenCalled();
    expect(mockState.subscribePage).not.toHaveBeenCalled();
  });

  it("flow 'whatsapp' sin el mensaje de sesión ni cuentas concedidas: 400 sin guardar nada", async () => {
    const { POST } = await import('@/app/api/portal/channels/meta/complete-signup/route');
    const res = await POST(jsonRequest({ code: 'auth_code', flow: 'whatsapp' }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'whatsapp_signup_incomplete' });
    expect(mockState.metaUpsert).not.toHaveBeenCalled();
    expect(mockState.registerPhoneNumber).not.toHaveBeenCalled();
  });

  it("flow 'whatsapp' con una tarifa sin WhatsApp: 403 sin canjear el code", async () => {
    mockState.getAllowedChannelsForClient.mockResolvedValue(['messenger', 'instagram']);
    const { POST } = await import('@/app/api/portal/channels/meta/complete-signup/route');
    const res = await POST(jsonRequest({ code: 'auth_code', flow: 'whatsapp', whatsapp: WHATSAPP }));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'channel_not_in_plan' });
    expect(mockState.exchangeCodeForToken).not.toHaveBeenCalled();
  });

  it("flow 'pages' con una tarifa solo de WhatsApp: 403 sin canjear el code", async () => {
    mockState.getAllowedChannelsForClient.mockResolvedValue(['whatsapp']);
    const { POST } = await import('@/app/api/portal/channels/meta/complete-signup/route');
    const res = await POST(jsonRequest({ code: 'auth_code', flow: 'pages' }));
    expect(res.status).toBe(403);
    expect(mockState.exchangeCodeForToken).not.toHaveBeenCalled();
  });

  it("flow 'pages': conecta página e Instagram sin esperar número, e ignora un whatsapp en el cuerpo", async () => {
    mockState.fetchPagesWithInstagram.mockResolvedValue([
      { pageId: 'page_1', pageName: 'Aurora', instagramAccountId: 'ig_1', pageAccessToken: null },
    ]);
    const { POST } = await import('@/app/api/portal/channels/meta/complete-signup/route');
    const res = await POST(jsonRequest({ code: 'auth_code', flow: 'pages', whatsapp: WHATSAPP }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.connected.map((c: { channel: string }) => c.channel)).toEqual(['messenger', 'instagram']);
    expect(mockState.getPhoneNumbersForWaba).not.toHaveBeenCalled();
    expect(mockState.subscribeWaba).not.toHaveBeenCalled();
  });

  it("flow 'pages' sin ninguna página: no_pages_found, que dice al cliente qué hacer", async () => {
    mockState.fetchPagesWithInstagram.mockResolvedValue([]);
    const { POST } = await import('@/app/api/portal/channels/meta/complete-signup/route');
    const res = await POST(jsonRequest({ code: 'auth_code', flow: 'pages' }));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'no_pages_found' });
  });

  it('Messenger e Instagram guardan y suscriben con el token DE LA PÁGINA, con su caducidad', async () => {
    mockState.fetchPagesWithInstagram.mockResolvedValue([
      { pageId: 'page_1', pageName: 'Aurora', instagramAccountId: 'ig_1', pageAccessToken: 'page_token_1' },
    ]);
    // Usuario: 60 días. Página: no caduca (expires_at 0 → null).
    mockState.inspectAccessToken.mockImplementation(async (token: string) =>
      token === 'page_token_1'
        ? { isValid: true, expiresAt: null, type: 'PAGE', scopes: [] }
        : { isValid: true, expiresAt: new Date(Date.now() + 60 * 86_400_000), type: 'USER', scopes: [] },
    );
    const { POST } = await import('@/app/api/portal/channels/meta/complete-signup/route');
    const res = await POST(jsonRequest({ code: 'auth_code', flow: 'pages' }));
    expect(res.status).toBe(200);
    expect(mockState.encryptMetaToken).toHaveBeenCalledWith('page_token_1');
    expect(mockState.encryptMetaToken).not.toHaveBeenCalledWith('long_lived');
    expect(mockState.subscribePage).toHaveBeenCalledWith('page_token_1', 'page_1');
    expect(mockState.subscribePage).not.toHaveBeenCalledWith('long_lived', expect.anything());
    expect(mockState.metaUpsert).toHaveBeenCalledTimes(2);
    for (const call of mockState.metaUpsert.mock.calls) {
      expect(call[0].create.tokenExpiresAt).toBeNull();
    }
  });

  it('si Meta da el token de página por inválido, cae al de usuario en vez de no conectar', async () => {
    mockState.fetchPagesWithInstagram.mockResolvedValue([
      { pageId: 'page_1', pageName: 'Aurora', instagramAccountId: null, pageAccessToken: 'page_token_bad' },
    ]);
    mockState.inspectAccessToken.mockImplementation(async (token: string) =>
      token === 'page_token_bad' ? { isValid: false, expiresAt: null, type: 'PAGE', scopes: [] } : null,
    );
    const { POST } = await import('@/app/api/portal/channels/meta/complete-signup/route');
    const res = await POST(jsonRequest({ code: 'auth_code', flow: 'pages' }));
    expect(res.status).toBe(200);
    expect(mockState.subscribePage).toHaveBeenCalledWith('long_lived', 'page_1');
  });

  it('una reconexión del cliente quita la marca de conexión manual', async () => {
    const { POST } = await import('@/app/api/portal/channels/meta/complete-signup/route');
    await POST(jsonRequest({ code: 'auth_code', flow: 'whatsapp', whatsapp: WHATSAPP }));
    expect(mockState.metaUpsert.mock.calls[0][0].update.isManual).toBe(false);
  });
});

describe('POST /api/portal/channels/meta/disconnect — conexión manual', () => {
  it('no revoca el token de usuario del sistema ni desuscribe la cuenta: solo marca la fila', async () => {
    mockState.metaFindUnique.mockResolvedValue({
      id: 'conn_1',
      clientId: 'client_1',
      status: 'active',
      channel: 'whatsapp',
      externalId: '400500600',
      wabaId: '100200300',
      isManual: true,
      accessTokenCiphertext: Buffer.from('c'),
      accessTokenIv: Buffer.from('i'),
      accessTokenTag: Buffer.from('t'),
    });
    const { POST } = await import('@/app/api/portal/channels/meta/disconnect/route');
    const res = await POST(jsonRequest({ connectionId: '00000000-0000-0000-0000-000000000001' }));
    expect(await res.json()).toEqual({ ok: true, status: 'revoked', revokedAtMeta: false });
    expect(mockState.revokeMetaAccess).not.toHaveBeenCalled();
    expect(mockState.unsubscribeWaba).not.toHaveBeenCalled();
    expect(mockState.metaUpdate).toHaveBeenCalledWith({ where: { id: 'conn_1' }, data: { status: 'revoked' } });
  });
});

// =============================================================================
// 02/12/2026 — desconectar una superficie no puede tumbar las demás:
// unsubscribeWaba actúa sobre la cuenta de WhatsApp entera y
// DELETE /me/permissions sobre todos los permisos de esa persona.
// =============================================================================
describe('POST /api/portal/channels/meta/disconnect — sin tumbar lo demás', () => {
  const WHATSAPP_ROW = {
    id: 'conn_1',
    clientId: 'client_1',
    status: 'active',
    channel: 'whatsapp',
    externalId: '400500600',
    wabaId: '100200300',
    isManual: false,
    accessTokenCiphertext: Buffer.from('c'),
    accessTokenIv: Buffer.from('i'),
    accessTokenTag: Buffer.from('t'),
  };
  const req = () => jsonRequest({ connectionId: '00000000-0000-0000-0000-000000000001' });

  function others({ onWaba, ofClient }: { onWaba: boolean; ofClient: boolean }) {
    mockState.metaFindFirst.mockImplementation(async (args: { where: Record<string, unknown> }) => {
      if ('wabaId' in args.where) return onWaba ? { id: 'conn_otro_numero' } : null;
      return ofClient ? { id: 'conn_messenger' } : null;
    });
  }

  it('con más conexiones activas del cliente, no revoca los permisos de la persona', async () => {
    mockState.metaFindUnique.mockResolvedValue(WHATSAPP_ROW);
    others({ onWaba: false, ofClient: true });
    const { POST } = await import('@/app/api/portal/channels/meta/disconnect/route');
    const res = await POST(req());
    expect(await res.json()).toEqual({ ok: true, status: 'revoked', revokedAtMeta: false });
    expect(mockState.revokeMetaAccess).not.toHaveBeenCalled();
    // La cuenta de WhatsApp no la usa nadie más: esa sí se desuscribe.
    expect(mockState.unsubscribeWaba).toHaveBeenCalledWith('long_lived', '100200300');
    expect(mockState.metaUpdate).toHaveBeenCalledWith({ where: { id: 'conn_1' }, data: { status: 'revoked' } });
  });

  it('si otro número activo usa la misma cuenta de WhatsApp, no la desuscribe', async () => {
    mockState.metaFindUnique.mockResolvedValue(WHATSAPP_ROW);
    others({ onWaba: true, ofClient: false });
    const { POST } = await import('@/app/api/portal/channels/meta/disconnect/route');
    await POST(req());
    expect(mockState.unsubscribeWaba).not.toHaveBeenCalled();
    expect(mockState.revokeMetaAccess).toHaveBeenCalledTimes(1);
  });

  it('busca dependientes fuera de la propia fila, y no cuenta las conexiones manuales', async () => {
    mockState.metaFindUnique.mockResolvedValue(WHATSAPP_ROW);
    const { POST } = await import('@/app/api/portal/channels/meta/disconnect/route');
    await POST(req());
    const wheres = mockState.metaFindFirst.mock.calls.map((c) => c[0].where);
    expect(wheres).toContainEqual({ channel: 'whatsapp', wabaId: '100200300', status: 'active', NOT: { id: 'conn_1' } });
    expect(wheres).toContainEqual({ clientId: 'client_1', status: 'active', isManual: false, NOT: { id: 'conn_1' } });
  });

  it('desconectar Messenger con el WhatsApp aún activo no revoca nada ni toca ninguna cuenta', async () => {
    mockState.metaFindUnique.mockResolvedValue({ ...WHATSAPP_ROW, channel: 'messenger', externalId: 'page_1', wabaId: null });
    others({ onWaba: false, ofClient: true });
    const { POST } = await import('@/app/api/portal/channels/meta/disconnect/route');
    const res = await POST(req());
    expect(res.status).toBe(200);
    expect(mockState.revokeMetaAccess).not.toHaveBeenCalled();
    expect(mockState.unsubscribeWaba).not.toHaveBeenCalled();
  });

  it('la última conexión del cliente sí revoca, como siempre', async () => {
    mockState.metaFindUnique.mockResolvedValue(WHATSAPP_ROW);
    others({ onWaba: false, ofClient: false });
    const { POST } = await import('@/app/api/portal/channels/meta/disconnect/route');
    const res = await POST(req());
    expect(await res.json()).toEqual({ ok: true, status: 'revoked', revokedAtMeta: true });
    expect(mockState.unsubscribeWaba).toHaveBeenCalledTimes(1);
    expect(mockState.revokeMetaAccess).toHaveBeenCalledWith('long_lived');
  });
});

// =============================================================================
// 03/12/2026 — Messenger e Instagram llegan con el token de usuario del SDK,
// no con un code (Meta no deja canjear el de la variación General: 36008).
// =============================================================================
describe('POST /api/portal/channels/meta/complete-signup — token de usuario', () => {
  const PAGE = { pageId: 'page_1', pageName: 'Aurora', instagramAccountId: 'ig_1', pageAccessToken: 'pt' };

  it("flow 'pages' con accessToken: lo comprueba, no canjea ningún code y conecta las páginas", async () => {
    mockState.fetchPagesWithInstagram.mockResolvedValue([PAGE]);
    const { POST } = await import('@/app/api/portal/channels/meta/complete-signup/route');
    const res = await POST(jsonRequest({ accessToken: 'tok_usuario', flow: 'pages' }));
    expect(res.status).toBe(200);
    expect(mockState.verifyBrowserUserToken).toHaveBeenCalledWith('tok_usuario');
    expect(mockState.exchangeCodeForToken).not.toHaveBeenCalled();
    expect(mockState.exchangeForLongLivedToken).toHaveBeenCalledWith('tok_usuario');
    const body = await res.json();
    expect(body.connected.map((c: { channel: string }) => c.channel)).toEqual(['messenger', 'instagram']);
  });

  it('un token que no es de esta app (o no es válido): 400 y no se guarda nada', async () => {
    mockState.verifyBrowserUserToken.mockResolvedValue(false);
    const { POST } = await import('@/app/api/portal/channels/meta/complete-signup/route');
    const res = await POST(jsonRequest({ accessToken: 'tok_ajeno', flow: 'pages' }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'invalid_user_token' });
    expect(mockState.exchangeForLongLivedToken).not.toHaveBeenCalled();
    expect(mockState.metaUpsert).not.toHaveBeenCalled();
  });

  it('accessToken exige un flujo; en el de WhatsApp, además el aviso FINISH', async () => {
    const { POST } = await import('@/app/api/portal/channels/meta/complete-signup/route');
    for (const body of [
      { accessToken: 'tok', whatsapp: { wabaId: '1', phoneNumberId: '2' } },
      { accessToken: 'tok', flow: 'whatsapp' },
    ]) {
      const res = await POST(jsonRequest(body));
      expect(res.status).toBe(400);
      expect((await res.json()).error).toBe('invalid_body');
    }
    expect(mockState.verifyBrowserUserToken).not.toHaveBeenCalled();
  });

  it('o code o accessToken: ni los dos ni ninguno', async () => {
    const { POST } = await import('@/app/api/portal/channels/meta/complete-signup/route');
    expect((await POST(jsonRequest({ code: 'c', accessToken: 't', flow: 'pages' }))).status).toBe(400);
    expect((await POST(jsonRequest({ flow: 'pages' }))).status).toBe(400);
    expect(mockState.exchangeCodeForToken).not.toHaveBeenCalled();
    expect(mockState.verifyBrowserUserToken).not.toHaveBeenCalled();
  });

  it('con una tarifa solo de WhatsApp no comprueba ni usa el token', async () => {
    mockState.getAllowedChannelsForClient.mockResolvedValue(['whatsapp']);
    const { POST } = await import('@/app/api/portal/channels/meta/complete-signup/route');
    const res = await POST(jsonRequest({ accessToken: 'tok', flow: 'pages' }));
    expect(res.status).toBe(403);
    expect(mockState.verifyBrowserUserToken).not.toHaveBeenCalled();
  });
});

describe('POST /api/portal/channels/meta/complete-signup — alta de WhatsApp de punta a punta (10/12/2026)', () => {
  const WHATSAPP = { wabaId: '100200300', phoneNumberId: '400500600' };

  it('registra el número en la Cloud API con el PIN derivado del número', async () => {
    const { POST } = await import('@/app/api/portal/channels/meta/complete-signup/route');
    const res = await POST(jsonRequest({ code: 'auth_code', flow: 'whatsapp', whatsapp: WHATSAPP }));
    expect(res.status).toBe(200);
    expect(mockState.deriveWhatsAppTwoStepPin).toHaveBeenCalledWith('400500600');
    expect(mockState.registerPhoneNumber).toHaveBeenCalledWith('long_lived', '400500600', '123456');
    expect(mockState.deliverChannelEvent).toHaveBeenCalledTimes(1);
  });

  it('no vuelve a registrar un número que Meta ya da por registrado (CLOUD_API)', async () => {
    mockState.getPhoneNumberInfo.mockResolvedValue({ ok: true, data: { display_phone_number: '+34600112233', platform_type: 'CLOUD_API' } });
    const { POST } = await import('@/app/api/portal/channels/meta/complete-signup/route');
    const res = await POST(jsonRequest({ code: 'auth_code', flow: 'whatsapp', whatsapp: WHATSAPP }));
    expect(res.status).toBe(200);
    expect(mockState.registerPhoneNumber).not.toHaveBeenCalled();
  });

  it('si el registro falla: 502, la fila queda en needs_reconnect con el motivo y no se avisa de conexión', async () => {
    mockState.registerPhoneNumber.mockResolvedValue({ ok: false, error: 'Two step verification PIN Mismatch', code: 133005 });
    const { POST } = await import('@/app/api/portal/channels/meta/complete-signup/route');
    const res = await POST(jsonRequest({ code: 'auth_code', flow: 'whatsapp', whatsapp: WHATSAPP }));
    expect(res.status).toBe(502);
    const body = await res.json();
    expect(body.error).toBe('whatsapp_register_failed');
    expect(body.detail).toBeUndefined();
    expect(body.connected).toEqual([]);
    expect(mockState.metaUpdate).toHaveBeenCalledWith({
      where: { id: 'conn_1' },
      data: { status: 'needs_reconnect', lastSyncError: 'register: Two step verification PIN Mismatch' },
    });
    expect(mockState.deliverChannelEvent).not.toHaveBeenCalled();
  });

  it('dice cuándo Meta ha bloqueado los intentos de registro (133016)', async () => {
    mockState.registerPhoneNumber.mockResolvedValue({ ok: false, error: 'rate limit', code: 133016 });
    const { POST } = await import('@/app/api/portal/channels/meta/complete-signup/route');
    const res = await POST(jsonRequest({ code: 'auth_code', flow: 'whatsapp', whatsapp: WHATSAPP }));
    expect(res.status).toBe(502);
    expect((await res.json()).detail).toBe('rate_limited');
  });

  it('el flujo de páginas nunca registra nada', async () => {
    mockState.fetchPagesWithInstagram.mockResolvedValue([
      { pageId: 'page_1', pageName: 'Aurora', instagramAccountId: 'ig_1', pageAccessToken: 'pt' },
    ]);
    const { POST } = await import('@/app/api/portal/channels/meta/complete-signup/route');
    const res = await POST(jsonRequest({ accessToken: 'tok', flow: 'pages' }));
    expect(res.status).toBe(200);
    expect(mockState.registerPhoneNumber).not.toHaveBeenCalled();
  });

  describe('sin el aviso de la ventana: el número sale de las cuentas concedidas', () => {
    const inspectedWith = (wabaIds: string[]) => ({
      isValid: true,
      expiresAt: new Date(Date.now() + 60 * 86_400_000),
      type: 'USER',
      scopes: [],
      whatsappWabaIds: wabaIds,
    });

    it('con un solo número en la cuenta concedida, conecta y registra ese', async () => {
      mockState.inspectAccessToken.mockResolvedValue(inspectedWith(['100200300']));
      const { POST } = await import('@/app/api/portal/channels/meta/complete-signup/route');
      const res = await POST(jsonRequest({ code: 'auth_code', flow: 'whatsapp' }));
      expect(res.status).toBe(200);
      expect((await res.json()).connected.map((c: { externalId: string }) => c.externalId)).toEqual(['400500600']);
      expect(mockState.registerPhoneNumber).toHaveBeenCalledWith('long_lived', '400500600', '123456');
    });

    it('con uno ya conectado y otro nuevo, elige el nuevo', async () => {
      mockState.inspectAccessToken.mockResolvedValue(inspectedWith(['100200300']));
      mockState.getPhoneNumbersForWaba.mockResolvedValue({
        ok: true,
        data: { data: [{ id: '400500600' }, { id: '700800900' }] },
      });
      mockState.metaFindMany.mockResolvedValue([{ externalId: '400500600' }]);
      const { POST } = await import('@/app/api/portal/channels/meta/complete-signup/route');
      const res = await POST(jsonRequest({ code: 'auth_code', flow: 'whatsapp' }));
      expect(res.status).toBe(200);
      expect((await res.json()).connected.map((c: { externalId: string }) => c.externalId)).toEqual(['700800900']);
    });

    it('con varios números nuevos no adivina: 400 sin guardar nada', async () => {
      mockState.inspectAccessToken.mockResolvedValue(inspectedWith(['100200300']));
      mockState.getPhoneNumbersForWaba.mockResolvedValue({
        ok: true,
        data: { data: [{ id: '400500600' }, { id: '700800900' }] },
      });
      const { POST } = await import('@/app/api/portal/channels/meta/complete-signup/route');
      const res = await POST(jsonRequest({ code: 'auth_code', flow: 'whatsapp' }));
      expect(res.status).toBe(400);
      expect((await res.json()).error).toBe('whatsapp_signup_incomplete');
      expect(mockState.metaUpsert).not.toHaveBeenCalled();
    });
  });

  it('token de usuario con el aviso FINISH: lo comprueba, no canjea code y conecta el número', async () => {
    const { POST } = await import('@/app/api/portal/channels/meta/complete-signup/route');
    const res = await POST(jsonRequest({ accessToken: 'tok_usuario', flow: 'whatsapp', whatsapp: WHATSAPP }));
    expect(res.status).toBe(200);
    expect(mockState.verifyBrowserUserToken).toHaveBeenCalledWith('tok_usuario');
    expect(mockState.exchangeCodeForToken).not.toHaveBeenCalled();
    expect(mockState.registerPhoneNumber).toHaveBeenCalledWith('long_lived', '400500600', '123456');
  });
});
