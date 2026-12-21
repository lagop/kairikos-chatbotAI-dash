import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NextRequest } from 'next/server';

const m = vi.hoisted(() => ({ auth: vi.fn(), failure: vi.fn(), convert: vi.fn(), logError: vi.fn() }));
vi.mock('@/lib/internal-auth', () => ({
  authenticateInternalRequest: (...a: unknown[]) => m.auth(...a),
  internalAuthFailureResponse: (...a: unknown[]) => m.failure(...a),
}));
vi.mock('@/lib/prisma', () => ({ prisma: {} }));
vi.mock('@/lib/observability', () => ({ logError: (...a: unknown[]) => m.logError(...a) }));
vi.mock('@/lib/personal-text-conversion', async (orig) => ({
  ...(await orig<typeof import('@/lib/personal-text-conversion')>()),
  convertPersonalTexts: (...a: unknown[]) => m.convert(...a),
}));

import { POST } from '@/app/api/internal/personal-text-conversion/route';
import { ConversionRefusedError } from '@/lib/personal-text-conversion';

const req = (body: unknown) => ({ json: async () => body }) as unknown as NextRequest;

beforeEach(() => {
  for (const fn of Object.values(m)) fn.mockReset();
  m.auth.mockReturnValue({ ok: true });
  m.failure.mockReturnValue(null);
  m.convert.mockResolvedValue({ mode: 'seal', dryRun: true, done: true, keyId: 'k', fields: {} });
  vi.spyOn(console, 'info').mockImplementation(() => {});
});

describe('POST /api/internal/personal-text-conversion', () => {
  it('sin la clave interna no hace nada', async () => {
    m.failure.mockReturnValue(new Response(null, { status: 401 }));
    expect((await POST(req({ mode: 'seal' }))).status).toBe(401);
    expect(m.convert).not.toHaveBeenCalled();
  });

  it('por defecto es un ensayo: hay que pedir dryRun false', async () => {
    await POST(req({ mode: 'seal' }));
    expect(m.convert.mock.calls[0][1]).toMatchObject({ mode: 'seal', dryRun: true });
  });

  it('un modo que no existe no llega a la base', async () => {
    expect((await POST(req({ mode: 'borrar' }))).status).toBe(400);
    expect(m.convert).not.toHaveBeenCalled();
  });

  it('si se niega, dice por qué con un 409', async () => {
    m.convert.mockRejectedValue(new ConversionRefusedError('writes_on'));
    const res = await POST(req({ mode: 'unseal', dryRun: false }));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'refused', reason: 'writes_on' });
  });
});
