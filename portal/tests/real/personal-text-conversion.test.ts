// =============================================================================
// La conversión de los textos de la fase A (lib/personal-text-conversion.ts)
// contra un Postgres DE VERDAD: SQL a mano, comparación de jsonb en el WHERE y
// que `updatedAt` no se mueva, que el test unitario no puede ver.
//
// Se salta sola sin PERSONAL_TEXT_TEST_DATABASE_URL y solo corre contra
// localhost. Base VACÍA de usar y tirar: convierte las filas de todos los
// clientes. Cómo levantarla: la cabecera de tests/real/chat-retention.test.ts
// (la misma receta, otra variable). Un archivo cada vez: si corre a la vez que
// tests/real/personal-text-key-check.test.ts, cada uno cuenta las filas del otro.
// =============================================================================

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { convertPersonalTexts } from '@/lib/personal-text-conversion';
import { checkPersonalTextKey } from '@/lib/personal-text-key-check';
import { isSealed, openJson, openText, personalTextKeyStatus, sealedKeyId, sealJson } from '@/lib/personal-text-crypto';

const URL = process.env.PERSONAL_TEXT_TEST_DATABASE_URL;
const isLocal = !!URL && /@(127\.0\.0\.1|localhost)(:\d+)?\//.test(URL);

const KEY_A = 'a1'.repeat(32);
const KEY_B = 'b2'.repeat(32);
const CLIENT = `ptc${Date.now().toString(36)}`;
const TURNS = [{ role: 'user', content: 'Me sangran las encías 🦷', at: '2026-12-18T10:00:00.000Z' }];

