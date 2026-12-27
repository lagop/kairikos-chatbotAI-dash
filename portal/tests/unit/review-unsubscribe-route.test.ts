// 26/12/2026 — /api/public/baja-resenas/[token]: el GET solo pregunta; da de
// baja el POST, y contesta lo mismo con un testigo inventado.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const optOut = vi.hoisted(() => vi.fn());
vi.mock('@/lib/prisma', () => ({ prisma: {}, isDatabaseConfigured: true }));
vi.mock('@/lib/observability', () => ({ logError: vi.fn() }));
vi.mock('@/lib/review-request-campaign', () => ({ optOutByReviewToken: (...a: unknown[]) => optOut(...a) }));

import { GET, POST } from '@/app/api/public/baja-resenas/[token]/route';

const TOKEN = 'b'.repeat(32);
const post = (token = TOKEN) =>
  POST(new NextRequest(`https://portal.test/api/public/baja-resenas/${token}`, { method: 'POST' }), {
    params: Promise.resolve({ token }),
  });

beforeEach(() => {
  // Con llaves: devolver el mock haría que vitest lo llamara como limpieza.
  optOut.mockReset().mockResolvedValue({ ok: true });
});

describe('baja de las peticiones de reseña', () => {
  it('abrir el enlace no da de baja (lo abren los antivirus): enseña un formulario POST', async () => {
    const html = await (await GET()).text();
    expect(html).toContain('<form method="post">');
    expect(optOut).not.toHaveBeenCalled();
  });

  it('el POST apunta la baja', async () => {
    const res = await post();
    expect(res.status).toBe(200);
    expect(optOut.mock.calls[0][1]).toBe(TOKEN);
  });

  it('misma respuesta si el testigo no existe', async () => {
    const good = await (await post()).text();
    optOut.mockResolvedValue({ ok: false });
    expect(await (await post('inventado')).text()).toBe(good);
  });

  it('si no se ha podido apuntar, no dice que está hecho', async () => {
    optOut.mockRejectedValue(new Error('db'));
    const res = await post();
    expect(res.status).toBe(503);
    expect(await res.text()).not.toContain('Hecho');
  });
});
