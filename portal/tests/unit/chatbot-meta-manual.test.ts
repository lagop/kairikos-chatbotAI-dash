// =============================================================================
// 02/12/2026 — conexión manual del WhatsApp de un chatbot desde el admin:
//   lib/chatbot-meta-manual.ts (connectChatbotWhatsappManually)
//   POST /api/admin/portal/clients/[id]/chatbot-whatsapp-manual
// =============================================================================

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { NextRequest } from 'next/server';
import type { PrismaClient } from '@prisma/client';

const mockState = vi.hoisted(() => ({
  resolveContractedInstance: vi.fn(),
  getAllowedChannelsForClient: vi.fn(),
  inspectAccessToken: vi.fn(),
  encryptMetaToken: vi.fn(),
  subscribeWaba: vi.fn(),
  getPhoneNumbersForWaba: vi.fn(),
  getPhoneNumberInfo: vi.fn(),
  registerPhoneNumber: vi.fn(),
  deliverChannelEvent: vi.fn(),
  logError: vi.fn(),
  // Ruta
  authenticateAdminRequest: vi.fn(),
  requireTotpStepUp: vi.fn(),
}));

vi.mock('@/lib/client-product-access', () => ({
  resolveContractedInstance: (...a: unknown[]) => mockState.resolveContractedInstance(...a),
}));
vi.mock('@/lib/channel-access', () => ({
  getAllowedChannelsForClient: (...a: unknown[]) => mockState.getAllowedChannelsForClient(...a),
}));
vi.mock('@/lib/meta-business', () => ({
  inspectAccessToken: (...a: unknown[]) => mockState.inspectAccessToken(...a),
  encryptMetaToken: (...a: unknown[]) => mockState.encryptMetaToken(...a),
}));
vi.mock('@/lib/whatsapp-api', () => ({
  subscribeWaba: (...a: unknown[]) => mockState.subscribeWaba(...a),
  getPhoneNumbersForWaba: (...a: unknown[]) => mockState.getPhoneNumbersForWaba(...a),
  getPhoneNumberInfo: (...a: unknown[]) => mockState.getPhoneNumberInfo(...a),
  // Si alguien lo llamara, el test lo vería: no debe pasar nunca.
  registerPhoneNumber: (...a: unknown[]) => mockState.registerPhoneNumber(...a),
}));
vi.mock('@/lib/recall-meta', () => ({
  REQUIRED_WHATSAPP_SCOPES: ['whatsapp_business_management', 'whatsapp_business_messaging'],
}));
vi.mock('@/lib/channel-webhook', () => ({
  deliverChannelEvent: (...a: unknown[]) => mockState.deliverChannelEvent(...a),
}));
vi.mock('@/lib/observability', () => ({ logError: (...a: unknown[]) => mockState.logError(...a) }));
vi.mock('@/lib/operator-session', () => ({
  authenticateAdminRequest: (...a: unknown[]) => mockState.authenticateAdminRequest(...a),
}));
vi.mock('@/lib/operator-totp-stepup', () => ({
  requireTotpStepUp: (...a: unknown[]) => mockState.requireTotpStepUp(...a),
}));

const { db, prisma } = vi.hoisted(() => {
  const db = {
    metaFindFirst: vi.fn(),
    metaFindUnique: vi.fn(),
    metaUpsert: vi.fn(),
    metaUpdate: vi.fn(),
    cpFindUnique: vi.fn(),
    cpAuditCreate: vi.fn(),
    operatorFindUnique: vi.fn(),
  };
  const prisma = {
    metaChannelConnection: {
      findFirst: (...a: unknown[]) => db.metaFindFirst(...a),
      findUnique: (...a: unknown[]) => db.metaFindUnique(...a),
      upsert: (...a: unknown[]) => db.metaUpsert(...a),
      update: (...a: unknown[]) => db.metaUpdate(...a),
    },
    clientProduct: { findUnique: (...a: unknown[]) => db.cpFindUnique(...a) },
    clientProductAudit: { create: (...a: unknown[]) => db.cpAuditCreate(...a) },
    operator: { findUnique: (...a: unknown[]) => db.operatorFindUnique(...a) },
  };
  return { db, prisma };
});

vi.mock('@/lib/prisma', () => ({ isDatabaseConfigured: true, prisma }));

import { connectChatbotWhatsappManually } from '@/lib/chatbot-meta-manual';
import { POST } from '@/app/api/admin/portal/clients/[id]/chatbot-whatsapp-manual/route';

