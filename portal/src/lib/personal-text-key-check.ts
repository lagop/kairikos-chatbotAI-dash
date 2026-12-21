import 'server-only';
import { Prisma, type PrismaClient } from '@prisma/client';
import { personalTextKeyStatus, type PersonalTextKeyStatus } from './personal-text-crypto';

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
] as const;

export interface PersonalTextKeyCheck {
  verdict: 'ok' | 'not_configured' | 'broken';
  key: PersonalTextKeyStatus;
  /** Filas cifradas por id de clave. Solo recuentos. */
  sealedRows: Record<string, number>;
}

export function keyVerdict(key: PersonalTextKeyStatus, sealedRows: Record<string, number>): PersonalTextKeyCheck['verdict'] {
  if (key.status === 'invalid') return 'broken';
  const ids = Object.keys(sealedRows);
  if (key.status === 'missing') return ids.length === 0 ? 'not_configured' : 'broken';
  return ids.every((id) => id === key.keyId) ? 'ok' : 'broken';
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
  const key = personalTextKeyStatus();
  return { verdict: keyVerdict(key, sealedRows), key, sealedRows };
}
