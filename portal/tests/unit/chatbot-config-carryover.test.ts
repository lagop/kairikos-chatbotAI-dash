// =============================================================================
// 03/12/2026 — lib/chatbot-config-carryover.ts: la configuración de un
// chatbot sigue al chatbot cuando cambia de escalón.
//
// Caso real que lo motivó: la cuenta interna pasó de Chatbot Pro a Premium y
// Premium contestaba sin pasos ni conocimiento, porque todo seguía colgando de
// la contratación cancelada. Aquí se prueba con una base de datos en memoria
// (no con mocks llamada a llamada) porque lo que importa es el ESTADO final:
// de quién son las filas después, y que una segunda pasada no cambie nada.
//
// Lo que tiene que cumplirse:
//   - el chatbot nuevo hereda pasos, conocimiento, widget y canales del
//     cancelado del MISMO negocio;
//   - un segundo chatbot de OTRO negocio no hereda nada (multi-instancia);
//   - nunca se trae de una contratación viva;
//   - nada que el destino ya tenga se pisa;
//   - es idempotente;
//   - la historia (conversaciones, resúmenes) se queda donde estaba.
// =============================================================================

import { describe, it, expect, beforeEach } from 'vitest';
import {
  carryOverChatbotConfigOnActivation,
  transferChatbotConfig,
  changeChatbotTierForOperator,
} from '@/lib/chatbot-config-carryover';

type Row = Record<string, unknown>;

function matches(row: Row, where: Row | undefined): boolean {
  if (!where) return true;
  return Object.entries(where).every(([key, cond]) => {
    if (key === 'product') {
      return row.productCode === (cond as { code: string }).code;
    }
    if (cond !== null && typeof cond === 'object' && !(cond instanceof Date)) {
      const c = cond as { in?: unknown[]; not?: unknown };
      if (c.in) return c.in.includes(row[key]);
      if ('not' in c) return row[key] !== c.not;
    }
    return row[key] === cond;
  });
}

let seq = 0;
function makeTable(rows: Row[] = []) {
  return {
    rows,
    count: async ({ where }: { where?: Row } = {}) => rows.filter((r) => matches(r, where)).length,
    findMany: async ({ where }: { where?: Row } = {}) => rows.filter((r) => matches(r, where)).map((r) => ({ ...r })),
    findFirst: async ({ where }: { where?: Row } = {}) => {
      const r = rows.find((x) => matches(x, where));
      return r ? { ...r } : null;
    },
    updateMany: async ({ where, data }: { where?: Row; data: Row }) => {
      const hit = rows.filter((r) => matches(r, where));
      hit.forEach((r) => Object.assign(r, data));
      return { count: hit.length };
    },
    create: async ({ data }: { data: Row }) => {
      const row = { id: `new_${++seq}`, ...data };
      rows.push(row);
      return { ...row };
    },
  };
}

interface Db {
  products: Row[];
  clientProducts: Row[];
  sites: Row[];
  steps: Row[];
  docs: Row[];
  chunks: Row[];
  embeds: Row[];
  telegram: Row[];
  meta: Row[];
  schedules: Row[];
  conversations: Row[];
  digests: Row[];
  audits: Row[];
  /** Citas, fase 0 — opcional: los casos de antes no lo traen. */
  bookingLinks?: Row[];
  /** Citas, fase A — opcionales, igual. */
  calendars?: Row[];
  bookings?: Row[];
  subscriptions?: Row[];
}

