import 'server-only';
import { Prisma, type PrismaClient } from '@prisma/client';
import {
  isSealed,
  openJson,
  openText,
  personalTextKeyStatus,
  personalTextWritesEnabled,
  sealedKeyId,
  sealTextWithCurrentKey,
  UnreadablePersonalTextError,
} from './personal-text-crypto';

// =============================================================================
// Pasar lo guardado de una forma a otra (PR 5, 21/12/2026). Fases A y B
// (la B, desde la PR 6 del 22/12/2026).
//
//   - 'seal':   lo que está en claro, o cifrado con la clave ANTERIOR, queda
//               cifrado con la actual. Es la conversión y también el último
//               paso de un cambio de clave.
//   - 'unseal': lo cifrado vuelve a quedar en claro. La vuelta atrás completa;
//               antes hay que poner PERSONAL_TEXT_ENCRYPTION_WRITES=off, o lo
//               nuevo se seguiría guardando cifrado.
//   - 'census': solo cuenta.
//
// Con `dryRun` no escribe: cuenta lo que haría.
//
// CUIDADOS
//   - Fila a fila y por lotes, sin transacciones largas: el chat sigue
//     escribiendo mientras tanto y no espera a nadie.
//   - Cada UPDATE lleva el valor leído en el WHERE. Si el chat escribió entre
//     medias, no actualiza nada, cuenta un `conflict` y lo deja como está: lo
//     que escribió el chat ya va cifrado, y otra pasada recoge lo que falte.
//   - SQL directo a propósito: `Lead.updatedAt` y `ChatbotBooking.updatedAt`
//     son @updatedAt de Prisma y ordenan cosas (los ejemplos de la IA). Una
//     conversión no es un cambio de la fila y no debe moverlos.
//   - Antes de escribir un cifrado, lo descifra y comprueba que sale igual.
//   - No toca NULL, '' ni `{}`/`[]`/null de Json (el vaciado a los 30 días
//     deja `{}`), ni lo que ya está como se pide. Lo que no se puede leer
//     (otra clave, roto) se cuenta como `unreadable` y no se toca.
// =============================================================================

export type ConversionMode = 'seal' | 'unseal' | 'census';

interface Field {
  /** Nombre para el informe: «Modelo.campo». */
  name: string;
  table: string;
  column: string;
  kind: 'text' | 'json';
}

export const PHASE_A_FIELDS: readonly Field[] = [
  { name: 'ChatbotConversation.transcript', table: 'ChatbotConversation', column: 'transcript', kind: 'json' },
  { name: 'ConversationDigest.summaryText', table: 'ConversationDigest', column: 'summary_text', kind: 'text' },
  { name: 'ConversationDigest.highlights', table: 'ConversationDigest', column: 'highlights', kind: 'json' },
  { name: 'Lead.summary', table: 'Lead', column: 'summary', kind: 'text' },
  { name: 'Lead.scoreReason', table: 'Lead', column: 'score_reason', kind: 'text' },
  { name: 'ChannelWebhookDelivery.payload', table: 'ChannelWebhookDelivery', column: 'payload', kind: 'json' },
  { name: 'ChatbotBooking.serviceName', table: 'chatbot_booking', column: 'service_name', kind: 'text' },
  { name: 'ChatbotBooking.customerName', table: 'chatbot_booking', column: 'customer_name', kind: 'text' },
];

