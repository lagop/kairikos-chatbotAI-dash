// =============================================================================
// 03/12/2026 — GET/POST /api/webhooks/meta: Meta directo al portal, sin n8n.
// =============================================================================

import { createHmac } from 'node:crypto';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const mockState = vi.hoisted(() => ({
  isDatabaseConfigured: true,
  credentials: vi.fn(),
  process: vi.fn(),
  logError: vi.fn(),
  afterCallbacks: [] as Array<() => Promise<void> | void>,
}));

vi.mock('next/server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('next/server')>();
  return { ...actual, after: (fn: () => Promise<void> | void) => mockState.afterCallbacks.push(fn) };
});
vi.mock('@/lib/prisma', () => ({
  get isDatabaseConfigured() {
    return mockState.isDatabaseConfigured;
  },
  prisma: {},
}));
vi.mock('@/lib/meta-credentials', () => ({
  resolveActiveMetaCredentials: (...args: unknown[]) => mockState.credentials(...args),
}));
vi.mock('@/lib/meta-channel-inbound', () => ({ replyOnMetaChannel: vi.fn(), sendOnMetaChannel: vi.fn() }));
vi.mock('@/lib/recall-whatsapp-inbound', () => ({ handleRecallWhatsappMessage: vi.fn() }));
vi.mock('@/lib/observability', () => ({ logError: (...args: unknown[]) => mockState.logError(...args) }));
vi.mock('@/lib/meta-webhook', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/meta-webhook')>();
  return { ...actual, processMetaInboundEvent: (...args: unknown[]) => mockState.process(...args) };
});

import { GET, POST } from '@/app/api/webhooks/meta/route';
import { deriveMetaWebhookVerifyToken } from '@/lib/meta-webhook';

const SECRET = 'app_secret_123';
const URL_BASE = 'https://portal.kairikos.cloud/api/webhooks/meta';

const message = {
  object: 'page',
  entry: [
    {
      id: 'page_1',
      messaging: [
        { sender: { id: 'psid_1' }, recipient: { id: 'page_1' }, message: { mid: 'm_1', text: 'Hola' } },
        { sender: { id: 'psid_1' }, recipient: { id: 'page_1' }, message: { mid: 'm_2', text: '¿Abrís hoy?' } },
      ],
    },
  ],
};

function signed(body: unknown, secret = SECRET): NextRequest {
  const raw = typeof body === 'string' ? body : JSON.stringify(body);
  return new NextRequest(URL_BASE, {
    method: 'POST',
    body: raw,
    headers: {
      'content-type': 'application/json',
      'x-hub-signature-256': `sha256=${createHmac('sha256', secret).update(raw, 'utf8').digest('hex')}`,
    },
  });
}

async function runAfter() {
  for (const fn of mockState.afterCallbacks.splice(0)) await fn();
}

beforeEach(() => {
  mockState.isDatabaseConfigured = true;
  mockState.credentials.mockReset().mockResolvedValue({ appId: 'app_1', appSecret: SECRET });
  mockState.process.mockReset().mockResolvedValue({ status: 'sent', messageId: 'x' });
  mockState.logError.mockReset();
  mockState.afterCallbacks.length = 0;
});

describe('GET /api/webhooks/meta — handshake', () => {
  it('devuelve el challenge en texto plano con el token derivado', async () => {
    const token = deriveMetaWebhookVerifyToken(SECRET);
    const res = await GET(new NextRequest(`${URL_BASE}?hub.mode=subscribe&hub.verify_token=${token}&hub.challenge=987`));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/plain');
    expect(await res.text()).toBe('987');
  });

  it('403 con otro token o sin hub.mode=subscribe', async () => {
    const token = deriveMetaWebhookVerifyToken(SECRET);
    expect((await GET(new NextRequest(`${URL_BASE}?hub.mode=subscribe&hub.verify_token=malo&hub.challenge=1`))).status).toBe(403);
    expect((await GET(new NextRequest(`${URL_BASE}?hub.mode=otra&hub.verify_token=${token}&hub.challenge=1`))).status).toBe(403);
  });

  it('503 sin credenciales de Meta', async () => {
    mockState.credentials.mockResolvedValue(null);
    expect((await GET(new NextRequest(`${URL_BASE}?hub.mode=subscribe&hub.verify_token=x`))).status).toBe(503);
  });
});

describe('POST /api/webhooks/meta — avisos', () => {
  it('firma válida: 200 al momento y cada mensaje se procesa después, en orden', async () => {
    const res = await POST(signed(message));
    expect(res.status).toBe(200);
    expect(mockState.process).not.toHaveBeenCalled();
    await runAfter();
    expect(mockState.process).toHaveBeenCalledTimes(2);
    expect(mockState.process.mock.calls.map((c) => (c[1] as { messageId: string }).messageId)).toEqual(['m_1', 'm_2']);
  });

  it('firma inválida o ausente: 403 y no se procesa nada', async () => {
    expect((await POST(signed(message, 'otro_secreto'))).status).toBe(403);
    const unsigned = new NextRequest(URL_BASE, { method: 'POST', body: JSON.stringify(message) });
    expect((await POST(unsigned)).status).toBe(403);
    await runAfter();
    expect(mockState.process).not.toHaveBeenCalled();
    expect(mockState.logError).toHaveBeenCalledWith('meta_webhook.bad_signature', expect.any(Error), expect.any(Object), 'warn');
  });

  it('un aviso sin mensajes (estados, lecturas) responde 200 sin programar nada', async () => {
    const res = await POST(signed({ object: 'page', entry: [{ id: 'page_1', messaging: [{ read: {} }] }] }));
    expect(res.status).toBe(200);
    expect(mockState.afterCallbacks).toHaveLength(0);
  });

  it('JSON roto pero bien firmado: 400', async () => {
    expect((await POST(signed('{no es json'))).status).toBe(400);
  });

  it('sin credenciales o sin base de datos: 503 para que Meta reintente', async () => {
    mockState.credentials.mockResolvedValue(null);
    expect((await POST(signed(message))).status).toBe(503);
    mockState.isDatabaseConfigured = false;
    expect((await POST(signed(message))).status).toBe(503);
    expect(mockState.process).not.toHaveBeenCalled();
  });
});