function makePrisma(db: Db) {
  const cpTable = makeTable(db.clientProducts);
  const withRelations = (r: Row) => {
    const product = db.products.find((p) => p.id === r.productId);
    return { ...r, product: { code: product?.code, tier: product?.tier } };
  };
  const client = {
    clientProduct: {
      ...cpTable,
      findUnique: async ({ where }: { where: { id: string } }) => {
        const r = db.clientProducts.find((x) => x.id === where.id);
        return r ? withRelations(r) : null;
      },
      findMany: async ({ where, orderBy }: { where?: Row; orderBy?: unknown }) => {
        const out = db.clientProducts.filter((r) => matches(r, where)).map(withRelations);
        if (orderBy) {
          out.sort((a, b) => ((b.cancelledAt as Date)?.getTime() ?? 0) - ((a.cancelledAt as Date)?.getTime() ?? 0));
        }
        return out;
      },
      update: async ({ where, data }: { where: { id: string }; data: Row }) => {
        const r = db.clientProducts.find((x) => x.id === where.id)!;
        Object.assign(r, data);
        return withRelations(r);
      },
      create: async ({ data }: { data: Row }) => {
        const product = db.products.find((p) => p.id === data.productId);
        const row = { id: `cp_new_${++seq}`, onboardingState: 'in-progress', goLiveAt: null, cancelledAt: null, productCode: product?.code, ...data };
        db.clientProducts.push(row);
        return { ...row };
      },
    },
    product: {
      findUnique: async ({ where }: { where: { id: string } }) => db.products.find((p) => p.id === where.id) ?? null,
    },
    clientSite: makeTable(db.sites),
    chatbotConfigStep: makeTable(db.steps),
    subscription: makeTable((db.subscriptions ??= [])),
    chatbotKnowledgeDocument: makeTable(db.docs),
    chatbotKnowledgeChunk: makeTable(db.chunks),
    chatWebEmbed: makeTable(db.embeds),
    telegramConnection: makeTable(db.telegram),
    metaChannelConnection: makeTable(db.meta),
    chatbotBookingLink: makeTable((db.bookingLinks ??= [])),
    chatbotCalendarConnection: makeTable((db.calendars ??= [])),
    chatbotBooking: makeTable((db.bookings ??= [])),
    conversationDigestSchedule: {
      ...makeTable(db.schedules),
      findUnique: async ({ where }: { where: { clientProductId: string } }) =>
        db.schedules.find((s) => s.clientProductId === where.clientProductId) ?? null,
    },
    clientProductAudit: makeTable(db.audits),
    $transaction: async (fn: (tx: unknown) => unknown) => fn(client),
  };
  return client;
}

const PRO = { id: 'prod_pro', code: 'chatbot', tier: 'pro', isActive: true };
const PREMIUM = { id: 'prod_premium', code: 'chatbot', tier: 'premium', isActive: true };
const SEO = { id: 'prod_seo', code: 'seo', tier: 'standard', isActive: true };

function cp(id: string, product: Row, extra: Row = {}): Row {
  return {
    id,
    clientId: 'c1',
    tenantId: 't1',
    productId: product.id,
    productCode: product.code,
    clientSiteId: 'site_primary',
    status: 'active',
    onboardingState: 'in-progress',
    goLiveAt: null,
    cancelledAt: null,
    changedAt: new Date('2026-12-01'),
    ...extra,
  };
}

/** El caso de la cuenta interna: Pro configurado y en producción, cancelado;
 *  Premium recién activado, vacío, en el mismo negocio. */
function realCase(): Db {
  return {
    products: [PRO, PREMIUM, SEO],
    clientProducts: [
      cp('cp_pro', PRO, {
        status: 'cancelled',
        cancelledAt: new Date('2026-12-02T21:01:00Z'),
        onboardingState: 'live',
        goLiveAt: new Date('2026-10-24'),
      }),
      cp('cp_premium', PREMIUM),
    ],
    sites: [{ id: 'site_primary', clientId: 'c1', isPrimary: true }],
    steps: [
      { id: 's1', clientProductId: 'cp_pro', stepKey: '1', version: 1, activeForBot: false },
      { id: 's2', clientProductId: 'cp_pro', stepKey: '1', version: 2, activeForBot: true },
      { id: 's3', clientProductId: 'cp_pro', stepKey: '2', version: 1, activeForBot: true },
    ],
    docs: [
      { id: 'd1', clientProductId: 'cp_pro' },
      { id: 'd2', clientProductId: 'cp_pro' },
    ],
    chunks: [
      { id: 'k1', documentId: 'd1', clientProductId: 'cp_pro' },
      { id: 'k2', documentId: 'd1', clientProductId: 'cp_pro' },
      // Desnormalizado mal (NULL): se mueve igual, va con su documento.
      { id: 'k3', documentId: 'd2', clientProductId: null },
    ],
    embeds: [{ id: 'e1', clientProductId: 'cp_pro', publicToken: 'tok' }],
    telegram: [{ id: 'tg1', clientProductId: 'cp_pro' }],
    meta: [
      { id: 'm1', clientProductId: 'cp_pro', channel: 'whatsapp' },
      { id: 'm2', clientProductId: 'cp_premium', channel: 'messenger' },
    ],
    schedules: [{ id: 'sch1', clientProductId: 'cp_pro', preset: 'custom_interval' }],
    conversations: [{ id: 'conv1', clientProductId: 'cp_pro' }],
    digests: [{ id: 'dig1', clientProductId: 'cp_pro' }],
    audits: [],
  };
}