/** Fase B: llamadas, notas de voz, villas, cartera y peticiones de ayuda. */
export const PHASE_B_FIELDS: readonly Field[] = [
  { name: 'CallEvent.transcript', table: 'CallEvent', column: 'transcript', kind: 'text' },
  { name: 'JobCaptureDraft.transcript', table: 'JobCaptureDraft', column: 'transcript', kind: 'text' },
  { name: 'JobCaptureDraft.extracted', table: 'JobCaptureDraft', column: 'extracted', kind: 'json' },
  { name: 'Job.rawCapture', table: 'Job', column: 'raw_capture', kind: 'text' },
  { name: 'ServiceQuote.description', table: 'ServiceQuote', column: 'description', kind: 'text' },
  { name: 'ServiceQuote.rawCapture', table: 'ServiceQuote', column: 'raw_capture', kind: 'text' },
  { name: 'RecallDigest.rawResponse', table: 'RecallDigest', column: 'raw_response', kind: 'text' },
  { name: 'VillaBookingRequest.message', table: 'villa_booking_request', column: 'message', kind: 'text' },
  { name: 'CarteraEnquiry.payload', table: 'cartera_enquiry', column: 'payload', kind: 'json' },
  { name: 'SupportRequest.subject', table: 'SupportRequest', column: 'subject', kind: 'text' },
  { name: 'SupportRequest.message', table: 'SupportRequest', column: 'message', kind: 'text' },
];

/** Todo lo que se cifra. La conversión y el recuento recorren esta lista. */
export const PERSONAL_TEXT_FIELDS: readonly Field[] = [...PHASE_A_FIELDS, ...PHASE_B_FIELDS];

export interface FieldCount {
  /** Recuento al acabar (en dryRun, el de ahora). */
  plain: number;
  sealed: Record<string, number>;
  empty: number;
  unreadable: number;
  /** Lo que se ha convertido (en dryRun, lo que se convertiría). */
  converted: number;
  /** Filas que cambiaron mientras tanto: se dejan para otra pasada. */
  conflicts: number;
}

export interface ConversionResult {
  mode: ConversionMode;
  dryRun: boolean;
  /** false si se acabó el tiempo: se vuelve a llamar y sigue. */
  done: boolean;
  keyId: string | null;
  fields: Record<string, FieldCount>;
}

export interface ConversionOptions {
  mode: ConversionMode;
  dryRun?: boolean;
  batchSize?: number;
  /** Corta al pasar este tiempo, entre lotes; la siguiente llamada sigue. */
  timeBudgetMs?: number;
  /** Pausa entre lotes, para no acaparar la base. */
  pauseMs?: number;
  now?: () => number;
  /** Solo tests: se llama entre leer una fila y escribirla. */
  beforeWrite?: (field: string, id: string) => Promise<void>;
}

export class ConversionRefusedError extends Error {
  constructor(public readonly reason: 'key_missing' | 'writes_off' | 'writes_on' | 'previous_key_invalid') {
    super(`conversion_refused:${reason}`);
    this.name = 'ConversionRefusedError';
  }
}

type State = { kind: 'empty' } | { kind: 'plain' } | { kind: 'sealed'; keyId: string };

/** En qué forma está un valor. `raw` es la columna como texto (Json: su JSON). */
export function classify(kind: Field['kind'], raw: string | null): State {
  if (raw === null) return { kind: 'empty' };
  if (kind === 'text') {
    if (raw === '') return { kind: 'empty' };
    const id = sealedKeyId(raw);
    return id ? { kind: 'sealed', keyId: id } : { kind: 'plain' };
  }
  const value = JSON.parse(raw) as Prisma.JsonValue;
  if (value === null) return { kind: 'empty' };
  if (Array.isArray(value) && value.length === 0) return { kind: 'empty' };
  if (typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === 0) return { kind: 'empty' };
  if (typeof value === 'string' && value.startsWith('kte1:')) {
    return { kind: 'sealed', keyId: sealedKeyId(value) ?? '?' };
  }
  return { kind: 'plain' };
}

/** El valor nuevo, como texto para el SQL, o null si no hay que tocarlo.
 *  Lanza UnreadablePersonalTextError si no se puede leer. */
