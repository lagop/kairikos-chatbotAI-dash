// 26/12/2026 — la respuesta no puede decir qué correos son de un operador: ni
// por el código (antes, 500 solo si existía y fallaba el envío) ni por el tiempo.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { NextRequest } from 'next/server';

const s = vi.hoisted(() => ({ find: vi.fn(), send: vi.fn(), burn: vi.fn(), logError: vi.fn() }));
vi.mock('@/lib/prisma', () => ({
  isDatabaseConfigured: true,
  prisma: {
    operator: { findUnique: s.find },
    passwordResetToken: { updateMany: s.burn, create: async () => ({}) },
  },
}));
vi.mock('@/lib/auth-email', () => ({ sendEmail: s.send, buildPasswordResetHtml: () => '' }));
vi.mock('@/lib/observability', () => ({ logError: s.logError }));

import { POST } from '@/app/api/operator/forgot-password/route';

let ip = 0;
const req = (email: string) =>
  ({ json: async () => ({ email }), headers: new Headers({ 'x-real-ip': `198.51.100.${++ip}` }) }) as unknown as NextRequest;

beforeEach(() => {
  s.find.mockReset().mockResolvedValue({ id: 'op1', email: 'a@k.com', isActive: true });
  s.send.mockReset().mockResolvedValue(undefined);
  s.burn.mockReset().mockResolvedValue({ count: 1 });
  s.logError.mockReset();
});

describe('POST /api/operator/forgot-password', () => {
  it('existe y el envío falla, existe y se cuelga, o no existe: misma respuesta', async () => {
    s.send.mockRejectedValueOnce(new Error('resend caído'));
    const failed = await POST(req('uno@k.com'));
    await vi.waitFor(() => expect(s.logError).toHaveBeenCalled());
    // El token del correo que no salió queda quemado.
    expect(s.burn).toHaveBeenLastCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ tokenHash: expect.any(String) }) }),
    );
    s.send.mockReturnValueOnce(new Promise(() => undefined));
    const hung = await POST(req('dos@k.com'));
    s.find.mockResolvedValue(null);
    const unknown = await POST(req('tres@k.com'));
    for (const res of [failed, hung, unknown]) {
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true });
    }
  });
});