const ownersOf = (rows: Row[]) => rows.map((r) => r.clientProductId);

describe('carryOverChatbotConfigOnActivation', () => {
  let db: Db;
  beforeEach(() => {
    db = realCase();
  });

  it('el caso real: Premium hereda pasos, conocimiento, widget y canales de Pro', async () => {
    const prisma = makePrisma(db);
    const result = await carryOverChatbotConfigOnActivation(prisma as never, { clientProductId: 'cp_premium', actorId: 'op1' });

    expect(result).toMatchObject({
      moved: true,
      fromClientProductId: 'cp_pro',
      counts: { steps: 3, documents: 2, chunks: 3, webEmbeds: 1, telegramConnections: 1, metaConnections: 1, digestSchedules: 1, onboardingStateCopied: true },
    });
    expect(new Set(ownersOf(db.steps))).toEqual(new Set(['cp_premium']));
    expect(new Set(ownersOf(db.docs))).toEqual(new Set(['cp_premium']));
    expect(new Set(ownersOf(db.chunks))).toEqual(new Set(['cp_premium']));
    expect(db.embeds[0]).toMatchObject({ clientProductId: 'cp_premium', publicToken: 'tok' });
    expect(ownersOf(db.telegram)).toEqual(['cp_premium']);
    expect(ownersOf(db.meta)).toEqual(['cp_premium', 'cp_premium']);
    expect(ownersOf(db.schedules)).toEqual(['cp_premium']);
    // Las versiones activas siguen siendo las activas.
    expect(db.steps.filter((s) => s.activeForBot).map((s) => s.id)).toEqual(['s2', 's3']);
    // Estaba en producción: sigue en producción.
    const premium = db.clientProducts.find((r) => r.id === 'cp_premium')!;
    expect(premium.onboardingState).toBe('live');
    expect(premium.goLiveAt).toEqual(new Date('2026-10-24'));
  });

  it('la historia se queda en la contratación vieja', async () => {
    await carryOverChatbotConfigOnActivation(makePrisma(db) as never, { clientProductId: 'cp_premium', actorId: 'op1' });
    expect(ownersOf(db.conversations)).toEqual(['cp_pro']);
    expect(ownersOf(db.digests)).toEqual(['cp_pro']);
  });

  it('deja rastro en las dos contrataciones', async () => {
    await carryOverChatbotConfigOnActivation(makePrisma(db) as never, { clientProductId: 'cp_premium', actorId: 'op1' });
    expect(db.audits.map((a) => [a.clientProductId, a.action, a.actorId])).toEqual(
      expect.arrayContaining([
        ['cp_premium', 'chatbot_config_received', 'op1'],
        ['cp_pro', 'chatbot_config_handed_over', 'op1'],
      ]),
    );
  });

  it('es idempotente: la segunda pasada no mueve nada ni audita otra vez', async () => {
    const prisma = makePrisma(db);
    await carryOverChatbotConfigOnActivation(prisma as never, { clientProductId: 'cp_premium', actorId: 'op1' });
    const snapshot = JSON.stringify(db);
    const second = await carryOverChatbotConfigOnActivation(prisma as never, { clientProductId: 'cp_premium', actorId: 'op1' });
    expect(second).toEqual({ moved: false, reason: 'no_predecessor' });
    expect(JSON.stringify(db)).toBe(snapshot);
  });

  it('multi-instancia: un segundo chatbot para OTRO negocio no hereda nada', async () => {
    db.sites.push({ id: 'site_2', clientId: 'c1', isPrimary: false });
    db.clientProducts.find((r) => r.id === 'cp_premium')!.clientSiteId = 'site_2';
    const result = await carryOverChatbotConfigOnActivation(makePrisma(db) as never, { clientProductId: 'cp_premium', actorId: 'op1' });
    expect(result).toEqual({ moved: false, reason: 'no_predecessor' });
    expect(new Set(ownersOf(db.steps))).toEqual(new Set(['cp_pro']));
    expect(db.audits).toHaveLength(0);
  });

  it('nunca le quita la configuración a un chatbot vivo', async () => {
    const pro = db.clientProducts.find((r) => r.id === 'cp_pro')!;
    pro.status = 'active';
    pro.cancelledAt = null;
    const result = await carryOverChatbotConfigOnActivation(makePrisma(db) as never, { clientProductId: 'cp_premium', actorId: 'op1' });
    expect(result).toEqual({ moved: false, reason: 'no_predecessor' });
    expect(new Set(ownersOf(db.steps))).toEqual(new Set(['cp_pro']));
  });

  it('una contratación sin sitio cuenta como del sitio primario', async () => {
    db.clientProducts.find((r) => r.id === 'cp_pro')!.clientSiteId = null;
    const result = await carryOverChatbotConfigOnActivation(makePrisma(db) as never, { clientProductId: 'cp_premium', actorId: 'op1' });
    expect(result).toMatchObject({ moved: true, fromClientProductId: 'cp_pro' });
  });

  it('en una cadena de bajas trae de la más reciente que tenga algo', async () => {
    const BASIC = { id: 'prod_basic', code: 'chatbot', tier: 'essential', isActive: true };
    db.products.push(BASIC);
    db.clientProducts.push(cp('cp_basic', BASIC, { status: 'cancelled', cancelledAt: new Date('2026-06-01') }));
    db.steps.push({ id: 'old', clientProductId: 'cp_basic', stepKey: '1', version: 1, activeForBot: true });
    await carryOverChatbotConfigOnActivation(makePrisma(db) as never, { clientProductId: 'cp_premium', actorId: 'op1' });
    expect(db.steps.find((s) => s.id === 'old')!.clientProductId).toBe('cp_basic');
    expect(db.steps.find((s) => s.id === 's2')!.clientProductId).toBe('cp_premium');
  });

  it('citas, fase 0: el enlace de reservas sigue al chatbot, y no pisa el que ya tenga el nuevo', async () => {
    db.bookingLinks = [{ id: 'bl_pro', clientProductId: 'cp_pro', url: 'https://cal.com/clinica' }];
    const result = await carryOverChatbotConfigOnActivation(makePrisma(db) as never, { clientProductId: 'cp_premium', actorId: 'op1' });
    expect(result).toMatchObject({ moved: true, counts: { bookingLinks: 1 } });
    expect(ownersOf(db.bookingLinks)).toEqual(['cp_premium']);

    const other = realCase();
    other.bookingLinks = [
      { id: 'bl_pro', clientProductId: 'cp_pro', url: 'https://cal.com/vieja' },
      { id: 'bl_own', clientProductId: 'cp_premium', url: 'https://cal.com/nueva' },
    ];
    const second = await carryOverChatbotConfigOnActivation(makePrisma(other) as never, { clientProductId: 'cp_premium', actorId: 'op1' });
    expect(second).toMatchObject({ moved: true, counts: { bookingLinks: 0 } });
    expect(other.bookingLinks.find((r) => r.id === 'bl_own')!.clientProductId).toBe('cp_premium');
    expect(other.bookingLinks.find((r) => r.id === 'bl_pro')!.clientProductId).toBe('cp_pro');
  });

  it('citas, fase A: la agenda y las solicitudes vivas siguen al chatbot; las cerradas se quedan', async () => {
    db.calendars = [{ id: 'cal_pro', clientProductId: 'cp_pro', calendarId: 'primary', enabled: true }];
    db.bookings = [
      { id: 'b_pend', clientProductId: 'cp_pro', status: 'solicitada' },
      { id: 'b_conf', clientProductId: 'cp_pro', status: 'confirmada' },
      { id: 'b_rech', clientProductId: 'cp_pro', status: 'rechazada' },
    ];
    const result = await carryOverChatbotConfigOnActivation(makePrisma(db) as never, { clientProductId: 'cp_premium', actorId: 'op1' });
    expect(result).toMatchObject({ moved: true, counts: { calendarConnections: 1, bookings: 2 } });
    expect(ownersOf(db.calendars)).toEqual(['cp_premium']);
    expect(db.bookings.map((b) => [b.id, b.clientProductId])).toEqual([
      ['b_pend', 'cp_premium'],
      ['b_conf', 'cp_premium'],
      ['b_rech', 'cp_pro'],
    ]);

    // Si el nuevo ya tiene su agenda, no se pisa.
    const other = realCase();
    other.calendars = [
      { id: 'cal_pro', clientProductId: 'cp_pro', calendarId: 'vieja' },
      { id: 'cal_own', clientProductId: 'cp_premium', calendarId: 'nueva' },
    ];
    const second = await carryOverChatbotConfigOnActivation(makePrisma(other) as never, { clientProductId: 'cp_premium', actorId: 'op1' });
    expect(second).toMatchObject({ counts: { calendarConnections: 0 } });
    expect(other.calendars.find((r) => r.id === 'cal_pro')!.clientProductId).toBe('cp_pro');
  });

  it('no pisa lo que el chatbot nuevo ya tiene: pasos y widget propios se quedan, lo demás llega', async () => {
    db.steps.push({ id: 'own', clientProductId: 'cp_premium', stepKey: '1', version: 1, activeForBot: true });
    db.embeds.push({ id: 'e_own', clientProductId: 'cp_premium', publicToken: 'tok2' });
    const result = await carryOverChatbotConfigOnActivation(makePrisma(db) as never, { clientProductId: 'cp_premium', actorId: 'op1' });
    expect(result).toMatchObject({ moved: true, counts: { steps: 0, webEmbeds: 0, documents: 2, onboardingStateCopied: false } });
    expect(db.steps.filter((s) => s.clientProductId === 'cp_premium').map((s) => s.id)).toEqual(['own']);
    expect(db.embeds.find((e) => e.id === 'e1')!.clientProductId).toBe('cp_pro');
    expect(db.clientProducts.find((r) => r.id === 'cp_premium')!.onboardingState).toBe('in-progress');
  });

  it('no hace nada si la contratación no es de chatbot o no está activa', async () => {
    db.clientProducts.push(cp('cp_seo', SEO));
    const prisma = makePrisma(db);
    await expect(carryOverChatbotConfigOnActivation(prisma as never, { clientProductId: 'cp_seo', actorId: 'op1' }))
      .resolves.toEqual({ moved: false, reason: 'not_chatbot' });
    db.clientProducts.find((r) => r.id === 'cp_premium')!.status = 'pending_payment';
    await expect(carryOverChatbotConfigOnActivation(prisma as never, { clientProductId: 'cp_premium', actorId: 'op1' }))
      .resolves.toEqual({ moved: false, reason: 'not_active' });
    expect(new Set(ownersOf(db.steps))).toEqual(new Set(['cp_pro']));
  });
});

