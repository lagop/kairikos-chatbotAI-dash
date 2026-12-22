// =============================================================================
// La conversión de lo guardado (lib/personal-text-conversion.ts) contra una
// base falsa en memoria que entiende sus dos consultas: el SELECT por lotes y
// el UPDATE con el valor leído en el WHERE. La prueba contra un Postgres de
// verdad está en tests/real/personal-text-conversion.test.ts.
// =============================================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Prisma, PrismaClient } from '@prisma/client';

vi.mock('@/lib/observability', () => ({ logError: vi.fn() }));

import {
  classify,
  ConversionRefusedError,
  convertPersonalTexts,
  PERSONAL_TEXT_FIELDS,
} from '@/lib/personal-text-conversion';
import { openJson, openText, personalTextKeyStatus, sealedKeyId, sealJson, sealText } from '@/lib/personal-text-crypto';

const KEY_A = 'a1'.repeat(32);
const KEY_B = 'b2'.repeat(32);
const KEY_C = 'c3'.repeat(32);

/** tabla → id → columna → valor como texto (Json: su JSON). */
type Store = Record<string, Record<string, Record<string, string | null>>>;

function fakeDb(store: Store, hooks: { selects: number } = { selects: 0 }) {
  const sameJson = (a: string, b: string) => JSON.stringify(JSON.parse(a)) === JSON.stringify(JSON.parse(b));
  const db = {
    async $queryRaw(q: Prisma.Sql) {
      hooks.selects += 1;
      const m = /SELECT "id"::text AS id, "(\w+)"(::text)? AS raw\s+FROM "(\w+)"/.exec(q.sql);
      if (!m) throw new Error(`consulta inesperada: ${q.sql}`);
      const [, column, , table] = m;
      const [lastId, limit] = q.values as [string, number];
      return Object.keys(store[table] ?? {})
        .sort()
        .filter((id) => id > lastId)
        .slice(0, limit)
        .map((id) => ({ id, raw: store[table][id][column] ?? null }));
    },
    async $executeRaw(q: Prisma.Sql) {
      const m = /UPDATE "(\w+)" SET "(\w+)" = \?(::jsonb)?/.exec(q.sql);
      if (!m) throw new Error(`orden inesperada: ${q.sql}`);
      const [, table, column, json] = m;
      const [next, id, old] = q.values as [string, string, string];
      const row = store[table]?.[id];
      if (!row || row[column] === null) return 0;
      const same = json ? sameJson(row[column] as string, old) : row[column] === old;
      if (!same) return 0;
      row[column] = next;
      return 1;
    },
  };
  return db as unknown as PrismaClient;
}

const TURNS = [{ role: 'user', content: 'Me duele la muela', at: 'x' }];

function seed(): Store {
  return {
    ChatbotConversation: {
      c1: { transcript: JSON.stringify(TURNS) },
      c2: { transcript: null },
      c3: { transcript: JSON.stringify([]) },
    },
    ConversationDigest: { d1: { summary_text: 'Dos citas', highlights: JSON.stringify(['Ana']) } },
    Lead: {
      l1: { summary: 'Quiere implantes', score_reason: null },
      l2: { summary: '', score_reason: 'Pide precio' },
    },
    ChannelWebhookDelivery: { w1: { payload: JSON.stringify({ summary: 'hola' }) }, w2: { payload: '{}' } },
    chatbot_booking: { b1: { service_name: 'Limpieza', customer_name: 'Ana' } },
    CallEvent: { e1: { transcript: 'Llamo por la caldera' }, e2: { transcript: null } },
    JobCaptureDraft: { j1: { transcript: 'Termo cambiado', extracted: JSON.stringify({ amount: 340 }) } },
    Job: { k1: { raw_capture: 'Termo cambiado' } },
    ServiceQuote: { q1: { description: 'Cambiar el termo', raw_capture: null } },
    RecallDigest: { r1: { raw_response: 'el 1 y el 3' } },
    villa_booking_request: { v1: { message: 'Llegamos tarde' }, v2: { message: null } },
    cartera_enquiry: { p1: { payload: JSON.stringify({ mode: 'presencial' }) }, p2: { payload: '{}' } },
    SupportRequest: { s1: { subject: 'Horario', message: 'Mi paciente Marta…' } },
  };
}

