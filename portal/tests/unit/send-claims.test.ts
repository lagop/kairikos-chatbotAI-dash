// =============================================================================
// 26/12/2026 — nadie recibe dos veces el mismo mensaje.
//
// El scheduler se rinde a los 120 s y vuelve a llamar; el barrido anterior
// sigue corriendo. Los tests de cada lib mockean Prisma llamada a llamada y no
// pueden ver ese solape, así que aquí hay una tabla de mentira con estado: el
// primer barrido se queda parado DENTRO del envío y el segundo corre entero.
// =============================================================================

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { PrismaClient } from '@prisma/client';

const h = vi.hoisted(() => ({ sendTemplate: vi.fn(), dispatchReviewRequest: vi.fn() }));

vi.mock('@/lib/whatsapp-api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/whatsapp-api')>('@/lib/whatsapp-api');
  return {
    ...actual,
    sendTemplate: (...a: unknown[]) => h.sendTemplate(...a),
    getPhoneNumberInfo: async () => ({ ok: true, data: { quality_rating: 'GREEN' } }),
  };
});
vi.mock('@/lib/meta-business', () => ({ decryptMetaToken: () => 'token', graphUrl: (p: string) => p }));
vi.mock('@/lib/recall-blocklist', () => ({ isNumberBlocked: async () => false }));
vi.mock('@/lib/push-notifications', () => ({ sendPushToClient: async () => undefined }));
vi.mock('@/lib/message-ledger', () => ({ recordSend: async () => undefined, metaMessageId: () => 'wamid' }));
vi.mock('@/lib/contacts', () => ({ recordLegalBasis: async () => undefined }));
vi.mock('@/lib/observability', () => ({ logError: vi.fn() }));
vi.mock('@/lib/prospecting-replies', () => ({ phonesMatch: (a: string, b: string) => a === b }));

import { sweepPendingNotifications, NOTIFY_INTERRUPTED } from '@/lib/recall-messaging';
import { sendMonthlyReports } from '@/lib/recall-reports';
import { sendApprovedCampaign } from '@/lib/recovery-campaigns';
import { runProspectingContact, PROSPECTING_CONSENT_VERSION, MAX_AUTO_CONTACT_ATTEMPTS } from '@/lib/prospecting-contact';

type Row = Record<string, unknown>;

/** El subconjunto de `where` que usan estas consultas. */
function matches(row: Row, where: Row = {}): boolean {
  return Object.entries(where).every(([key, cond]) => {
    if (key === 'OR') return (cond as Row[]).some((w) => matches(row, w));
    if (key === 'AND') return (cond as Row[]).every((w) => matches(row, w));
    const value = row[key];
    if (cond === null || typeof cond !== 'object' || cond instanceof Date) {
      return cond instanceof Date ? (value as Date | null)?.getTime?.() === cond.getTime() : (value ?? null) === cond;
    }
    const c = cond as Row;
    if ('in' in c) return (c.in as unknown[]).includes(value);
    if ('not' in c && (value ?? null) === c.not) return false;
    if ('lt' in c && !(value != null && (value as number) < (c.lt as number))) return false;
    if ('lte' in c && !(value != null && (value as number) <= (c.lte as number))) return false;
    if ('gt' in c && !(value != null && (value as number) > (c.gt as number))) return false;
    if ('gte' in c && !(value != null && (value as number) >= (c.gte as number))) return false;
    const operators = ['in', 'not', 'lt', 'lte', 'gt', 'gte'];
    if (Object.keys(c).some((k) => operators.includes(k))) return true;
    return value != null && typeof value === 'object' ? matches(value as Row, c) : true;
  });
}

function table(rows: Row[]) {
  return {
    findMany: async (a: { where?: Row } = {}) => rows.filter((r) => matches(r, a.where)).map((r) => ({ ...r })),
    findFirst: async (a: { where?: Row }) => rows.find((r) => matches(r, a.where)) ?? null,
    findUnique: async (a: { where: Row }) => {
      const row = rows.find((r) => r.id === a.where.id);
      return row ? { ...row } : null;
    },
    count: async (a: { where?: Row }) => rows.filter((r) => matches(r, a.where)).length,
    update: async (a: { where: Row; data: Row }) => Object.assign(rows.find((r) => r.id === a.where.id)!, a.data),
    updateMany: async (a: { where: Row; data: Row }) => {
      const hit = rows.filter((r) => matches(r, a.where));
      for (const r of hit) Object.assign(r, a.data);
      return { count: hit.length };
    },
    create: async (a: { data: Row }) => a.data,
  };
}

const CONNECTION = {
  id: 'conn',
  clientId: 'c1',
  channel: 'whatsapp',
  status: 'active',
  externalId: 'phone',
  accessTokenCiphertext: Buffer.from('c'),
  accessTokenIv: Buffer.from('i'),
  accessTokenTag: Buffer.from('t'),
  client: { name: 'Aurora', companyName: null },
};