const CHATBOT = '33333333-3333-4333-8333-333333333333';
const TOKEN = 'EAAG-secret-system-user-token-123456';
const WABA = '111111111111111';
const PHONE = '222222222222222';
const OPERATOR = { operatorId: 'op_1', email: 'op@kairikos.com' };

function params(overrides: Record<string, unknown> = {}) {
  return {
    clientId: 'client_1',
    clientProductId: CHATBOT,
    wabaId: WABA,
    phoneNumberId: PHONE,
    accessToken: TOKEN,
    operator: OPERATOR,
    now: new Date('2026-12-02T10:00:00Z'),
    ...overrides,
  };
}

const connect = (overrides: Record<string, unknown> = {}) =>
  connectChatbotWhatsappManually(prisma as unknown as PrismaClient, params(overrides) as never);

beforeEach(() => {
  for (const fn of [...Object.values(mockState), ...Object.values(db)]) fn.mockReset();
  mockState.resolveContractedInstance.mockResolvedValue({
    clientProductId: CHATBOT,
    clientId: 'client_1',
    clientSiteId: null,
    tenantId: 'tenant_1',
    code: 'chatbot',
    tier: 'premium',
    status: 'active',
  });
  mockState.getAllowedChannelsForClient.mockResolvedValue(['web', 'telegram', 'whatsapp', 'messenger', 'instagram']);
  // Token de usuario del sistema: no caduca.
  mockState.inspectAccessToken.mockResolvedValue({
    isValid: true,
    expiresAt: null,
    type: 'SYSTEM_USER',
    scopes: ['whatsapp_business_management', 'whatsapp_business_messaging'],
  });
  mockState.encryptMetaToken.mockReturnValue({ ciphertext: Buffer.from('c'), iv: Buffer.from('i'), tag: Buffer.from('t') });
  mockState.getPhoneNumbersForWaba.mockResolvedValue({ ok: true, data: { data: [{ id: PHONE }] } });
  mockState.subscribeWaba.mockResolvedValue({ ok: true, data: { success: true } });
  mockState.getPhoneNumberInfo.mockResolvedValue({
    ok: true,
    data: { display_phone_number: '+34 922 00 00 00', verified_name: 'Kairikos', quality_rating: 'GREEN', platform_type: 'CLOUD_API' },
  });
  mockState.deliverChannelEvent.mockResolvedValue({ ok: true });
  db.metaFindFirst.mockResolvedValue(null);
  db.metaFindUnique.mockResolvedValue(null);
  db.metaUpsert.mockResolvedValue({ id: 'conn_1' });
  db.metaUpdate.mockResolvedValue({});
  db.cpFindUnique.mockResolvedValue({ productId: 'prod_chatbot_premium' });
  db.cpAuditCreate.mockResolvedValue({});
  // Ruta
  mockState.authenticateAdminRequest.mockResolvedValue({ ok: true, sessionId: 's1', operatorId: 'op_1' });
  mockState.requireTotpStepUp.mockResolvedValue({ ok: true, operatorId: 'op_1', sessionId: 's1' });
  db.operatorFindUnique.mockResolvedValue({ email: 'op@kairikos.com' });
});