beforeEach(() => {
  vi.stubEnv('PERSONAL_TEXT_ENCRYPTION_KEY', KEY_A);
  vi.stubEnv('PERSONAL_TEXT_ENCRYPTION_KEY_PREVIOUS', '');
  vi.stubEnv('PERSONAL_TEXT_ENCRYPTION_WRITES', 'on');
});
afterEach(() => vi.unstubAllEnvs());

const keyIdOf = (hex: string) => {
  vi.stubEnv('PERSONAL_TEXT_ENCRYPTION_KEY', hex);
  const id = personalTextKeyStatus().keyId as string;
  return id;
};

describe('classify', () => {
  it('vacío, claro y cifrado, en texto y en Json', () => {
    expect(classify('text', null)).toEqual({ kind: 'empty' });
    expect(classify('text', '')).toEqual({ kind: 'empty' });
    expect(classify('text', 'hola')).toEqual({ kind: 'plain' });
    expect(classify('text', sealText('hola'))).toMatchObject({ kind: 'sealed' });
    for (const empty of ['null', '[]', '{}']) expect(classify('json', empty)).toEqual({ kind: 'empty' });
    expect(classify('json', JSON.stringify(TURNS))).toEqual({ kind: 'plain' });
    expect(classify('json', JSON.stringify(sealJson(TURNS)))).toMatchObject({ kind: 'sealed' });
  });

  it('cubre los ocho campos de la fase A y los once de la fase B', () => {
    expect(PERSONAL_TEXT_FIELDS.map((f) => f.name)).toEqual([
      'ChatbotConversation.transcript',
      'ConversationDigest.summaryText',
      'ConversationDigest.highlights',
      'Lead.summary',
      'Lead.scoreReason',
      'ChannelWebhookDelivery.payload',
      'ChatbotBooking.serviceName',
      'ChatbotBooking.customerName',
      'CallEvent.transcript',
      'JobCaptureDraft.transcript',
      'JobCaptureDraft.extracted',
      'Job.rawCapture',
      'ServiceQuote.description',
      'ServiceQuote.rawCapture',
      'RecallDigest.rawResponse',
      'VillaBookingRequest.message',
      'CarteraEnquiry.payload',
      'SupportRequest.subject',
      'SupportRequest.message',
    ]);
  });
});

