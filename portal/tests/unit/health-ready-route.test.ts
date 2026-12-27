import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const h = vi.hoisted(() => ({ query: vi.fn(), configured: true }));
vi.mock('@/lib/prisma', () => ({
  get isDatabaseConfigured() {
    return h.configured;
  },
  prisma: { $queryRaw: () => h.query() },
}));
vi.mock('@/lib/observability', () => ({ logError: vi.fn() }));

import { GET } from '@/app/api/health/ready/route';
import { GET as live } from '@/app/api/health/route';

beforeEach(() => {
  h.configured = true;
  h.query.mockReset().mockResolvedValue([{ one: 1 }]);
});
afterEach(() => vi.useRealTimers());

describe('GET /api/health/ready', () => {
  it('200 cuando la base contesta', async () => {
    expect((await GET()).status).toBe(200);
  });

  it('503 sin decir por qué cuando falla o no está configurada', async () => {
    h.query.mockRejectedValue(new Error('password authentication failed for user "kairikos"'));
    const res = await GET();
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ status: 'unavailable' });
    h.configured = false;
    expect((await GET()).status).toBe(503);
  });

  it('503 a los dos segundos si la base no contesta', async () => {
    vi.useFakeTimers();
    h.query.mockReturnValue(new Promise(() => {}));
    const pending = GET();
    await vi.advanceTimersByTimeAsync(2_000);
    expect((await pending).status).toBe(503);
  });

  // Un 503 aquí haría que Traefik retirara el contenedor entero.
  it('/api/health sigue en 200 aunque la base esté caída', async () => {
    h.query.mockRejectedValue(new Error('down'));
    expect((await live()).status).toBe(200);
    expect(h.query).not.toHaveBeenCalled();
  });
});
