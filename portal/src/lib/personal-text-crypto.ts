import 'server-only';
import * as crypto from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { decryptBuffer, encryptBuffer } from './operator-crypto';
import { logError } from './observability';

// =============================================================================
// El cifrado de los textos libres que escriben las personas: conversaciones
// del chat, resúmenes, solicitudes, transcripciones de llamadas (18/12/2026).
//
// Lo que alguien le cuenta al chat de una clínica es un dato de salud (art. 9
// RGPD). Con esto, quien se lleve la base de datos o una copia no lo lee. NO
// protege de quien entre en el servidor: la clave está en su entorno.
//
// FORMATO — `kte1:<id de clave>:<iv>:<tag>:<texto cifrado>`, en base64url y
// EN LA MISMA COLUMNA que ocupaba el texto. Así conviven filas con y sin
// cifrar, no hay migración y un campo a NULL sigue a NULL. (Las credenciales
// usan tres columnas; aquí obligaría a duplicar cada campo.) En una columna
// Json se guarda como una cadena JSON.
//
// EL ID DE CLAVE va en cada valor, y `resolveKey` es el único sitio que lo
// traduce a una clave. Hoy solo hay una y su id es su huella. Ese hueco es el
// que permitirá rotarla, o pasar a una clave por cliente, sin volver a tocar
// el formato ni lo ya cifrado.
//
// UN TEXTO ILEGIBLE NUNCA ES UN TEXTO VACÍO. Los guardados del chat leen la
// conversación, añaden un turno y la reescriben entera: devolver [] cuando
// falta la clave borraría el historial con el mensaje siguiente. Por eso
// `openText`/`openJson` LANZAN. Las pantallas y los listados usan
// `readText`/`readJson`, que no tumban la página: avisan en el log y dan un
// texto que dice lo que pasa. Nunca escribas en la base lo que devuelven.
// =============================================================================

export const PERSONAL_TEXT_KEY_ENV = 'PERSONAL_TEXT_ENCRYPTION_KEY';

/**
 * El interruptor de vuelta atrás (PR 4, 21/12/2026). Con `off`, lo nuevo se
 * guarda en claro y todo lo demás sigue igual: lo ya cifrado se lee con la
 * clave. Vacía o cualquier otro valor: se cifra. Para dejar de cifrar sin
 * desplegar código anterior a la lectura de las dos formas, que borraría
 * conversaciones (docs/datos-de-clientes-rgpd.md).
 */
export const PERSONAL_TEXT_WRITES_ENV = 'PERSONAL_TEXT_ENCRYPTION_WRITES';

export function personalTextWritesEnabled(): boolean {
  return (process.env[PERSONAL_TEXT_WRITES_ENV] || '').trim().toLowerCase() !== 'off';
}

const PREFIX = 'kte1';
const SEALED = /^kte1:([A-Za-z0-9_-]{1,64}):([A-Za-z0-9_-]{22}):([A-Za-z0-9_-]{22}):([A-Za-z0-9_-]*)$/;

export type UnreadableReason = 'key_missing' | 'key_invalid' | 'key_unknown' | 'corrupt';

/** El mensaje no lleva nunca ni el texto ni el cifrado: acaba en el log. */
export class UnreadablePersonalTextError extends Error {
  constructor(public readonly reason: UnreadableReason) {
    super(`unreadable_personal_text:${reason}`);
    this.name = 'UnreadablePersonalTextError';
  }
}

interface Key {
  id: string;
  bytes: Buffer;
}

/** La huella de una clave: la identifica sin revelarla (la clave son 256 bits
 *  al azar). Sirve también para comprobar que una copia guardada es la buena. */
export function personalTextKeyId(bytes: Buffer): string {
  return crypto.createHash('sha256').update(bytes).digest('hex').slice(0, 12);
}

/** Vacía cuenta como ausente: docker-compose declara la variable aunque no
 *  tenga valor (CLAUDE.md, trampa 4). */
function currentKey(): Key {
  const raw = (process.env[PERSONAL_TEXT_KEY_ENV] || '').trim();
  if (!raw) throw new UnreadablePersonalTextError('key_missing');
  if (!/^[0-9a-f]{64}$/i.test(raw)) throw new UnreadablePersonalTextError('key_invalid');
  const bytes = Buffer.from(raw, 'hex');
  return { id: personalTextKeyId(bytes), bytes };
}

function resolveKey(id: string): Buffer {
  const key = currentKey();
  if (key.id !== id) throw new UnreadablePersonalTextError('key_unknown');
  return key.bytes;
}

export type PersonalTextKeyStatus = { status: 'ok'; keyId: string } | { status: 'missing' | 'invalid'; keyId: null };

export function personalTextKeyStatus(): PersonalTextKeyStatus {
  try {
    return { status: 'ok', keyId: currentKey().id };
  } catch (err) {
    const invalid = err instanceof UnreadablePersonalTextError && err.reason === 'key_invalid';
    return { status: invalid ? 'invalid' : 'missing', keyId: null };
  }
}

