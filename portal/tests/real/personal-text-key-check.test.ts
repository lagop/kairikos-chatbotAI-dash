// =============================================================================
// La comprobación de la clave de textos (lib/personal-text-key-check.ts)
// contra un Postgres DE VERDAD: la consulta lleva nombres de tabla a mano y
// operadores de jsonb, y el test unitario la mockea entera.
//
// Se salta sola sin PERSONAL_TEXT_TEST_DATABASE_URL y solo corre contra
// localhost. Cómo levantar la base: la cabecera de
// tests/real/chat-retention.test.ts (la misma receta, otra variable). Base
// vacía: cuenta las filas cifradas de todos los clientes.
// =============================================================================

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { openJson, personalTextKeyStatus, sealJson } from '@/lib/personal-text-crypto';
import { checkPersonalTextKey } from '@/lib/personal-text-key-check';

const URL = process.env.PERSONAL_TEXT_TEST_DATABASE_URL;
const isLocal = !!URL && /@(127\.0\.0\.1|localhost)(:\d+)?\//.test(URL);

const CLIENT = `ptk${Date.now().toString(36)}`;
const TURNS = [{ role: 'user', content: 'Me sangran las encías 🦷', at: '2026-12-18T10:00:00.000Z' }];

describe.skipIf(!isLocal)('clave de textos contra Postgres', () => {
  const db = new PrismaClient({ datasourceUrl: URL });

  beforeAll(async () => {
    await db.chatbotClient.create({ data: { id: CLIENT, email: `${CLIENT}@example.test`, name: 'Cliente' } });
    await db.chatbotConversation.createMany({
      data: [
        { id: `${CLIENT}_claro`, clientId: CLIENT, startedAt: new Date(), transcript: TURNS },
        { id: `${CLIENT}_nula`, clientId: CLIENT, startedAt: new Date() },
      ],
    });
  });
  afterEach(() => vi.unstubAllEnvs());
  afterAll(async () => {
    await db.chatbotClient.deleteMany({ where: { id: CLIENT } });
    await db.$disconnect();
  });

  it('con todo en claro, la clave puede faltar', async () => {
    vi.stubEnv('PERSONAL_TEXT_ENCRYPTION_KEY', '');
    // Solo si lo nuevo se guarda en claro: con la escritura cifrada (PR 4), falta.
    vi.stubEnv('PERSONAL_TEXT_ENCRYPTION_WRITES', 'off');
    expect(await checkPersonalTextKey(db)).toMatchObject({ verdict: 'not_configured', sealedRows: {} });
  });

  it('cuenta lo cifrado, lo lee de vuelta y distingue la clave buena de otra', async () => {
    vi.stubEnv('PERSONAL_TEXT_ENCRYPTION_KEY', 'a1'.repeat(32));
    const { keyId } = personalTextKeyStatus();
    const row = await db.chatbotConversation.create({
      data: { clientId: CLIENT, startedAt: new Date(), transcript: sealJson(TURNS) },
    });
    const stored = await db.chatbotConversation.findUniqueOrThrow({ where: { id: row.id } });
    expect(JSON.stringify(stored.transcript)).not.toContain('encías');
    expect(openJson(stored.transcript)).toEqual(TURNS);

    expect(await checkPersonalTextKey(db)).toMatchObject({ verdict: 'ok', sealedRows: { [keyId as string]: 1 } });
    vi.stubEnv('PERSONAL_TEXT_ENCRYPTION_KEY', 'b2'.repeat(32));
    expect((await checkPersonalTextKey(db)).verdict).toBe('broken');
    vi.stubEnv('PERSONAL_TEXT_ENCRYPTION_KEY', '');
    expect((await checkPersonalTextKey(db)).verdict).toBe('broken');
  });
});