/** Un envío que no contesta hasta que se le dice. */
function gate() {
  let open!: (v: unknown) => void;
  const answer = new Promise((resolve) => (open = resolve));
  let entered!: () => void;
  const inside = new Promise<void>((resolve) => (entered = resolve));
  h.sendTemplate.mockImplementationOnce(() => {
    entered();
    return answer;
  });
  return { open, inside };
}

const SENT = { ok: true, data: {} };

beforeEach(() => {
  h.sendTemplate.mockReset().mockResolvedValue(SENT);
});

describe('dos barridos solapados', () => {
  const NOW = new Date('2026-07-07T09:00:00.000Z');

  function callsDb(over: Row = {}) {
    const calls: Row[] = [
      {
        id: 'call',
        clientId: 'c1',
        subscriptionId: 's1',
        fromNumber: '+34651234567',
        withheld: false,
        outcome: 'recorded',
        transcript: 'Una fuga',
        startedAt: new Date(NOW.getTime() - 5 * 60_000),
        updatedAt: NOW,
        callerNotifyAttempts: 0,
        callerNotifyChannel: null,
        ownerNotifyAttempts: 0,
        ownerNotifyError: null,
        notifiedCallerAt: null,
        notifiedOwnerAt: null,
        virtualNumber: null,
        subscription: {
          id: 's1',
          status: 'active',
          ownerWhatsapp: null,
          timezone: 'Europe/Madrid',
          businessHours: null,
          metaConnection: CONNECTION,
          client: { name: 'Aurora', companyName: null },
          clientProduct: { product: { tier: 'solo' } },
        },
        ...over,
      },
    ];
    return {
      calls,
      prisma: { callEvent: table(calls), whatsappTemplate: table([]) } as unknown as PrismaClient,
    };
  }

  it('llamadas: quien llamó recibe un solo mensaje', async () => {
    const { calls, prisma } = callsDb();
    const g = gate();
    const first = sweepPendingNotifications(prisma, { now: NOW });
    await g.inside;
    await expect(sweepPendingNotifications(prisma, { now: NOW })).resolves.toMatchObject({ callersSent: 0 });
    g.open(SENT);
    await expect(first).resolves.toMatchObject({ callersSent: 1 });
    expect(h.sendTemplate).toHaveBeenCalledTimes(1);
    expect(calls[0]).toMatchObject({ callerNotifyChannel: 'whatsapp', notifiedCallerAt: NOW });
  });

  it('llamadas: el dueño recibe un solo aviso', async () => {
    const { calls, prisma } = callsDb({ withheld: true, fromNumber: null, outcome: 'withheld' });
    (calls[0].subscription as Row).ownerWhatsapp = '+34600111222';
    const g = gate();
    const first = sweepPendingNotifications(prisma, { now: NOW });
    await g.inside;
    await sweepPendingNotifications(prisma, { now: NOW });
    g.open(SENT);
    await expect(first).resolves.toMatchObject({ ownersSent: 1 });
    expect(h.sendTemplate).toHaveBeenCalledTimes(1);
  });

  it('llamadas: un «no» de Meta se reintenta; una respuesta que no llega, no', async () => {
    const { calls, prisma } = callsDb();
    h.sendTemplate.mockResolvedValueOnce({ ok: false, error: 'caída', status: 500 });
    await sweepPendingNotifications(prisma, { now: NOW });
    expect(calls[0]).toMatchObject({ callerNotifyChannel: null, callerNotifyAttempts: 1 });

    h.sendTemplate.mockResolvedValueOnce({ ok: false, error: 'timeout', maybeSent: true });
    await sweepPendingNotifications(prisma, { now: NOW });
    expect(calls[0].callerNotifyChannel).toBe('unreachable');

    await sweepPendingNotifications(prisma, { now: NOW });
    expect(h.sendTemplate).toHaveBeenCalledTimes(2);
  });

  it('llamadas: un envío que murió a medias se cierra con su motivo, sin repetirlo', async () => {
    const { calls, prisma } = callsDb({
      callerNotifyChannel: 'sending',
      updatedAt: new Date(NOW.getTime() - 60 * 60_000),
    });
    await sweepPendingNotifications(prisma, { now: NOW });
    expect(h.sendTemplate).not.toHaveBeenCalled();
    expect(calls[0]).toMatchObject({ callerNotifyChannel: 'unreachable', callerNotifyError: NOTIFY_INTERRUPTED });
  });

  it('informe mensual: uno por mes, y si Meta dice que no, vuelve a tocar', async () => {
    const firstOfMonth = new Date('2026-08-01T17:30:00.000Z');
    const subs: Row[] = [
      {
        id: 's1',
        clientId: 'c1',
        status: 'active',
        timezone: 'Europe/Madrid',
        digestHour: 19,
        lastReportAt: null,
        ownerWhatsapp: '+34600111222',
        googleConnectionId: null,
        metaConnection: CONNECTION,
      },
    ];
    const prisma = {
      recallSubscription: table(subs),
      callEvent: { findMany: async () => [{ outcome: 'recorded', recordingDurationSeconds: 5 }] },
      reviewRequest: { count: async () => 0 },
    } as unknown as PrismaClient;

    h.sendTemplate.mockResolvedValueOnce({ ok: false, error: 'caída', status: 500 });
    await sendMonthlyReports(prisma, { now: firstOfMonth });
    expect(subs[0].lastReportAt).toBeNull();

    const g = gate();
    const first = sendMonthlyReports(prisma, { now: firstOfMonth });
    await g.inside;
    await expect(sendMonthlyReports(prisma, { now: firstOfMonth })).resolves.toMatchObject({ sent: 0 });
    g.open(SENT);
    await expect(first).resolves.toMatchObject({ sent: 1 });
    expect(h.sendTemplate).toHaveBeenCalledTimes(2);
  });

  it('campaña de recuperación: cada persona una vez, y cancelar a mitad para el resto', async () => {
    const campaign: Row = {
      id: 'camp',
      clientId: 'c1',
      tenantId: null,
      subscriptionId: 's1',
      trigger: 'dormant',
      status: 'approved',
    };
    const contact = { name: 'Ana', legalBasis: 'inbound_contact', legalBasisCapturedAt: new Date('2026-05-01') };
    const members: Row[] = ['1', '2'].map((n) => ({
      id: `m${n}`,
      campaignId: 'camp',
      campaign,
      contactId: `ct${n}`,
      e164: `+3465123456${n}`,
      state: 'pending',
      sentAt: null,
      contact,
    }));
    const prisma = {
      recoveryCampaign: table([campaign]),
      recoveryCampaignMember: table(members),
      metaChannelConnection: table([CONNECTION]),
      recallBlockedNumber: table([]),
      outboundMessage: table([]),
    } as unknown as PrismaClient;

    const g = gate();
    const first = sendApprovedCampaign(prisma, 'camp', { now: NOW });
    await g.inside;
    // El segundo barrido se lleva a m2, nunca a m1, y no da por cerrada una
    // campaña con un envío en curso.
    await expect(sendApprovedCampaign(prisma, 'camp', { now: NOW })).resolves.toMatchObject({ sent: 1 });
    expect(campaign.status).toBe('approved');
    g.open(SENT);
    await expect(first).resolves.toMatchObject({ sent: 1 });
    expect(h.sendTemplate.mock.calls.map((c) => c[2]).sort()).toEqual(['+34651234561', '+34651234562']);
    expect(campaign.status).toBe('completed');

    Object.assign(campaign, { status: 'approved' });
    for (const m of members) Object.assign(m, { state: 'pending' });
    h.sendTemplate.mockClear().mockImplementationOnce(async () => {
      campaign.status = 'cancelled';
      return SENT;
    });
    await sendApprovedCampaign(prisma, 'camp', { now: NOW });
    expect(h.sendTemplate).toHaveBeenCalledTimes(1);
    expect(campaign.status).toBe('cancelled');
  });

  it('prospección: un solo primer mensaje, y sin respuesta de Meta no se insiste', async () => {
    const leads: Row[] = [
      {
        id: 'l1',
        clientId: 'c1',
        source: 'outbound',
        status: 'nuevo',
        contactPhone: '+34651234567',
        contactName: 'Bar Sol',
        autoContactAttempts: 0,
        autoContactError: null,
        followUpCount: 0,
        lastAutoContactAt: null,
        repliedAt: null,
      },
    ];
    const prisma = {
      lead: table(leads),
      leadAudit: { count: async () => 0, create: async () => ({}) },
      metaChannelConnection: table([CONNECTION]),
      chatbotClient: table([{ id: 'c1', name: 'Aurora', companyName: null }]),
      $transaction: async (fn: (tx: unknown) => Promise<void>) => fn(prisma),
    } as unknown as PrismaClient;
    const campaign = {
      id: 'p1',
      clientId: 'c1',
      tenantId: null,
      status: 'active',
      consentAcknowledgedAt: NOW,
      consentVersion: PROSPECTING_CONSENT_VERSION,
      autoContactPausedAt: null,
      presentacion: 'reformas de baños',
    };

    const g = gate();
    const first = runProspectingContact(prisma, campaign, NOW);
    await g.inside;
    await expect(runProspectingContact(prisma, campaign, NOW)).resolves.toMatchObject({ ok: true, sent: 0 });
    g.open(SENT);
    await expect(first).resolves.toMatchObject({ sent: 1 });
    expect(h.sendTemplate).toHaveBeenCalledTimes(1);
    expect(leads[0]).toMatchObject({ status: 'contactado', followUpCount: 1, autoContactAttempts: 0 });

    Object.assign(leads[0], { status: 'nuevo', followUpCount: 0 });
    h.sendTemplate.mockClear().mockResolvedValueOnce({ ok: false, error: 'timeout', maybeSent: true });
    await runProspectingContact(prisma, campaign, NOW);
    await runProspectingContact(prisma, campaign, NOW);
    expect(h.sendTemplate).toHaveBeenCalledTimes(1);
    expect(leads[0].autoContactAttempts).toBe(MAX_AUTO_CONTACT_ATTEMPTS);
  });
});
