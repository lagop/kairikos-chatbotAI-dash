// =============================================================================
// 26/12/2026 — lo común de /api/cron/*: no solaparse consigo mismo, y que un
// fallo avise por correo una vez al día sin lanzar nunca.
// =============================================================================

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { NextRequest } from 'next/server';

const h = vi.hoisted(() => ({
  create: vi.fn(),
  del: vi.fn(),
  recipients: vi.fn(),
  send: vi.fn(),
}));

vi.mock('@/lib/prisma', () => ({
  isDatabaseConfigured: true,
  prisma: { operatorNotification: { create: (a: unknown) => h.create(a), delete: (a: unknown) => h.del(a) } },
}));
vi.mock('@/lib/operator-alert-settings', () => ({ getOperatorAlertRecipients: () => h.recipients() }));
vi.mock('@/lib/operator-notify', async () => ({
  ...(await vi.importActual<typeof import('@/lib/operator-notify')>('@/lib/operator-notify')),
  sendOperatorNotification: (a: unknown) => h.send(a),
}));
vi.mock('@/lib/observability', () => ({ logError: vi.fn() }));

import { cronRoute } from '@/lib/cron-route';
import { dueEvery, RetryLater } from '@/lib/tick-cadence';

const req = (auth = 'Bearer s') => ({ headers: new Headers({ authorization: auth }) }) as unknown as NextRequest;

beforeEach(() => {
  vi.stubEnv('CRON_SECRET', 's');
  vi.stubEnv('KAIRIKOS_NOTIFY_KINDS', '');
  h.create.mockReset().mockResolvedValue({ id: 'n1' });
  h.del.mockReset().mockResolvedValue({});
  h.recipients.mockReset().mockResolvedValue([{ email: 'ops@example.com' }]);
  h.send.mockReset().mockResolvedValue({ ok: true, messageId: 'm' });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe('cronRoute', () => {
  it('sin el secreto, 401 y no corre nada', async () => {
    const handler = vi.fn();
    expect((await cronRoute('a', handler)(req('Bearer otro'))).status).toBe(401);
    expect(handler).not.toHaveBeenCalled();
  });

  it('sin lo que necesita, 503', async () => {
    expect((await cronRoute('a', async () => ({}), { ready: async () => false })(req())).status).toBe(503);
  });

  it('la segunda llamada, con la primera en marcha, se va sin hacer nada', async () => {
    let finish!: () => void;
    const handler = vi.fn(() => new Promise<object>((resolve) => (finish = () => resolve({ hecho: true }))));
    const GET = cronRoute('solape', handler);
    const first = GET(req());
    await vi.waitFor(() => expect(handler).toHaveBeenCalled());
    expect(await (await GET(req())).json()).toEqual({ ok: true, skipped: 'already_running' });
    finish();
    expect(await (await first).json()).toEqual({ hecho: true });

    const third = GET(req());
    await vi.waitFor(() => expect(handler).toHaveBeenCalledTimes(2));
    finish();
    await third;
  });

  it('una pasada atascada media hora no apaga el cron', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const handler = vi.fn().mockReturnValueOnce(new Promise(() => {})).mockResolvedValue({ ok: true });
    const GET = cronRoute('atascado', handler);
    void GET(req());
    await vi.waitFor(() => expect(handler).toHaveBeenCalledTimes(1));
    vi.setSystemTime(Date.now() + 31 * 60_000);
    expect(await (await GET(req())).json()).toEqual({ ok: true });
  });

  it('si lanza, 500 y un correo', async () => {
    const res = await cronRoute('roto', async () => {
      throw new Error('se ha roto');
    })(req());
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ ok: false, error: 'se ha roto' });
    expect(h.create.mock.calls[0][0].data).toMatchObject({ kind: 'cron-failed', stepId: 'cron:roto' });
    expect(h.send.mock.calls[0][0].text).toContain('se ha roto');
  });

  it('el fallo de una parte no para a las demás, y también avisa', async () => {
    const res = await cronRoute('partes', async (cron) => ({
      a: await cron.task('a', async () => {
        throw new Error('no');
      }),
      b: await cron.task('b', async () => 1),
    }))(req());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ a: { ok: false, error: 'no' }, b: { ok: true, result: 1 } });
    expect(h.send).toHaveBeenCalledTimes(1);
  });

  it('sin fallos no se escribe a nadie', async () => {
    await cronRoute('bien', async () => ({}))(req());
    expect(h.create).not.toHaveBeenCalled();
  });
});

describe('el aviso', () => {
  const fail = (name: string) =>
    cronRoute(name, async () => {
      throw new Error('x');
    })(req());

  it('uno por cron y día: el índice único dice que ya se mandó', async () => {
    h.create.mockRejectedValue(Object.assign(new Error('dup'), { code: 'P2002' }));
    await fail('c');
    expect(h.send).not.toHaveBeenCalled();
  });

  it('si el correo no sale, se suelta la marca para reintentarlo', async () => {
    h.send.mockResolvedValue({ ok: false, error: 'resend' });
    await fail('c');
    expect(h.del).toHaveBeenCalledWith({ where: { id: 'n1' } });
  });

  it('con la base caída fallan todos, y sale un solo correo', async () => {
    h.create.mockRejectedValue(new Error('connection refused'));
    await fail('c1');
    await fail('c2');
    expect(h.send).toHaveBeenCalledTimes(1);
  });

  it('no lanza aunque falle todo lo demás', async () => {
    h.recipients.mockRejectedValue(new Error('nada'));
    expect((await fail('c')).status).toBe(500);
  });
});

describe('cadencias', () => {
  it('dueEvery: a la primera sí, luego cada N minutos', () => {
    const t = (min: number) => new Date(Date.UTC(2026, 0, 1, 0, min));
    expect([0, 1, 4, 5, 6, 10].map((m) => dueEvery('k', 5, t(m)))).toEqual([true, false, false, true, false, true]);
  });

  it('RetryLater espera por clave', () => {
    const retry = new RetryLater(60);
    const now = new Date(0);
    retry.postpone('a', now);
    expect(retry.waiting('a', new Date(59 * 60_000))).toBe(true);
    expect(retry.waiting('b', now)).toBe(false);
    expect(retry.waiting('a', new Date(60 * 60_000))).toBe(false);
  });
});