describe('connectChatbotWhatsappManually', () => {
  it('conecta el número al chatbot indicado, marcado como manual, sin llamar nunca a /register', async () => {
    const result = await connect();
    expect(result).toEqual({ ok: true, connectionId: 'conn_1', displayPhoneNumber: '+34 922 00 00 00', clientProductId: CHATBOT });

    const upsert = db.metaUpsert.mock.calls[0][0];
    expect(upsert.where).toEqual({ clientId_channel_externalId: { clientId: 'client_1', channel: 'whatsapp', externalId: PHONE } });
    expect(upsert.create).toMatchObject({
      clientId: 'client_1',
      clientProductId: CHATBOT,
      tenantId: 'tenant_1',
      channel: 'whatsapp',
      wabaId: WABA,
      status: 'active',
      tokenExpiresAt: null,
      isManual: true,
    });
    expect(upsert.update).toMatchObject({ clientProductId: CHATBOT, isManual: true, isCoexistence: false, status: 'active' });
    expect(mockState.encryptMetaToken).toHaveBeenCalledWith(TOKEN);
    expect(mockState.subscribeWaba).toHaveBeenCalledWith(TOKEN, WABA);
    expect(mockState.registerPhoneNumber).not.toHaveBeenCalled();
  });

  it('avisa a n8n con el mismo evento que el alta normal, y manual: true', async () => {
    await connect();
    expect(mockState.deliverChannelEvent).toHaveBeenCalledWith({
      connectionType: 'meta',
      connectionId: 'conn_1',
      clientId: 'client_1',
      payload: { event: 'connected', channel: 'whatsapp', externalId: PHONE, label: 'WhatsApp +34 922 00 00 00', manual: true },
    });
  });

  it('deja rastro del operador en la auditoría del chatbot, sin el token', async () => {
    await connect();
    expect(db.cpAuditCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        clientProductId: CHATBOT,
        clientId: 'client_1',
        productId: 'prod_chatbot_premium',
        action: 'meta_whatsapp_manual_connected',
        actorId: 'op_1',
      }),
    });
    expect(JSON.stringify(db.cpAuditCreate.mock.calls)).not.toContain(TOKEN);
    expect(JSON.stringify(mockState.logError.mock.calls)).not.toContain(TOKEN);
  });

  it('respeta la tarifa de ESE chatbot (multi-instancia)', async () => {
    mockState.getAllowedChannelsForClient.mockResolvedValue(['web', 'telegram']);
    expect(await connect()).toEqual({ ok: false, error: 'channel_not_in_plan' });
    expect(mockState.getAllowedChannelsForClient).toHaveBeenCalledWith(prisma, 'client_1', CHATBOT);
    expect(mockState.inspectAccessToken).not.toHaveBeenCalled();
    expect(db.metaUpsert).not.toHaveBeenCalled();
  });

  it('un chatbot que no es del cliente, no está activo o es ambiguo: chatbot_not_found', async () => {
    mockState.resolveContractedInstance.mockResolvedValue(null);
    expect(await connect()).toEqual({ ok: false, error: 'chatbot_not_found' });
    expect(mockState.resolveContractedInstance).toHaveBeenCalledWith(prisma, {
      clientId: 'client_1',
      productCode: 'chatbot',
      clientProductId: CHATBOT,
    });
  });

  it('un número, un cliente: whatsapp_number_in_use si otro lo tiene activo', async () => {
    db.metaFindFirst.mockResolvedValue({ id: 'conn_otro' });
    expect(await connect()).toEqual({ ok: false, error: 'whatsapp_number_in_use' });
    expect(db.metaFindFirst.mock.calls[0][0].where).toEqual({
      channel: 'whatsapp',
      externalId: PHONE,
      status: 'active',
      NOT: { clientId: 'client_1' },
    });
    expect(db.metaUpsert).not.toHaveBeenCalled();
  });

  it('no reutiliza para el chatbot el número de la línea de recall del mismo cliente', async () => {
    db.metaFindUnique.mockResolvedValue({ id: 'conn_recall', recallSubscriptions: [{ id: 'sub_1' }] });
    expect(await connect()).toEqual({ ok: false, error: 'number_used_by_recall' });
    expect(db.metaUpsert).not.toHaveBeenCalled();
  });

  it('sin poder comprobar el token con Meta, no guarda', async () => {
    mockState.inspectAccessToken.mockResolvedValue(null);
    expect(await connect()).toEqual({ ok: false, error: 'token_not_verifiable' });
    expect(db.metaUpsert).not.toHaveBeenCalled();
  });

  it('rechaza un token inválido, uno de corta duración y uno sin permisos de WhatsApp', async () => {
    mockState.inspectAccessToken.mockResolvedValueOnce({ isValid: false, expiresAt: null, type: 'USER', scopes: [] });
    expect(await connect()).toEqual({ ok: false, error: 'token_invalid' });

    mockState.inspectAccessToken.mockResolvedValueOnce({
      isValid: true,
      expiresAt: new Date('2026-12-02T12:00:00Z'),
      type: 'USER',
      scopes: ['whatsapp_business_management', 'whatsapp_business_messaging'],
    });
    expect(await connect()).toEqual({ ok: false, error: 'short_lived_token' });

    mockState.inspectAccessToken.mockResolvedValueOnce({
      isValid: true,
      expiresAt: null,
      type: 'SYSTEM_USER',
      scopes: ['whatsapp_business_management'],
    });
    expect(await connect()).toEqual({ ok: false, error: 'missing_permissions', detail: 'whatsapp_business_messaging' });
    expect(db.metaUpsert).not.toHaveBeenCalled();
  });

  it('el número tiene que estar en esa cuenta de WhatsApp, vista con ese token', async () => {
    mockState.getPhoneNumbersForWaba.mockResolvedValueOnce({ ok: false, error: 'Unsupported get request' });
    expect(await connect()).toMatchObject({ ok: false, error: 'waba_not_accessible' });

    mockState.getPhoneNumbersForWaba.mockResolvedValueOnce({ ok: true, data: { data: [{ id: '999' }] } });
    expect(await connect()).toEqual({ ok: false, error: 'phone_not_in_waba' });
    expect(db.metaUpsert).not.toHaveBeenCalled();
  });

  it('si la suscripción de la cuenta falla, conecta igual y lo apunta en lastSyncError', async () => {
    mockState.subscribeWaba.mockResolvedValue({ ok: false, error: 'boom' });
    expect(await connect()).toMatchObject({ ok: true });
    expect(db.metaUpdate).toHaveBeenCalledWith({ where: { id: 'conn_1' }, data: { lastSyncError: 'boom' } });
  });

  it('un fallo al guardar no llega a Meta ni a n8n', async () => {
    db.metaUpsert.mockRejectedValue(new Error('db down'));
    expect(await connect()).toEqual({ ok: false, error: 'persist_failed' });
    expect(mockState.subscribeWaba).not.toHaveBeenCalled();
    expect(mockState.deliverChannelEvent).not.toHaveBeenCalled();
  });
});