describe('cifrar lo guardado', () => {
  it('el modo prueba solo cuenta', async () => {
    const store = seed();
    const before = JSON.stringify(store);
    const r = await convertPersonalTexts(fakeDb(store), { mode: 'seal' });
    expect(r.dryRun).toBe(true);
    expect(JSON.stringify(store)).toBe(before);
    expect(r.fields['ChatbotConversation.transcript']).toMatchObject({ plain: 1, empty: 2, converted: 1 });
    expect(r.fields['Lead.summary']).toMatchObject({ plain: 1, empty: 1, converted: 1 });
    expect(r.fields['ChannelWebhookDelivery.payload']).toMatchObject({ plain: 1, empty: 1, converted: 1 });
  });

  it('cifra lo que está en claro, deja lo vacío, y vuelve igual', async () => {
    const store = seed();
    const r = await convertPersonalTexts(fakeDb(store), { mode: 'seal', dryRun: false, batchSize: 1 });
    const id = r.keyId as string;
    expect(r.done).toBe(true);
    expect(r.fields['ChatbotConversation.transcript']).toEqual({
      plain: 0, sealed: { [id]: 1 }, empty: 2, unreadable: 0, converted: 1, conflicts: 0,
    });
    expect(openJson(JSON.parse(store.ChatbotConversation.c1.transcript as string))).toEqual(TURNS);
    expect(store.ChatbotConversation.c2.transcript).toBeNull();
    expect(store.ChatbotConversation.c3.transcript).toBe('[]');
    expect(store.ChannelWebhookDelivery.w2.payload).toBe('{}');
    expect(store.Lead.l2.summary).toBe('');
    expect(store.Lead.l1.score_reason).toBeNull();
    expect(openText(store.Lead.l1.summary as string)).toBe('Quiere implantes');
    expect(openText(store.chatbot_booking.b1.customer_name as string)).toBe('Ana');
    expect(openJson(JSON.parse(store.ConversationDigest.d1.highlights as string))).toEqual(['Ana']);
    for (const f of Object.values(r.fields)) expect(f.plain).toBe(0);
    // Fase B
    expect(openText(store.CallEvent.e1.transcript as string)).toBe('Llamo por la caldera');
    expect(store.CallEvent.e2.transcript).toBeNull();
    expect(openJson(JSON.parse(store.JobCaptureDraft.j1.extracted as string))).toEqual({ amount: 340 });
    expect(openJson(JSON.parse(store.cartera_enquiry.p1.payload as string))).toEqual({ mode: 'presencial' });
    expect(store.cartera_enquiry.p2.payload).toBe('{}');
    expect(openText(store.SupportRequest.s1.message as string)).toBe('Mi paciente Marta…');
    expect(r.fields['VillaBookingRequest.message']).toMatchObject({ converted: 1, empty: 1 });
  });

  it('una segunda pasada no cambia nada', async () => {
    const store = seed();
    await convertPersonalTexts(fakeDb(store), { mode: 'seal', dryRun: false });
    const once = JSON.stringify(store);
    const r = await convertPersonalTexts(fakeDb(store), { mode: 'seal', dryRun: false });
    expect(JSON.stringify(store)).toBe(once);
    for (const f of Object.values(r.fields)) expect(f.converted).toBe(0);
  });

  it('si el chat escribe a la vez, no pisa lo que escribió', async () => {
    const store = seed();
    const nuevo = JSON.stringify(sealJson([...TURNS, { role: 'assistant', content: 'Te doy cita', at: 'y' }]));
    const r = await convertPersonalTexts(fakeDb(store), {
      mode: 'seal',
      dryRun: false,
      beforeWrite: async (field, id) => {
        if (field === 'ChatbotConversation.transcript' && id === 'c1') store.ChatbotConversation.c1.transcript = nuevo;
      },
    });
    expect(store.ChatbotConversation.c1.transcript).toBe(nuevo);
    expect(r.fields['ChatbotConversation.transcript']).toMatchObject({ conflicts: 1, converted: 0 });
  });

  it('lo que no se puede leer se cuenta y no se toca', async () => {
    vi.stubEnv('PERSONAL_TEXT_ENCRYPTION_KEY', KEY_C);
    const ajeno = sealText('de otra clave');
    vi.stubEnv('PERSONAL_TEXT_ENCRYPTION_KEY', KEY_A);
    const store = seed();
    store.Lead.l1.summary = ajeno;
    const r = await convertPersonalTexts(fakeDb(store), { mode: 'seal', dryRun: false });
    expect(store.Lead.l1.summary).toBe(ajeno);
    expect(r.fields['Lead.summary'].unreadable).toBe(1);
  });

  it('se para al acabarse el tiempo y dice que no ha terminado', async () => {
    let t = 0;
    const r = await convertPersonalTexts(fakeDb(seed()), { mode: 'seal', dryRun: false, timeBudgetMs: 5, now: () => (t += 3) });
    expect(r.done).toBe(false);
  });

  it('no escribe sin clave ni con el interruptor en off', async () => {
    vi.stubEnv('PERSONAL_TEXT_ENCRYPTION_KEY', '');
    await expect(convertPersonalTexts(fakeDb(seed()), { mode: 'seal', dryRun: false })).rejects.toThrow(ConversionRefusedError);
    vi.stubEnv('PERSONAL_TEXT_ENCRYPTION_KEY', KEY_A);
    vi.stubEnv('PERSONAL_TEXT_ENCRYPTION_WRITES', 'off');
    await expect(convertPersonalTexts(fakeDb(seed()), { mode: 'seal', dryRun: false })).rejects.toThrow('writes_off');
  });
});

