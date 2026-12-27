// 26/12/2026 — /api/internal/channels/web/reply contesta lo que llega por el
// webhook público del flujo antiguo de n8n: tiene que pasar por la lista de webs
// y los límites de la ruta pública, o es la puerta de atrás de los dos.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';

const s = vi.hoisted(() => ({ embed: vi.fn(), reply: vi.fn() }));
vi.mock('@/lib/prisma', () => ({ isDatabaseConfigured: true, prisma: { chatWebEmbed: { findUnique: s.embed } } }));
vi.mock('@/lib/client-product-access', () => ({ resolveChatbotForChannel: async () => null }));
vi.mock('@/lib/chatbot-conversation', () => ({ replyToIncomingMessage: s.reply }));

import { POST as internalPOST } from '@/app/api/internal/channels/web/reply/route';
import { POST as publicPOST } from '@/app/api/public/channels/web/message/route';

const call = (body: Record<string, unknown>) =>
  internalPOST(
    new NextRequest('https://portal.test/api/internal/channels/web/reply', {
      method: 'POST',
      headers: { 'x-kairikos-internal-key': 'clave-de-prueba' },
      body: JSON.stringify({ sessionId: 'ses-1', text: 'hola', ...body }),
    }),
  );

beforeEach(() => {
  vi.stubEnv('PORTAL_API_KEY', 'clave-de-prueba');
  s.embed.mockReset().mockResolvedValue({ clientId: 'c1', clientProductId: null, tenantId: null, status: 'active', allowedOrigins: ['https://buena.es'] });
  s.reply.mockReset().mockResolvedValue({ ok: true, conversationId: 'v1', reply: 'Hola', escalate: false });
});
afterEach(() => vi.unstubAllEnvs());

describe('widget con lista de webs', () => {
  it.each([
    ['sin origen (el flujo desplegado no lo manda)', undefined],
    ['desde otra web', 'https://otra.es'],
    ['con un origen imposible', 'https://buena.es\n'.repeat(2)],
  ])('%s: 403 y no se gasta IA', async (label, origin) => {
    const res = await call({ publicToken: `wgt_${label}`, ...(origin ? { origin } : {}) });
    expect(res.status).toBe(403);
    expect(s.reply).not.toHaveBeenCalled();
  });

  it('desde su web, contesta', async () => {
    expect((await call({ publicToken: 'wgt_ok', origin: 'https://buena.es' })).status).toBe(200);
  });
});

describe('límites', () => {
  beforeEach(() => s.embed.mockResolvedValue({ clientId: 'c1', clientProductId: null, tenantId: null, status: 'active', allowedOrigins: [] }));

  it('sin IP del visitante, todos comparten el cupo de uno', async () => {
    const codes: number[] = [];
    for (let i = 0; i < 12; i++) codes.push((await call({ publicToken: 'wgt_flood' })).status);
    expect(codes.filter((c) => c === 200)).toHaveLength(10);
    expect(codes.at(-1)).toBe(429);
  });

  it('el cupo del widget es el mismo por las dos puertas', async () => {
    for (let i = 0; i < 20; i++) await call({ publicToken: 'wgt_compartido', clientIp: `10.0.0.${i}` });
    const res = await publicPOST(
      new NextRequest('https://portal.test/api/public/channels/web/message', {
        method: 'POST',
        headers: { 'x-real-ip': '10.0.1.1' },
        body: JSON.stringify({ publicToken: 'wgt_compartido', sessionId: 'ses-2', message: 'hola' }),
      }),
    );
    expect(res.status).toBe(429);
  });
});
