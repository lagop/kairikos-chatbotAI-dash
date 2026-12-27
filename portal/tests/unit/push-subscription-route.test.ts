// 26/12/2026 — la URL que se guarda aquí la llama luego el servidor en cada
// aviso: solo puede ser de un servicio push de verdad.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { NextRequest } from 'next/server';

const s = vi.hoisted(() => ({ upsert: vi.fn(), findMany: vi.fn(), deleteMany: vi.fn(), remove: vi.fn() }));
vi.mock('@/lib/prisma', () => ({
  isDatabaseConfigured: true,
  prisma: {
    chatbotClient: { findUnique: async () => ({ tenantId: null }) },
    pushSubscription: { upsert: s.upsert, findMany: s.findMany, deleteMany: s.deleteMany, delete: s.remove },
  },
}));
vi.mock('@/lib/session', () => ({ getSession: async () => ({ hasClientAccess: true, email: 'a@b.es' }) }));
vi.mock('@/lib/portal-session', () => ({ resolveClientFromSession: async () => ({ clientId: 'c1' }) }));
vi.mock('@/lib/observability', () => ({ logError: vi.fn() }));

import { POST } from '@/app/api/portal/push/subscription/route';
import { isAllowedPushEndpoint, MAX_PUSH_DEVICES_PER_CLIENT, sendPushToClient } from '@/lib/push-notifications';
import { prisma } from '@/lib/prisma';

const post = (endpoint: string) =>
  POST({ json: async () => ({ endpoint, keys: { p256dh: 'k', auth: 'a' } }), headers: new Headers() } as unknown as NextRequest);

beforeEach(() => {
  vi.stubEnv('VAPID_PUBLIC_KEY', 'pub');
  vi.stubEnv('VAPID_PRIVATE_KEY', 'priv');
  vi.stubEnv('VAPID_SUBJECT', 'mailto:a@b.es');
  s.upsert.mockReset().mockResolvedValue({});
  s.findMany.mockReset().mockResolvedValue([]);
  s.deleteMany.mockReset().mockResolvedValue({ count: 0 });
  s.remove.mockReset().mockResolvedValue({});
});

describe('isAllowedPushEndpoint', () => {
  it.each([
    'https://fcm.googleapis.com/fcm/send/abc',
    'https://updates.push.services.mozilla.com/wpush/v2/x',
    'https://db5p.notify.windows.com/w/?token=x',
    'https://web.push.apple.com/QOe',
  ])('acepta %s', (u) => expect(isAllowedPushEndpoint(u)).toBe(true));

  it.each([
    'https://169.254.169.254/latest/meta-data',
    'https://n8n:5678/rest',
    'http://fcm.googleapis.com/x',
    'https://fcm.googleapis.com.malo.example/x',
    'https://fcm.googleapis.com@malo.example/x',
    'https://malopush.apple.com/x',
    'https://fcm.googleapis.com:8443/x',
    'no-es-una-url',
  ])('rechaza %s', (u) => expect(isAllowedPushEndpoint(u)).toBe(false));
});

describe('POST /api/portal/push/subscription', () => {
  it('una dirección cualquiera no se guarda', async () => {
    expect((await post('https://victima.example/webhook')).status).toBe(400);
    expect(s.upsert).not.toHaveBeenCalled();
  });

  it('pasado el tope quita los más antiguos del cliente, no el nuevo', async () => {
    s.findMany.mockResolvedValue([{ id: 'viejo' }]);
    const endpoint = 'https://fcm.googleapis.com/fcm/send/nuevo';
    expect((await post(endpoint)).status).toBe(200);
    expect(s.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { clientId: 'c1', endpoint: { not: endpoint } }, skip: MAX_PUSH_DEVICES_PER_CLIENT - 1 }),
    );
    expect(s.deleteMany).toHaveBeenCalledWith({ where: { clientId: 'c1', id: { in: ['viejo'] } } });
  });
});

it('una fila antigua con una dirección ajena no se llama: se borra', async () => {
  s.findMany.mockResolvedValue([{ id: 's1', endpoint: 'https://victima.example/', p256dh: 'k', auth: 'a' }]);
  const send = vi.fn();
  const r = await sendPushToClient(prisma, 'c1', { title: 't', body: 'b', url: '/portal' }, { send: send as never });
  expect(send).not.toHaveBeenCalled();
  expect(r).toMatchObject({ sent: 0, pruned: 1 });
});