function convert(field: Field, raw: string, state: State, mode: ConversionMode, keyId: string | null): string | null {
  if (mode === 'census' || state.kind === 'empty') return null;
  const isJson = field.kind === 'json';
  if (mode === 'seal') {
    if (state.kind === 'sealed' && state.keyId === keyId) return null;
    // Claro, o cifrado con la anterior: se lee y se cifra con la actual.
    const plain = isJson ? JSON.stringify(openJson(JSON.parse(raw) as Prisma.JsonValue)) : openText(raw);
    const sealed = sealTextWithCurrentKey(plain);
    const back = openText(sealed);
    if (back !== plain) throw new UnreadablePersonalTextError('corrupt');
    return isJson ? JSON.stringify(sealed) : sealed;
  }
  // unseal
  if (state.kind !== 'sealed') return null;
  if (isJson) {
    const sealed = JSON.parse(raw) as string;
    if (!isSealed(sealed)) throw new UnreadablePersonalTextError('corrupt');
    return JSON.stringify(openJson(sealed));
  }
  return openText(raw);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function convertPersonalTexts(prisma: PrismaClient, options: ConversionOptions): Promise<ConversionResult> {
  const mode = options.mode;
  const dryRun = options.dryRun ?? true;
  const batchSize = Math.max(1, Math.min(options.batchSize ?? 100, 1000));
  const now = options.now ?? Date.now;
  const deadline = now() + (options.timeBudgetMs ?? 20_000);

  const status = personalTextKeyStatus();
  if (mode !== 'census' && !dryRun) {
    if (status.previous.status === 'invalid') throw new ConversionRefusedError('previous_key_invalid');
    if (status.status !== 'ok') throw new ConversionRefusedError('key_missing');
    // Que la conversión y lo que escribe el chat vayan en el mismo sentido.
    if (mode === 'seal' && !personalTextWritesEnabled()) throw new ConversionRefusedError('writes_off');
    if (mode === 'unseal' && personalTextWritesEnabled()) throw new ConversionRefusedError('writes_on');
  }
  const keyId = status.keyId;

  const fields: Record<string, FieldCount> = {};
  let done = true;

  outer: for (const field of PERSONAL_TEXT_FIELDS) {
    const count: FieldCount = { plain: 0, sealed: {}, empty: 0, unreadable: 0, converted: 0, conflicts: 0 };
    fields[field.name] = count;
    const table = Prisma.raw(`"${field.table}"`);
    const col = Prisma.raw(`"${field.column}"`);
    const asText = field.kind === 'json' ? Prisma.sql`${col}::text` : col;
    let lastId = '';

    for (;;) {
      if (now() > deadline) {
        done = false;
        break outer;
      }
      const rows = await prisma.$queryRaw<Array<{ id: string; raw: string | null }>>(Prisma.sql`
        SELECT "id"::text AS id, ${asText} AS raw
        FROM ${table}
        WHERE "id"::text > ${lastId}
        ORDER BY "id"::text
        LIMIT ${batchSize}`);
      if (rows.length === 0) break;
      lastId = rows[rows.length - 1].id;

      for (const row of rows) {
        const state = classify(field.kind, row.raw);
        let next: string | null;
        try {
          next = row.raw === null ? null : convert(field, row.raw, state, mode, keyId);
        } catch (err) {
          if (!(err instanceof UnreadablePersonalTextError)) throw err;
          count.unreadable += 1;
          continue;
        }

        let after = state;
        if (next !== null) {
          if (dryRun) {
            count.converted += 1;
          } else {
            await options.beforeWrite?.(field.name, row.id);
            const written = field.kind === 'json'
              ? await prisma.$executeRaw(Prisma.sql`
                  UPDATE ${table} SET ${col} = ${next}::jsonb
                  WHERE "id"::text = ${row.id} AND ${col} = ${row.raw}::jsonb`)
              : await prisma.$executeRaw(Prisma.sql`
                  UPDATE ${table} SET ${col} = ${next}
                  WHERE "id"::text = ${row.id} AND ${col} = ${row.raw}`);
            if (written === 1) {
              count.converted += 1;
              after = classify(field.kind, next);
            } else {
              count.conflicts += 1;
              continue;
            }
          }
        }
        if (after.kind === 'empty') count.empty += 1;
        else if (after.kind === 'plain') count.plain += 1;
        else count.sealed[after.keyId] = (count.sealed[after.keyId] ?? 0) + 1;
      }

      if (rows.length < batchSize) break;
      if (options.pauseMs) await sleep(options.pauseMs);
    }
  }

  return { mode, dryRun, done, keyId, fields };
}
