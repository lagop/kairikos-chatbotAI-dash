// =============================================================================
// 18/12/2026 — POST /api/webhooks/resend: correos que rebotan o que Resend
// descarta. Con la firma de verdad y una tabla en memoria, para probar la
// secuencia completa: rebota → se avisa una vez → se entrega → se cierra.
// =============================================================================

import { createHmac } from 'node:crypto';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

type Row = {
  email: string; clientId: string | null; kind: string; reason: string | null;
  since: Date; lastAt: Date; alertedAt: Date | null; resolvedAt: Date | null;
};

const state = vi.hoisted(() => ({
  rows: new Map<string, Record<string, unknown>>(),
  secret: null as string | null,
  recipients: [] as Array<{ email: string }>,
  accountEmail: 'duena@clinica.example',
  send: vi.fn(),
  logError: vi.fn(),
}));

vi.mock('@/lib/prisma', () => {
  const matches = (row: Record<string, unknown>, where: Record<string, unknown>) =>
    Object.entries(where).every(([key, cond]) => {
      const value = row[key];
      if (cond !== null && typeof cond === 'object' && !(cond instanceof Date)) {
        const c = cond as { in?: unknown[]; lt?: Date };
        if (c.in) return c.in.includes(value);
        if (c.lt) return (value as Date) < c.lt;
      }
      return value === cond;
    });
  return {
    isDatabaseConfigured: true,
    prisma: {
      emailDeliveryProblem: {
        findUnique: async ({ where }: { where: { email: string } }) => {
          const row = state.rows.get(where.email);
          return row ? { ...row } : null;
        },
        findMany: async ({ where }: { where: Record<string, unknown> }) =>
          [...state.rows.values()].filter((r) => matches(r, where)),
        upsert: async ({ where, create, update }: { where: { email: string }; create: Record<string, unknown>; update: Record<string, unknown> }) => {
          const old = state.rows.get(where.email);
          state.rows.set(where.email, old ? { ...old, ...update } : create);
        },
        update: async ({ where, data }: { where: { email: string }; data: Record<string, unknown> }) => {
          state.rows.set(where.email, { ...state.rows.get(where.email), ...data });
        },
        updateMany: async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
          const hit = [...state.rows.values()].filter((r) => matches(r, where));
          hit.forEach((r) => Object.assign(r, data));
          return { count: hit.length };
        },
      },
      chatbotClient: {
        findFirst: async ({ where }: { where: { email: { equals: string } } }) =>
          where.email.equals === state.accountEmail ? { id: 'c1' } : null,
        findUnique: async () => ({ name: 'Orly', companyName: 'Clínica Orly' }),
      },
      chatbotClientUser: { findFirst: async () => null },
      leadQualificationProfile: {
        findFirst: async ({ where }: { where: { emailAviso: { equals: string } } }) =>
          where.emailAviso.equals === 'recepcion@clinica.example' ? { clientId: 'c1' } : null,
      },
      villaRental: { findFirst: async () => null },
    },
  };
});
vi.mock('@/lib/integration-credentials', () => ({ resolveIntegrationSecret: async () => state.secret }));
vi.mock('@/lib/operator-alert-settings', () => ({ getOperatorAlertRecipients: async () => state.recipients }));
vi.mock('@/lib/operator-notify', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/operator-notify')>()),
  sendOperatorNotification: (...a: unknown[]) => state.send(...a),
}));
vi.mock('@/lib/observability', () => ({ logError: (...a: unknown[]) => state.logError(...a) }));

import { POST } from '@/app/api/webhooks/resend/route';
import { getOpenEmailProblems } from '@/lib/email-delivery';
import { prisma } from '@/lib/prisma';

const KEY = Buffer.from('una-clave-de-prueba-de-32-bytes!');
const CLIENT = 'duena@clinica.example';