describe('POST /api/admin/portal/clients/[id]/chatbot-whatsapp-manual', () => {
  const BODY = { clientProductId: CHATBOT, wabaId: WABA, phoneNumberId: PHONE, accessToken: TOKEN };
  const ctx = { params: Promise.resolve({ id: 'client_1' }) };
  const req = (body: unknown) => ({ json: async () => body }) as unknown as NextRequest;

  it('401 sin sesión de operador', async () => {
    mockState.authenticateAdminRequest.mockResolvedValueOnce({ ok: false });
    expect((await POST(req(BODY), ctx)).status).toBe(401);
    expect(db.metaUpsert).not.toHaveBeenCalled();
  });

  it('exige TOTP: guarda un token con el que se envían mensajes', async () => {
    mockState.requireTotpStepUp.mockResolvedValue({ ok: false, status: 403, error: 'totp_step_up_required' });
    const res = await POST(req(BODY), ctx);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'totp_step_up_required' });
    expect(mockState.inspectAccessToken).not.toHaveBeenCalled();
  });

  it('un cuerpo inválido no devuelve detalles (llevarían el token)', async () => {
    const res = await POST(req({ ...BODY, wabaId: 'abc' }), ctx);
    expect(res.status).toBe(400);
    expect(JSON.stringify(await res.json())).toBe('{"error":"invalid_body"}');
  });

  it('el cliente sale de la URL y el chatbot del cuerpo; nunca devuelve el token', async () => {
    const res = await POST(req(BODY), ctx);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ ok: true, connectionId: 'conn_1', clientProductId: CHATBOT, displayPhoneNumber: '+34 922 00 00 00' });
    expect(JSON.stringify(body)).not.toContain(TOKEN);
    expect(mockState.resolveContractedInstance).toHaveBeenCalledWith(prisma, {
      clientId: 'client_1',
      productCode: 'chatbot',
      clientProductId: CHATBOT,
    });
  });

  it('sin clientProductId vale solo si el cliente tiene un chatbot (lo decide resolveContractedInstance)', async () => {
    const { clientProductId: _omit, ...withoutChatbot } = BODY;
    await POST(req(withoutChatbot), ctx);
    expect(mockState.resolveContractedInstance).toHaveBeenCalledWith(prisma, expect.objectContaining({ clientProductId: null }));
  });

  it('traduce los errores del lib a códigos HTTP', async () => {
    db.metaFindFirst.mockResolvedValue({ id: 'conn_otro' });
    let res = await POST(req(BODY), ctx);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'whatsapp_number_in_use' });

    db.metaFindFirst.mockResolvedValue(null);
    mockState.getAllowedChannelsForClient.mockResolvedValue(['web']);
    res = await POST(req(BODY), ctx);
    expect(res.status).toBe(403);

    mockState.resolveContractedInstance.mockResolvedValue(null);
    res = await POST(req(BODY), ctx);
    expect(res.status).toBe(404);
  });
});