describe.skipIf(!isLocal)('conversión de textos contra Postgres', () => {
  const db = new PrismaClient({ datasourceUrl: URL });
  let leadId = '';
  let leadUpdatedAt: Date;

  const useKeys = (current: string, previous = '', writes = 'on') => {
    vi.stubEnv('PERSONAL_TEXT_ENCRYPTION_KEY', current);
    vi.stubEnv('PERSONAL_TEXT_ENCRYPTION_KEY_PREVIOUS', previous);
    vi.stubEnv('PERSONAL_TEXT_ENCRYPTION_WRITES', writes);
  };

  beforeAll(async () => {
    await db.chatbotClient.create({ data: { id: CLIENT, email: `${CLIENT}@example.test`, name: 'Cliente' } });
    await db.chatbotConversation.createMany({
      data: [
        { id: `${CLIENT}_claro`, clientId: CLIENT, startedAt: new Date(), transcript: TURNS },
        { id: `${CLIENT}_nula`, clientId: CLIENT, startedAt: new Date() },
        { id: `${CLIENT}_vacia`, clientId: CLIENT, startedAt: new Date(), transcript: [] },
      ],
    });
    const lead = await db.lead.create({
      data: { clientId: CLIENT, source: 'inbound', channel: 'web', status: 'nuevo', summary: 'Quiere implantes', scoreReason: null },
    });
    leadId = lead.id;
    await db.supportRequest.create({ data: { id: `${CLIENT}_ayuda`, clientId: CLIENT, subject: 'Horario', message: 'Mi paciente Marta no puede los lunes' } });
    leadUpdatedAt = lead.updatedAt;
  });
  afterEach(() => vi.unstubAllEnvs());
  afterAll(async () => {
    await db.lead.deleteMany({ where: { clientId: CLIENT } });
    await db.supportRequest.deleteMany({ where: { clientId: CLIENT } });
    await db.chatbotClient.deleteMany({ where: { id: CLIENT } });
    await db.$disconnect();
  });

  it('el ensayo no toca nada', async () => {
    useKeys(KEY_A);
    const r = await convertPersonalTexts(db, { mode: 'seal' });
    expect(r.fields['ChatbotConversation.transcript']).toMatchObject({ plain: 1, empty: 2, converted: 1 });
    const row = await db.chatbotConversation.findUniqueOrThrow({ where: { id: `${CLIENT}_claro` } });
    expect(row.transcript).toEqual(TURNS);
  });

  it('cifra, no mueve updatedAt y el endpoint lo cuenta por campo', async () => {
    useKeys(KEY_A);
    const idA = personalTextKeyStatus().keyId as string;
    const r = await convertPersonalTexts(db, { mode: 'seal', dryRun: false, batchSize: 1 });
    expect(r.fields['Lead.summary']).toMatchObject({ plain: 0, sealed: { [idA]: 1 }, converted: 1 });

    const conv = await db.chatbotConversation.findUniqueOrThrow({ where: { id: `${CLIENT}_claro` } });
    expect(JSON.stringify(conv.transcript)).not.toContain('encías');
    expect(openJson(conv.transcript)).toEqual(TURNS);
    expect((await db.chatbotConversation.findUniqueOrThrow({ where: { id: `${CLIENT}_nula` } })).transcript).toBeNull();
    expect((await db.chatbotConversation.findUniqueOrThrow({ where: { id: `${CLIENT}_vacia` } })).transcript).toEqual([]);

    const lead = await db.lead.findUniqueOrThrow({ where: { id: leadId } });
    expect(isSealed(lead.summary)).toBe(true);
    expect(openText(lead.summary)).toBe('Quiere implantes');
    expect(lead.scoreReason).toBeNull();
    expect(lead.updatedAt.getTime()).toBe(leadUpdatedAt.getTime());

    // Fase B: las once columnas existen con esos nombres (el recuento las
    // recorre todas) y una de ellas se cifra de verdad.
    expect(Object.keys(r.fields)).toHaveLength(19);
    const help = await db.supportRequest.findUniqueOrThrow({ where: { id: `${CLIENT}_ayuda` } });
    expect(isSealed(help.message)).toBe(true);
    expect(openText(help.subject)).toBe('Horario');

    const check = await checkPersonalTextKey(db);
    expect(check.verdict).toBe('ok');
    expect(check.sealedRowsByField['Lead.summary']).toEqual({ [idA]: 1 });
  });

  it('si el chat escribe entre la lectura y la escritura, gana el chat', async () => {
    useKeys(KEY_A);
    const id = `${CLIENT}_carrera`;
    await db.chatbotConversation.create({ data: { id, clientId: CLIENT, startedAt: new Date(), transcript: TURNS } });
    const nuevo = sealJson([...TURNS, { role: 'assistant', content: 'Te doy cita', at: 'y' }]);
    const r = await convertPersonalTexts(db, {
      mode: 'seal',
      dryRun: false,
      beforeWrite: async (_f, rowId) => {
        if (rowId === id) await db.chatbotConversation.update({ where: { id }, data: { transcript: nuevo } });
      },
    });
    expect(r.fields['ChatbotConversation.transcript'].conflicts).toBe(1);
    expect((await db.chatbotConversation.findUniqueOrThrow({ where: { id } })).transcript).toBe(nuevo);
  });

  it('cambio de clave: lee con las dos, recifra con la nueva', async () => {
    useKeys(KEY_B, KEY_A);
    const idB = personalTextKeyStatus().keyId as string;
    expect((await checkPersonalTextKey(db)).verdict).toBe('ok');
    await convertPersonalTexts(db, { mode: 'seal', dryRun: false });
    const lead = await db.lead.findUniqueOrThrow({ where: { id: leadId } });
    expect(sealedKeyId(lead.summary)).toBe(idB);

    useKeys(KEY_B);
    const check = await checkPersonalTextKey(db);
    expect(check.verdict).toBe('ok');
    expect(Object.keys(check.sealedRows)).toEqual([idB]);
    expect(openText(lead.summary)).toBe('Quiere implantes');
  });

  it('vuelta atrás: deja todo en claro como estaba', async () => {
    useKeys(KEY_B, '', 'off');
    await convertPersonalTexts(db, { mode: 'unseal', dryRun: false });
    expect((await db.chatbotConversation.findUniqueOrThrow({ where: { id: `${CLIENT}_claro` } })).transcript).toEqual(TURNS);
    const lead = await db.lead.findUniqueOrThrow({ where: { id: leadId } });
    expect(lead.summary).toBe('Quiere implantes');
    expect((await db.supportRequest.findUniqueOrThrow({ where: { id: `${CLIENT}_ayuda` } })).message).toBe('Mi paciente Marta no puede los lunes');
    expect(lead.updatedAt.getTime()).toBe(leadUpdatedAt.getTime());
    expect((await checkPersonalTextKey(db)).sealedRows).toEqual({});
  });
});
