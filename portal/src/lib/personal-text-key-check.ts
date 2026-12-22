import 'server-only';
import { Prisma, type PrismaClient } from '@prisma/client';
import { PERSONAL_TEXT_FIELDS } from './personal-text-conversion';
import { personalTextKeyStatus, personalTextWritesEnabled, type PersonalTextKeyStatus } from './personal-text-crypto';

// =============================================================================
// ¿Tiene este servidor la clave con la que están cifrados sus textos?
//
// Lo pregunta deploy.yml después de cada despliegue. Hostinger reescribe el
// .env de la VPS entero cada vez (CLAUDE.md, trampa 2), y una clave que se
// pierde o cambia ahí no daría un fallo visible hasta que alguien abriera una
// conversación.
//
// Los datos deciden qué es grave, no una opción de configuración:
//   - sin clave y SIN nada cifrado → 'not_configured'. El portal funciona
//     igual; el despliegue avisa y sigue.
//   - clave mal escrita, o filas cifradas con una clave que no está →
//     'broken'. El despliegue falla.
//   - sin clave con la escritura cifrada encendida (PR 4) → 'broken': el chat
//     no podría guardar nada.
//   - durante un cambio de clave (PR 5) valen las filas de la actual y de la
//     anterior; una anterior mal escrita → 'broken'.
//
// Solo mira columnas Json. Ahí el texto en claro es siempre una lista o un
// objeto, así que una cadena solo puede ser nuestro cifrado. En una columna
// String cualquiera podría escribir `kte1:…` en un formulario y poner en rojo
// los despliegues. El chat pasa siempre por una de estas tres.
// =============================================================================

const JSON_COLUMNS = [
  { table: 'ChatbotConversation', column: 'transcript' },
  { table: 'ConversationDigest', column: 'highlights' },
  { table: 'ChannelWebhookDelivery', column: 'payload' },
  // Fase B (PR 6): también objetos siempre, nunca una cadena escrita a mano.
  { table: 'JobCaptureDraft', column: 'extracted' },
  { table: 'cartera_enquiry', column: 'payload' },
] as const;

export interface PersonalTextKeyCheck {
  verdict: 'ok' | 'not_configured' | 'broken';
  key: PersonalTextKeyStatus;
  /** Si lo nuevo se guarda cifrado (PERSONAL_TEXT_ENCRYPTION_WRITES). */
  writes: boolean;
  /** Filas cifradas por id de clave. Solo recuentos. */
  sealedRows: Record<string, number>;
  /** Informativo, no decide el veredicto: filas cifradas de cada campo de la
   *  fases A y B por id de clave, también las columnas de texto. Sirve para ver
   *  cuándo una conversión o un cambio de clave ha terminado. */
  sealedRowsByField: Record<string, Record<string, number>>;
}

export function keyVerdict(
  key: PersonalTextKeyStatus,
  sealedRows: Record<string, number>,
  writes = false,
): PersonalTextKeyCheck['verdict'] {
  if (key.status === 'invalid' || key.previous.status === 'invalid') return 'broken';
  const ids = Object.keys(sealedRows);
  if (key.status === 'missing') return ids.length === 0 && !writes ? 'not_configured' : 'broken';
  return ids.every((id) => id === key.keyId || id === key.previous.keyId) ? 'ok' : 'broken';
}

export async function checkPersonalTextKey(prisma: PrismaClient): Promise<PersonalTextKeyCheck> {
  const sealedRows: Record<string, number> = {};
  for (const { table, column } of JSON_COLUMNS) {
    const col = Prisma.raw(`"${column}"`);
    const rows = await prisma.$queryRaw<Array<{ key_id: string; n: number }>>(Prisma.sql`
      SELECT split_part(${col} #>> '{}', ':', 2) AS key_id, count(*)::int AS n
      FROM ${Prisma.raw(`"${table}"`)}
      WHERE jsonb_typeof(${col}) = 'string'
      GROUP BY 1`);
    for (const row of rows) sealedRows[row.key_id] = (sealedRows[row.key_id] ?? 0) + row.n;
  }
  const sealedRowsByField: Record<string, Record<string, number>> = {};
  for (const field of PERSONAL_TEXT_FIELDS) {
    const col = Prisma.raw(`"${field.column}"`);
    const value = field.kind === 'json' ? Prisma.sql`${col} #>> '{}'` : col;
    const where =
      field.kind === 'json' ? Prisma.sql`jsonb_typeof(${col}) = 'string'` : Prisma.sql`${col} LIKE 'kte1:%'`;
    const rows = await prisma.$queryRaw<Array<{ key_id: string; n: number }>>(Prisma.sql`
      SELECT split_part(${value}, ':', 2) AS key_id, count(*)::int AS n
      FROM ${Prisma.raw(`"${field.table}"`)}
      WHERE ${where}
      GROUP BY 1`);
    sealedRowsByField[field.name] = Object.fromEntries(rows.map((r) => [r.key_id, r.n]));
  }
  const key = personalTextKeyStatus();
  const writes = personalTextWritesEnabled();
  return { verdict: keyVerdict(key, sealedRows, writes), key, writes, sealedRows, sealedRowsByField };
}