function payload(type: string, to: string, at: string, extra: Record<string, unknown> = {}, from = 'Kairikos Ops <ops@kairikos.com>') {
  return { type, created_at: at, data: { created_at: '2026-12-18T09:00:00.000Z', email_id: 'e1', from, to: [to], subject: 'Marta pide cita', ...extra } };
}

async function post(body: unknown, opts: { key?: Buffer; ageSeconds?: number } = {}) {
  const raw = JSON.stringify(body);
  const ts = String(Math.floor(Date.now() / 1000) - (opts.ageSeconds ?? 0));
  const signature = createHmac('sha256', opts.key ?? KEY).update(`msg_1.${ts}.${raw}`).digest('base64');
  return POST(
    new NextRequest('https://portal.kairikos.cloud/api/webhooks/resend', {
      method: 'POST',
      body: raw,
      headers: { 'svix-id': 'msg_1', 'svix-timestamp': ts, 'svix-signature': `v1,${signature}` },
    }),
  );
}

const bounce = (to = CLIENT, at = '2026-12-18T10:00:00.000Z', type = 'Permanent') =>
  payload('email.bounced', to, at, { bounce: { type, subType: 'General', message: 'User does not exist' } });
const suppressed = (at: string, to = CLIENT) =>
  payload('email.suppressed', to, at, { suppressed: { type: 'OnAccountSuppressionList', message: 'On the suppression list' } });
const delivered = (at: string) => payload('email.delivered', CLIENT, at);
const row = (email = CLIENT) => state.rows.get(email) as unknown as Row | undefined;

beforeEach(() => {
  vi.stubEnv('OPERATOR_NOTIFY_FROM', '');
  vi.stubEnv('AUTH_EMAIL_FROM', 'Kairikos Portal <contacto@kairikos.com>');
  state.rows.clear();
  state.secret = `whsec_${KEY.toString('base64')}`;
  state.recipients = [{ email: 'operador@equipo.example' }];
  state.send.mockReset().mockResolvedValue({ ok: true, messageId: 'm1' });
  state.logError.mockReset();
});

describe('firma', () => {
  it('rechaza una firma ajena y un aviso caducado, sin apuntar nada', async () => {
    expect((await post(bounce(), { key: Buffer.from('otra') })).status).toBe(403);
    expect((await post(bounce(), { ageSeconds: 3600 })).status).toBe(403);
    expect(state.rows.size).toBe(0);
  });

  it('sin clave guardada contesta 503, para que Resend reintente', async () => {
    state.secret = null;
    expect((await post(bounce())).status).toBe(503);
  });
});