export function isSealed(value: unknown): value is string {
  return typeof value === 'string' && SEALED.test(value);
}

// ---------------------------------------------------------------------------
// Cifrar
// ---------------------------------------------------------------------------

/** La clave para cifrar. Sin ella, o mal escrita, lanza y lo deja en el log:
 *  nunca se guarda en claro por no poder cifrar. */
function sealingKey(): Key {
  try {
    return currentKey();
  } catch (err) {
    logError('personal_text.seal_failed', err, { route: 'lib/personal-text-crypto.ts' });
    throw err;
  }
}

/** Lanza si hoy no se podría guardar un texto: para fallar antes de gastar
 *  una llamada a la IA cuya respuesta no se podrá guardar. */
export function assertCanSealPersonalText(): void {
  if (personalTextWritesEnabled()) sealingKey();
}

/**
 * Lo que se guarda en una columna String con texto de personas. Toda escritura
 * pasa por aquí (tests/unit/personal-text-writers-guard.test.ts). NULL sigue
 * siendo NULL. Con el interruptor en `off`, devuelve el texto tal cual.
 */
export function sealText(plain: string): string;
export function sealText(plain: string | null): string | null;
export function sealText(plain: string | null): string | null {
  if (plain === null || !personalTextWritesEnabled()) return plain;
  const key = sealingKey();
  const { iv, tag, ciphertext } = encryptBuffer(plain, key.bytes);
  return [PREFIX, key.id, iv.toString('base64url'), tag.toString('base64url'), ciphertext.toString('base64url')].join(':');
}

/** Como `sealText`, para una columna Json: guarda una cadena JSON cifrada. */
export function sealJson(value: Prisma.InputJsonValue): Prisma.InputJsonValue {
  if (!personalTextWritesEnabled()) return value;
  return sealText(JSON.stringify(value));
}

// ---------------------------------------------------------------------------
// Leer las dos formas
// ---------------------------------------------------------------------------

function unseal(value: string): string {
  const match = SEALED.exec(value);
  if (!match) throw new UnreadablePersonalTextError('corrupt');
  const key = resolveKey(match[1]);
  try {
    return decryptBuffer(
      {
        iv: Buffer.from(match[2], 'base64url'),
        tag: Buffer.from(match[3], 'base64url'),
        ciphertext: Buffer.from(match[4], 'base64url'),
      },
      key,
    );
  } catch {
    throw new UnreadablePersonalTextError('corrupt');
  }
}

/** El texto de una columna String, cifrado o no. Lanza si no se puede leer:
 *  es la que usa todo lo que vuelve a escribir lo leído. */
export function openText(value: string): string;
export function openText(value: string | null): string | null;
export function openText(value: string | null): string | null {
  return isSealed(value) ? unseal(value) : value;
}

/**
 * El valor de una columna Json, cifrado o no. Lanza si no se puede leer.
 *
 * Aquí una cadena con el prefijo y la forma rota también lanza: estas columnas
 * guardan listas y objetos, así que nadie ha podido escribirla desde fuera. En
 * una columna String sí (es lo que una persona teclea), y por eso `openText`
 * la trata como texto normal.
 */
export function openJson(value: Prisma.JsonValue): Prisma.JsonValue {
  if (typeof value !== 'string' || !value.startsWith(`${PREFIX}:`)) return value;
  const text = unseal(value);
  try {
    return JSON.parse(text) as Prisma.JsonValue;
  } catch {
    throw new UnreadablePersonalTextError('corrupt');
  }
}

// ---------------------------------------------------------------------------
// Leer para enseñar: nunca lanzan
// ---------------------------------------------------------------------------

/** Lo que se ve en lugar de un texto que no se puede descifrar. */
export const UNREADABLE_TEXT = '[Este texto está cifrado y ahora mismo no se puede leer]';

function logUnreadable(err: unknown, where: string): void {
  logError('personal_text.unreadable', err, { route: where });
}

/** Como `openText`, para pantallas, listados y correos. Las exportaciones usan
 *  `openText`/`openJson`: un fichero incompleto no puede pasar por completo.
 *  `where` dice en el log qué se estaba leyendo («Lead.summary»). Con
 *  `fallback` null, un texto ilegible sale como si no estuviera: para lo que
 *  acaba delante de un tercero o de la IA, donde el aviso no pinta nada. */
export function readText(value: string, where: string): string;
export function readText(value: string | null, where: string, fallback?: string | null): string | null;
export function readText(value: string | null, where: string, fallback: string | null = UNREADABLE_TEXT): string | null {
  try {
    return openText(value);
  } catch (err) {
    logUnreadable(err, where);
    return fallback;
  }
}

/** Como `openJson`; un valor ilegible sale como `fallback`. */
export function readJson(value: Prisma.JsonValue, where: string, fallback: Prisma.JsonValue): Prisma.JsonValue {
  try {
    return openJson(value);
  } catch (err) {
    logUnreadable(err, where);
    return fallback;
  }
}