describe('descifrar (vuelta atrás completa)', () => {
  it('deja todo como estaba antes de cifrar', async () => {
    const store = seed();
    const original = JSON.parse(JSON.stringify(store)) as Store;
    await convertPersonalTexts(fakeDb(store), { mode: 'seal', dryRun: false });
    vi.stubEnv('PERSONAL_TEXT_ENCRYPTION_WRITES', 'off');
    const dry = await convertPersonalTexts(fakeDb(store), { mode: 'unseal' });
    expect(dry.fields['Lead.summary'].converted).toBe(1);
    const r = await convertPersonalTexts(fakeDb(store), { mode: 'unseal', dryRun: false });
    for (const [table, rows] of Object.entries(original)) {
      for (const [id, cols] of Object.entries(rows)) {
        for (const [col, value] of Object.entries(cols)) {
          const now = store[table][id][col];
          if (value !== null && /^[[{]/.test(value)) expect(JSON.parse(now as string)).toEqual(JSON.parse(value));
          else expect(now).toBe(value);
        }
      }
    }
    for (const f of Object.values(r.fields)) expect(f.sealed).toEqual({});
  });

  it('se niega con la escritura cifrada encendida: lo nuevo seguiría cifrándose', async () => {
    await expect(convertPersonalTexts(fakeDb(seed()), { mode: 'unseal', dryRun: false })).rejects.toThrow('writes_on');
  });
});

describe('cambio de clave', () => {
  it('lee con la anterior, cifra con la nueva y recifra lo antiguo', async () => {
    const idA = keyIdOf(KEY_A);
    const store = seed();
    await convertPersonalTexts(fakeDb(store), { mode: 'seal', dryRun: false });
    expect(sealedKeyId(store.Lead.l1.summary)).toBe(idA);

    // Clave nueva B; la A pasa a anterior.
    const idB = keyIdOf(KEY_B);
    vi.stubEnv('PERSONAL_TEXT_ENCRYPTION_KEY_PREVIOUS', KEY_A);
    expect(personalTextKeyStatus()).toMatchObject({ keyId: idB, previous: { status: 'ok', keyId: idA } });
    expect(openText(store.Lead.l1.summary as string)).toBe('Quiere implantes');
    expect(sealedKeyId(sealText('nuevo'))).toBe(idB);

    const r = await convertPersonalTexts(fakeDb(store), { mode: 'seal', dryRun: false });
    expect(r.fields['Lead.summary'].sealed).toEqual({ [idB]: 1 });
    expect(r.fields['ChatbotConversation.transcript'].sealed).toEqual({ [idB]: 1 });

    // Retirada la A, todo se sigue leyendo.
    vi.stubEnv('PERSONAL_TEXT_ENCRYPTION_KEY_PREVIOUS', '');
    expect(openText(store.Lead.l1.summary as string)).toBe('Quiere implantes');
    expect(openJson(JSON.parse(store.ChatbotConversation.c1.transcript as string))).toEqual(TURNS);
  });

  it('una clave anterior mal escrita impide convertir', async () => {
    vi.stubEnv('PERSONAL_TEXT_ENCRYPTION_KEY_PREVIOUS', 'zz');
    await expect(convertPersonalTexts(fakeDb(seed()), { mode: 'seal', dryRun: false })).rejects.toThrow('previous_key_invalid');
  });
});