describe('un cliente deja de recibir correos', () => {
  it('se apunta en su ficha y avisa al operador una sola vez', async () => {
    expect((await post(bounce())).status).toBe(200);
    await post(bounce());
    await post(suppressed('2026-12-18T11:00:00.000Z'));

    expect(state.send).toHaveBeenCalledTimes(1);
    const mail = state.send.mock.calls[0][0];
    expect(mail.to).toEqual([{ email: 'operador@equipo.example' }]);
    expect(mail.subject).toContain('Clínica Orly');
    expect(mail.text).toContain(CLIENT);
    expect(mail.text).toContain('/admin/portal/c1');

    const [problem] = await getOpenEmailProblems(prisma, 'c1');
    // Se conserva la causa del rebote, no su consecuencia.
    expect(problem).toMatchObject({ email: CLIENT, kind: 'bounced', reason: 'User does not exist' });
    expect(problem.since.toISOString()).toBe('2026-12-18T10:00:00.000Z');
    expect(JSON.stringify([...state.rows.values()])).not.toContain('Marta');
  });

  it('avisa aunque lo primero que llegue sea el descarte', async () => {
    await post(suppressed('2026-12-18T11:00:00.000Z'));
    expect(state.send).toHaveBeenCalledTimes(1);
    expect(row()?.kind).toBe('suppressed');
  });

  it('se cierra con la siguiente entrega y, si vuelve a fallar, vuelve a avisar', async () => {
    await post(bounce());
    await post(delivered('2026-12-18T12:00:00.000Z'));
    expect(await getOpenEmailProblems(prisma, 'c1')).toEqual([]);
    await post(bounce(CLIENT, '2026-12-19T10:00:00.000Z'));
    expect(await getOpenEmailProblems(prisma, 'c1')).toHaveLength(1);
    expect(state.send).toHaveBeenCalledTimes(2);
  });

  it('no se lía si los avisos llegan desordenados', async () => {
    await post(bounce(CLIENT, '2026-12-18T10:00:00.000Z'));
    await post(delivered('2026-12-18T09:00:00.000Z'));
    expect(row()?.resolvedAt).toBeNull();
    await post(delivered('2026-12-18T12:00:00.000Z'));
    await post(suppressed('2026-12-18T11:00:00.000Z'));
    expect(row()?.resolvedAt?.toISOString()).toBe('2026-12-18T12:00:00.000Z');
    expect(state.send).toHaveBeenCalledTimes(1);
  });

  it('reconoce también la dirección de avisos de solicitudes, escrita de otra forma', async () => {
    await post(bounce('Recepción <Recepcion@Clinica.example>'));
    expect(row('recepcion@clinica.example')?.clientId).toBe('c1');
  });

  it('si el operador corrige la dirección, la vieja deja de salir en la ficha', async () => {
    await post(bounce());
    state.accountEmail = 'nueva@clinica.example';
    expect(await getOpenEmailProblems(prisma, 'c1')).toEqual([]);
    state.accountEmail = CLIENT;
  });

  it('un rebote temporal se apunta sin avisar; si pasa a definitivo, avisa', async () => {
    await post(bounce(CLIENT, '2026-12-18T10:00:00.000Z', 'Transient'));
    expect(row()?.kind).toBe('transient');
    expect(state.send).not.toHaveBeenCalled();
    await post(bounce(CLIENT, '2026-12-18T11:00:00.000Z'));
    expect(row()?.kind).toBe('bounced');
    expect(state.send).toHaveBeenCalledTimes(1);
  });

  it('si la alerta no sale, contesta 500 y el reintento la manda', async () => {
    state.send.mockResolvedValueOnce({ ok: false, error: 'rate limit' });
    expect((await post(bounce())).status).toBe(500);
    expect(row()?.alertedAt).toBeNull();
    expect((await post(bounce())).status).toBe(200);
    expect(state.send).toHaveBeenCalledTimes(2);
    expect(row()?.alertedAt).not.toBeNull();
  });
});

describe('lo que no se apunta', () => {
  it('direcciones de terceros ni correos de otras webs de la cuenta de Resend', async () => {
    expect((await post(bounce('huesped@correo.example'))).status).toBe(200);
    await post(payload('email.bounced', CLIENT, '2026-12-18T10:00:00.000Z', {}, 'Otra web <hola@otra.example>'));
    await post(payload('email.opened', CLIENT, '2026-12-18T10:00:00.000Z'));
    expect(state.rows.size).toBe(0);
    expect(state.send).not.toHaveBeenCalled();
  });
});

describe('falla la dirección del propio operador', () => {
  it('avisa al resto del equipo, nunca a la que falla', async () => {
    state.recipients = [{ email: 'Operador@equipo.example' }, { email: 'socia@equipo.example' }];
    await post(bounce('operador@equipo.example'));
    expect(state.send.mock.calls[0][0].to).toEqual([{ email: 'socia@equipo.example' }]);
  });

  it('si no hay nadie más, queda en el log y no entra en bucle', async () => {
    expect((await post(bounce('operador@equipo.example'))).status).toBe(200);
    expect(state.send).not.toHaveBeenCalled();
    expect(state.logError).toHaveBeenCalledWith('email_delivery.nobody_to_alert', expect.any(Error), expect.anything());
  });
});