describe('transferChatbotConfig', () => {
  it('de una contratación a sí misma no hace nada', async () => {
    const db = realCase();
    const counts = await transferChatbotConfig(makePrisma(db) as never, { fromClientProductId: 'cp_pro', toClientProductId: 'cp_pro', actorId: 'x' });
    expect(counts.steps).toBe(0);
    expect(db.audits).toHaveLength(0);
  });
});

describe('changeChatbotTierForOperator', () => {
  /** El orden que el traspaso automático no puede cubrir: Pro sigue activo. */
  function liveProCase(): Db {
    const db = realCase();
    db.clientProducts = [cp('cp_pro', PRO, { onboardingState: 'live', goLiveAt: new Date('2026-10-24') })];
    db.meta = [{ id: 'm1', clientProductId: 'cp_pro', channel: 'whatsapp' }];
    return db;
  }

  it('da de baja Pro, crea Premium en el mismo negocio y le traspasa todo', async () => {
    const db = liveProCase();
    const result = await changeChatbotTierForOperator(
      makePrisma(db) as never,
      { clientProductId: 'cp_pro', productId: PREMIUM.id },
      { operatorId: 'op1' },
    );
    expect(result).toMatchObject({ ok: true, fromClientProductId: 'cp_pro', oldSubscriptionStillBilling: false });
    if (!result.ok) throw new Error('unreachable');

    const pro = db.clientProducts.find((r) => r.id === 'cp_pro')!;
    const premium = db.clientProducts.find((r) => r.id === result.clientProductId)!;
    expect(pro.status).toBe('cancelled');
    expect(premium).toMatchObject({ status: 'active', productId: PREMIUM.id, clientSiteId: 'site_primary', onboardingState: 'live' });
    expect(new Set(ownersOf(db.steps))).toEqual(new Set([premium.id]));
    expect(new Set(ownersOf(db.docs))).toEqual(new Set([premium.id]));
    expect(ownersOf(db.embeds)).toEqual([premium.id]);
    expect(ownersOf(db.meta)).toEqual([premium.id]);
    // El horario se traspasó: no se crea uno por defecto encima.
    expect(db.schedules).toHaveLength(1);
    expect(db.schedules[0]).toMatchObject({ clientProductId: premium.id, preset: 'custom_interval' });
    expect(db.audits.map((a) => a.action)).toEqual(
      expect.arrayContaining(['tier_change_out', 'tier_change_in', 'chatbot_config_received', 'chatbot_config_handed_over']),
    );
  });

  it('la suscripción de Stripe pasa a la contratación nueva: si no, un impago no la cortaría nunca', async () => {
    const db = liveProCase();
    db.subscriptions = [{ id: 's1', clientProductId: 'cp_pro', stripeId: 'sub_1' }];
    const result = await changeChatbotTierForOperator(makePrisma(db) as never, { clientProductId: 'cp_pro', productId: PREMIUM.id }, { operatorId: 'op1' });
    if (!result.ok) throw new Error('unreachable');
    expect(ownersOf(db.subscriptions)).toEqual([result.clientProductId]);
  });

  it('mantiene el negocio de un segundo chatbot, no lo manda al primario', async () => {
    const db = liveProCase();
    db.sites.push({ id: 'site_2', clientId: 'c1', isPrimary: false });
    db.clientProducts[0].clientSiteId = 'site_2';
    const result = await changeChatbotTierForOperator(makePrisma(db) as never, { clientProductId: 'cp_pro', productId: PREMIUM.id }, { operatorId: 'op1' });
    if (!result.ok) throw new Error('unreachable');
    expect(db.clientProducts.find((r) => r.id === result.clientProductId)!.clientSiteId).toBe('site_2');
  });

  it('avisa si la suscripción de Stripe de la vieja sigue cobrando', async () => {
    const db = liveProCase();
    const prisma = makePrisma(db);
    const original = prisma.clientProduct.findUnique;
    prisma.clientProduct.findUnique = async (args) => {
      const r = await original(args);
      return r ? { ...r, subscription: { status: 'active' }, client: { companyName: 'Kairikos', name: 'K' } } : r;
    };
    const result = await changeChatbotTierForOperator(prisma as never, { clientProductId: 'cp_pro', productId: PREMIUM.id }, { operatorId: 'op1' });
    expect(result).toMatchObject({ ok: true, oldSubscriptionStillBilling: true });
  });

  it('rechaza un destino de otro producto, el mismo escalón o una contratación cancelada', async () => {
    const db = liveProCase();
    const prisma = makePrisma(db);
    await expect(changeChatbotTierForOperator(prisma as never, { clientProductId: 'cp_pro', productId: SEO.id }, { operatorId: 'op1' }))
      .resolves.toEqual({ ok: false, error: 'invalid_target' });
    await expect(changeChatbotTierForOperator(prisma as never, { clientProductId: 'cp_pro', productId: PRO.id }, { operatorId: 'op1' }))
      .resolves.toEqual({ ok: false, error: 'invalid_target' });
    db.clientProducts[0].status = 'cancelled';
    await expect(changeChatbotTierForOperator(prisma as never, { clientProductId: 'cp_pro', productId: PREMIUM.id }, { operatorId: 'op1' }))
      .resolves.toEqual({ ok: false, error: 'not_changeable' });
    expect(db.clientProducts).toHaveLength(1);
  });

  it('rechaza productos que no son chatbot', async () => {
    const db = liveProCase();
    db.clientProducts.push(cp('cp_seo', SEO));
    await expect(changeChatbotTierForOperator(makePrisma(db) as never, { clientProductId: 'cp_seo', productId: PREMIUM.id }, { operatorId: 'op1' }))
      .resolves.toEqual({ ok: false, error: 'unsupported_product' });
  });
});
