import 'server-only';
import type { PrismaClient, Prisma } from '@prisma/client';
import { decryptMetaToken } from './meta-business';
import { sendTemplate, isRetryableWhatsAppError, WHATSAPP_ERROR } from './whatsapp-api';
import { getTelephonyProvider, isTelephonyConfigured } from './telephony';
import type { TelephonyProvider } from './telephony';
import {
  parseBusinessHours,
  isWithinBusinessHours,
  describeNextOpening,
  type BusinessHours,
} from './recall-hours';
import {
  buildCallbackSlots,
  buildSlotList,
  slotsToJson,
  MIN_OFFERED_SLOTS,
  SLOT_HORIZON_DAYS,
  type CallbackSlot,
} from './recall-slots';
import { isNumberBlocked } from './recall-blocklist';
import { LEGAL_NOTICES } from './recall-optout';
import {
  callerLanguageFor,
  parseCallerLanguages,
  templateKey,
  type CallerLanguage,
} from './recall-caller-language';
import { recordSend, metaMessageId } from './message-ledger';
import { recordLegalBasis } from './contacts';
import { sendPushToClient } from './push-notifications';
import { summarise } from './recall-transcription';
import { logError } from './observability';
import { recallTierIncludesExtras } from './recall';
import { readText } from './personal-text-crypto';

// =============================================================================
// WP-XX (Fase 9) — the messaging engine.
//
// Everything the product actually sells happens here: a missed call turns
// into two messages, one to the person who rang and one to the owner.
//
// The rules below are not politeness. Each exists because its absence
// produces a specific, observed failure:
//
//   90-second delay  — the owner often rings back himself within seconds.
//                      An instant automated "how can we help?" lands while
//                      he is mid-dial and makes the business look like a
//                      robot that talks over its own owner.
//   business hours   — "te contestamos enseguida" sent at 23:40 is a
//                      promise the business then has to break. The
//                      out-of-hours message promises a time it can keep.
//   blocklist        — answering a cold-call sales robot with a warm
//                      greeting from the business's own WhatsApp burns
//                      that number's quality rating on traffic that will
//                      never convert.
//   24h throttle     — the same person ringing four times in an afternoon
//                      is one conversation, not four. Four messages is
//                      how a number gets reported as spam.
//   SMS fallback     — roughly one caller in seven has no WhatsApp. Meta
//                      answers those with 131026 forever, so without a
//                      second channel that caller simply never hears back.
//
// Scheduling comes from the tick, not from timers: "which calls are due"
// is a query, so it survives a restart, cannot leak a pending timeout,
// and is testable by moving `now`. The tick runs every five minutes, so
// the real delay is 90 seconds to about six and a half minutes — which
// for a callback is the right side of the trade either way.
// =============================================================================

/** The pause before messaging a caller. See the header. */
export const CALLER_DELAY_SECONDS = 90;

/** One message per number per client per this window. */
export const CALLER_THROTTLE_HOURS = 24;

/** Give up after this many failed sends in one direction. The sweep runs
 *  every five minutes; without a bound, a permanently-failing row would
 *  be retried roughly three hundred times a day, forever. */
export const MAX_NOTIFY_ATTEMPTS = 3;

/** How long a `recorded` call waits for its transcript before the owner
 *  is told anyway. Whisper being down must delay the message, not cancel
 *  it: "alguien llamó y dejó un mensaje" is still worth knowing. */
export const TRANSCRIPT_GRACE_MINUTES = 10;

/**
 * The templates Meta has to approve for this product.
 *
 * Names and parameter counts are a CONTRACT with what was submitted:
 * sending a different number of parameters fails with 132000 every time,
 * which isRetryableWhatsAppError correctly refuses to retry. Changing a
 * placeholder here means resubmitting the template to Meta.
 */
export const RECALL_TEMPLATES = {
  /** {{1}} business name. Sent when the business is open. */
  callerOpen: { name: 'recall_caller_open', languageCode: 'es' },
  /** {{1}} business name, {{2}} when it opens next. */
  callerClosed: { name: 'recall_caller_closed', languageCode: 'es' },
  /** {{1}} caller number, {{2}} the message. */
  ownerMessage: { name: 'recall_owner_message', languageCode: 'es' },
  /**
   * Fase 3 — {{1}} business name, {{2}} the numbered slot list
   * ('1) hoy a las 17:30 · 2) mañana a las 9:00').
   *
   * BLOQUEO EXTERNO: como el resto de RECALL_TEMPLATES, necesita
   * aprobación de Meta. Mientras no la tenga, sendTemplate falla y
   * notifyCaller cae en el mensaje de siempre por la vía de error
   * normal — la oferta de huecos degrada al comportamiento anterior en
   * vez de dejar al que llamó sin mensaje.
   */
  callerSlots: { name: 'recall_caller_slots', languageCode: 'es' },
  /**
   * Fase 3 — el recordatorio al dueño antes de la devolución.
   * {{1}} a quién llamar, {{2}} a qué hora ('a las 9:00').
   *
   * Hace falta plantilla y no vale un mensaje libre: esto sale en frío,
   * horas después de que él nos escribiera, así que su ventana de 24 horas
   * está cerrada. Es la diferencia con el acuse a quien llamó, que sí
   * responde dentro de la ventana (ver recall-callbacks.ts).
   *
   * BLOQUEO EXTERNO: pendiente de aprobación de Meta, como las demás. Sin
   * ella el barrido registra el fallo y la devolución sigue estando en
   * /portal/llamadas — el dueño se entera igual, solo que no le llega el
   * aviso al bolsillo.
   */
  ownerCallback: { name: 'recall_owner_callback', languageCode: 'es' },

  /**
   * Las versiones de primer contacto que SÍ llevan el aviso de oposición.
   *
   * POR QUÉ HAY NOMBRES NUEVOS Y NO SE REEDITARON LOS DE ARRIBA: las
   * plantillas `recall_caller_*` se aprobaron en Meta el 2026-09-14,
   * ANTES de que el aviso "responde BAJA" entrara en el código (PR #182).
   * En WhatsApp solo viaja el cuerpo que Meta aprobó, así que esos nombres
   * siguen enviando el texto SIN aviso aunque el código diga otra cosa. Un
   * nombre nuevo deja la versión antigua usable como respaldo mientras la
   * nueva está en revisión, en vez de dejar al negocio sin mensaje.
   */
  callerOpenWithNotice: { name: 'recall_caller_open_v2', languageCode: 'es' },
  callerClosedWithNotice: { name: 'recall_caller_closed_v2', languageCode: 'es' },
  callerSlotsWithNotice: { name: 'recall_caller_slots_v2', languageCode: 'es' },
} as const;

export type CallerTemplateKind = 'open' | 'closed' | 'slots';

/** Para cada mensaje de primer contacto: la versión con aviso y la antigua. */
export const CALLER_TEMPLATE_VARIANTS: Record<
  CallerTemplateKind,
  { withNotice: { name: string; languageCode: string }; legacy: { name: string; languageCode: string } }
> = {
  open: { withNotice: RECALL_TEMPLATES.callerOpenWithNotice, legacy: RECALL_TEMPLATES.callerOpen },
  closed: { withNotice: RECALL_TEMPLATES.callerClosedWithNotice, legacy: RECALL_TEMPLATES.callerClosed },
  slots: { withNotice: RECALL_TEMPLATES.callerSlotsWithNotice, legacy: RECALL_TEMPLATES.callerSlots },
};

export interface CallerTemplateChoice {
  template: { name: string; languageCode: string };
  /** Si el cuerpo que Meta tiene APROBADO para este nombre lleva el aviso. */
  includesLegalNotice: boolean;
  /** El idioma de la plantilla elegida, que puede no ser el pedido: sin la
   *  traducción aprobada se manda la española. Los parámetros (la hora de
   *  apertura, la lista de huecos) se escriben en ESTE. */
  language: CallerLanguage;
}

/**
 * Qué plantilla usar para un mensaje de primer contacto, según lo que Meta
 * tiene APROBADO para este negocio.
 *
 * LA REGLA QUE SOSTIENE LA EVIDENCIA LEGAL: `includesLegalNotice` solo es
 * true cuando la plantilla elegida es la versión con aviso Y está aprobada.
 * Ni el texto del código ni la intención cuentan: cuenta lo que Meta va a
 * enviar. Marcar el aviso como dado sobre una plantilla que no lo lleva es
 * el fallo exacto que motivó esta función — contactos tratados como aptos
 * para campañas sin haber tenido nunca una salida.
 *
 * Devuelve null cuando no hay NINGUNA versión aprobada de ese tipo: quien
 * llama decide qué hacer (la oferta de horarios cae al mensaje de cerrado;
 * los otros intentan la versión con aviso sin reclamarla).
 *
 * Pura y exportada: lo que decide no depende de la red ni de la base.
 *
 * 15/11/2026 — `language`: el idioma que sugiere el número (ver
 * recall-caller-language.ts). Se usa su traducción de la versión con aviso
 * si está aprobada; si no, todo sigue como antes, en español. `approved`
 * guarda claves de templateKey: el nombre para el español,
 * `nombre@idioma` para las traducciones.
 */
export function chooseCallerTemplate(
  kind: CallerTemplateKind,
  approved: ReadonlySet<string>,
  language: CallerLanguage = 'es',
): CallerTemplateChoice | null {
  const variants = CALLER_TEMPLATE_VARIANTS[kind];
  // Las traducciones solo existen de la versión con aviso: la antigua sin
  // aviso es anterior a los idiomas y no se traduce.
  if (language !== 'es' && approved.has(templateKey(variants.withNotice.name, language))) {
    return {
      template: { name: variants.withNotice.name, languageCode: language },
      includesLegalNotice: true,
      language,
    };
  }
  if (approved.has(variants.withNotice.name)) {
    return { template: variants.withNotice, includesLegalNotice: true, language: 'es' };
  }
  if (approved.has(variants.legacy.name)) {
    return { template: variants.legacy, includesLegalNotice: false, language: 'es' };
  }
  return null;
}

/** Las plantillas de primer contacto que este negocio tiene APROBADAS, como
 *  claves de templateKey, según el espejo que mantiene syncTemplateStatuses
 *  cada ciclo. Una sola consulta por mensaje. */
async function approvedCallerTemplateNames(prisma: PrismaClient, connectionId: string): Promise<Set<string>> {
  const names = Object.values(CALLER_TEMPLATE_VARIANTS).flatMap((v) => [v.withNotice.name, v.legacy.name]);
  const rows = await prisma.whatsappTemplate.findMany({
    where: { connectionId, status: 'APPROVED', name: { in: names } },
    select: { name: true, languageCode: true },
  });
  return new Set(rows.map((r) => templateKey(r.name, r.languageCode)));
}

/** Used when a client has no open hours at all in the coming week, so
 *  describeNextOpening has nothing to offer. Promising no time beats
 *  printing an empty parameter, which Meta rejects outright.
 *
 *  Por idioma: va dentro de «abrimos {{2}}» / «we open {{2}}» / «wir öffnen
 *  {{2}}» y del SMS («te contestamos …»), así que tiene que leerse bien en
 *  las dos frases. */
const VAGUE_OPENING: Readonly<Record<CallerLanguage, string>> = {
  es: 'en cuanto abramos',
  en: 'soon',
  de: 'bald',
};

/** El SMS de respaldo, en el idioma pedido: no pasa por Meta, así que no
 *  depende de ninguna aprobación. Lleva siempre el aviso de su idioma. */
function smsBody(language: CallerLanguage, business: string, opening: string | null): string {
  const notice = LEGAL_NOTICES[language].text;
  switch (language) {
    case 'en':
      return opening === null
        ? `Hi, this is ${business}. We saw your call and will get back to you right away. ${notice}`
        : `Hi, this is ${business}. We saw your call and will get back to you ${opening}. ${notice}`;
    case 'de':
      return opening === null
        ? `Hallo, hier ist ${business}. Wir haben Ihren Anruf gesehen und melden uns gleich bei Ihnen. ${notice}`
        : `Hallo, hier ist ${business}. Wir haben Ihren Anruf gesehen und melden uns ${opening} bei Ihnen. ${notice}`;
    default:
      return opening === null
        ? `Hola, somos ${business}. Hemos visto tu llamada y te contestamos enseguida. ${notice}`
        : `Hola, somos ${business}. Hemos visto tu llamada y te contestamos ${opening}. ${notice}`;
  }
}

/**
 * Could this number plausibly receive WhatsApp?
 *
 * Spanish geographic numbers (9xx, 8xx) are landlines and essentially
 * never have WhatsApp, so trying Meta first would spend a send, a
 * round-trip and an error code to learn what the prefix already said.
 * Anything else — mobiles, and every non-Spanish number, where we cannot
 * tell — is attempted on WhatsApp first and falls back on 131026.
 */
export function looksLikeWhatsAppCapable(e164: string): boolean {
  const digits = e164.replace(/[^\d+]/g, '');
  if (!digits.startsWith('+34')) return true;
  const national = digits.slice(3);
  return /^[67]/.test(national);
}

/** Terminal values of CallEvent.callerNotifyChannel. */
export type CallerNotifyOutcome = 'whatsapp' | 'sms' | 'blocked' | 'throttled' | 'unreachable';

// ---------------------------------------------------------------------------
// 26/12/2026 — reclamar ANTES de enviar.
//
// Hasta hoy se enviaba y se apuntaba después. El scheduler se rinde a los
// 120 s pero el barrido sigue corriendo en el servidor: la vuelta siguiente
// leía las mismas filas, aún sin apuntar, y la persona recibía dos mensajes.
// Lo mismo entre el aviso al dueño en segundo plano y el del barrido.
//
// Ahora cada envío se reclama con un updateMany condicionado, y solo manda
// quien consigue la fila. Si el proveedor contesta que no, la reclamación se
// suelta y el reintento de siempre sigue ahí. Si el proceso muere a medias, o
// la respuesta no llega, no se puede saber si salió: se da por hecho y NO se
// repite. Entre perder un aviso y escribir dos veces a un desconocido desde el
// número del cliente, se pierde el aviso — la llamada sigue en su portal.
// ---------------------------------------------------------------------------

/** Valor de callerNotifyChannel (y de ownerNotifyError) mientras se envía. */
export const NOTIFY_SENDING = 'sending';

/** Lo que se deja escrito cuando un envío se quedó a medias. */
export const NOTIFY_INTERRUPTED = 'interrumpido: no se sabe si salió, no se repite';

/** Pasado esto, un 'sending' no es un envío en curso: es un proceso que murió. */
export const SENDING_STALE_MINUTES = 15;

export interface MessagingDeps {
  /** Injected so tests use the in-memory fake rather than module mocks. */
  telephony?: TelephonyProvider;
  now?: Date;
}

interface CallRow {
  id: string;
  clientId: string;
  tenantId: string | null;
  contactId: string | null;
  subscriptionId: string;
  fromNumber: string | null;
  withheld: boolean;
  outcome: string;
  transcript: string | null;
  startedAt: Date;
  callerNotifyAttempts: number;
  ownerNotifyAttempts: number;
  /** Opcional solo para los dobles de prueba: CALL_SELECT lo trae siempre. */
  callerNotifyChannel?: string | null;
  notifiedCallerAt: Date | null;
  notifiedOwnerAt: Date | null;
  callbackSlotAt: Date | null;
  virtualNumber: { e164: string } | null;
  subscription: {
    id: string;
    status: string;
    ownerWhatsapp: string | null;
    timezone: string;
    businessHours: unknown;
    /** 15/11/2026 — idiomas de primer contacto activos (ver
     *  recall-caller-language.ts). Opcional: sin él, solo español. */
    callerLanguages?: string[] | null;
    metaConnection: {
      id: string;
      externalId: string;
      status: string;
      accessTokenCiphertext: Buffer;
      accessTokenIv: Buffer;
      accessTokenTag: Buffer;
    } | null;
    client: { name: string; companyName: string | null };
    // Plan de precios del 01/10/2026 — Esencial no ofrece franjas.
    clientProduct: { product: { tier: string } };
  };
}

const CALL_SELECT = {
  id: true,
  clientId: true,
  // Fase 1 — a quién pertenece la llamada, para subirle la base legal.
  contactId: true,
  // Fase 0 — lo pide el libro mayor de mensajes, que se escribe con el
  // mismo aislamiento por tenant que el resto del esquema.
  tenantId: true,
  subscriptionId: true,
  fromNumber: true,
  withheld: true,
  outcome: true,
  transcript: true,
  startedAt: true,
  callerNotifyAttempts: true,
  ownerNotifyAttempts: true,
  callerNotifyChannel: true,
  notifiedCallerAt: true,
  notifiedOwnerAt: true,
  // Fase 3 — lo necesita el barrido de recordatorios, que reutiliza este
  // mismo select para no mantener dos formas de leer una llamada.
  callbackSlotAt: true,
  virtualNumber: { select: { e164: true } },
  subscription: {
    select: {
      id: true,
      status: true,
      ownerWhatsapp: true,
      timezone: true,
      businessHours: true,
      callerLanguages: true,
      metaConnection: {
        select: {
          id: true,
          externalId: true,
          status: true,
          accessTokenCiphertext: true,
          accessTokenIv: true,
          accessTokenTag: true,
        },
      },
      client: { select: { name: true, companyName: true } },
      clientProduct: { select: { product: { select: { tier: true } } } },
    },
  },
} as const;

function businessNameOf(call: CallRow): string {
  return call.subscription.client.companyName ?? call.subscription.client.name;
}

export interface MetaSender {
  token: string;
  phoneNumberId: string;
}

/** The credentials for a client's own WhatsApp number, or null when the
 *  connection is missing, inactive, or its ciphertext no longer decrypts.
 *  Exported because the digest (Fase 10) sends from the same number and
 *  must make the same three checks — duplicating them is how one of the
 *  two ends up sending on a revoked connection. */
export function metaSenderFor(
  connection: {
    id: string;
    externalId: string;
    status: string;
    accessTokenCiphertext: Buffer;
    accessTokenIv: Buffer;
    accessTokenTag: Buffer;
  } | null,
): MetaSender | null {
  if (!connection || connection.status !== 'active') return null;
  try {
    return {
      token: decryptMetaToken({
        ciphertext: connection.accessTokenCiphertext,
        iv: connection.accessTokenIv,
        tag: connection.accessTokenTag,
      }),
      phoneNumberId: connection.externalId,
    };
  } catch (err) {
    logError('recall_messaging.decrypt_failed', err, { connectionId: connection.id }, 'warn');
    return null;
  }
}

function metaCredentialsFor(call: CallRow): MetaSender | null {
  return metaSenderFor(call.subscription.metaConnection);
}

// ---------------------------------------------------------------------------
// Caller notification
// ---------------------------------------------------------------------------

export type CallerNotifyResult =
  | { status: 'sent'; channel: 'whatsapp' | 'sms' }
  | { status: 'skipped'; reason: CallerNotifyOutcome | 'not_found' | 'not_due' | 'already_resolved' }
  | { status: 'failed'; error: string; giveUp: boolean };

/**
 * Has this client already messaged this number recently?
 *
 * Scoped to (client, number) rather than to the call, because the point
 * is the person on the other end: three calls from the same number in one
 * afternoon are one conversation. Reads notifiedCallerAt, which is only
 * ever stamped when a message really went out — the skip outcomes live on
 * callerNotifyChannel precisely so they do not silence the next call too.
 */
async function isThrottled(
  prisma: PrismaClient,
  clientId: string,
  fromNumber: string,
  now: Date,
  excludeCallId: string,
): Promise<boolean> {
  const since = new Date(now.getTime() - CALLER_THROTTLE_HOURS * 60 * 60 * 1000);
  const recent = await prisma.callEvent.findFirst({
    where: {
      clientId,
      fromNumber,
      // Un envío en curso a este mismo número cuenta como enviado: dos
      // llamadas seguidas de la misma persona en dos barridos a la vez.
      OR: [
        { notifiedCallerAt: { gte: since } },
        { callerNotifyChannel: NOTIFY_SENDING, startedAt: { gte: since } },
      ],
      id: { not: excludeCallId },
    },
    select: { id: true },
  });
  return recent !== null;
}

async function resolveCaller(
  prisma: PrismaClient,
  callId: string,
  channel: CallerNotifyOutcome,
  extra: {
    sent?: Date;
    error?: string | null;
    contactId?: string | null;
    /**
     * Fase 0 bis — si el mensaje que SALIÓ llevaba el aviso de oposición.
     * Obligatorio de hecho para marcar la evidencia: sin `true` explícito
     * no se sella nada. Antes bastaba con que el mensaje saliera, y eso
     * sellaba el aviso sobre plantillas aprobadas SIN él.
     */
    legalNotice?: boolean;
    /** 15/11/2026 — el idioma del mensaje que salió. Decide qué versión del
     *  aviso se sella (cada idioma tiene la suya, ver LEGAL_NOTICES) y se
     *  guarda en la llamada para contestarle después en el mismo. */
    language?: CallerLanguage;
  } = {},
): Promise<void> {
  // La evidencia del aviso —en la llamada y en el contacto— exige las dos
  // cosas: que el mensaje saliera Y que llevara el aviso. Una sola variable
  // para las dos escrituras, para que no puedan volver a divergir.
  const noticeDelivered = Boolean(extra.sent && extra.legalNotice);

  // Fase 1 — la evidencia sube al contacto desde el mismo sitio que la
  // sella en la llamada, y bajo la misma condición. Es lo que convierte a
  // este contacto en utilizable para campañas; sin aviso entregado se queda
  // con base legal nula y solo sirve para devolverle la llamada. La primera
  // captura gana (ver recordLegalBasis), así que llamar de más es inofensivo.
  if (noticeDelivered && extra.sent && extra.contactId) {
    await recordLegalBasis(prisma, {
      contactId: extra.contactId,
      evidenceCallEventId: callId,
      capturedAt: extra.sent,
    });
  }

  await prisma.callEvent.update({
    where: { id: callId },
    data: {
      callerNotifyChannel: channel,
      ...(extra.sent ? { notifiedCallerAt: extra.sent } : {}),
      callerNotifyError: extra.error ?? null,
      // Fase 0 — la evidencia de la base legal se sella AQUÍ y solo
      // cuando `extra.sent` viene puesto, que es exactamente "el mensaje
      // salió". Los desenlaces 'blocked', 'throttled' y 'unreachable'
      // pasan por esta misma función sin fecha de envío: a esa persona no
      // se le dio ninguna opción de oponerse porque no se le escribió, y
      // marcarla como avisada sería falsificar el único registro que
      // defiende al cliente en una reclamación.
      ...(noticeDelivered
        ? { legalNoticeVersion: LEGAL_NOTICES[extra.language ?? 'es'].version, legalNoticeSentAt: extra.sent }
        : {}),
      ...(extra.sent && extra.language ? { callerLanguage: extra.language } : {}),
    },
  });
}

/**
 * Fase 3 — los huecos que se le pueden ofrecer a esta persona, ya
 * descontados los que otra ya se ha llevado.
 *
 * Solo se consultan los huecos comprometidos DESDE AHORA hacia delante y
 * dentro del horizonte: los de ayer no chocan con nada, y traerlos todos
 * haría que la consulta creciera con el histórico del cliente.
 */
async function offerableSlots(
  prisma: PrismaClient,
  call: CallRow,
  hours: BusinessHours,
  now: Date,
  language: CallerLanguage,
): Promise<CallbackSlot[]> {
  const horizon = new Date(now.getTime() + SLOT_HORIZON_DAYS * 24 * 60 * 60_000);
  const booked = await prisma.callEvent.findMany({
    where: {
      subscriptionId: call.subscriptionId,
      callbackSlotAt: { gte: now, lte: horizon },
    },
    select: { callbackSlotAt: true },
  });

  return buildCallbackSlots(hours, now, call.subscription.timezone, {
    taken: booked.map((row) => row.callbackSlotAt!).filter(Boolean),
    language,
  });
}

/**
 * Message the person who rang.
 *
 * Order matters: the cheap local refusals (blocked, throttled) come
 * before anything that costs a provider call, so a blocklisted robot
 * never reaches Meta at all.
 */
export async function notifyCaller(
  prisma: PrismaClient,
  callId: string,
  deps: MessagingDeps = {},
): Promise<CallerNotifyResult> {
  const now = deps.now ?? new Date();
  const call = (await prisma.callEvent.findUnique({
    where: { id: callId },
    select: CALL_SELECT,
  })) as CallRow | null;

  if (!call) return { status: 'skipped', reason: 'not_found' };
  if (call.notifiedCallerAt || call.callerNotifyChannel === NOTIFY_SENDING) {
    return { status: 'skipped', reason: 'already_resolved' };
  }
  if (call.withheld || !call.fromNumber) return { status: 'skipped', reason: 'unreachable' };
  if (call.startedAt.getTime() + CALLER_DELAY_SECONDS * 1000 > now.getTime()) {
    return { status: 'skipped', reason: 'not_due' };
  }

  // A subscription paused between the call and the message is a client who
  // asked us to stop. Stopping means stopping, including for calls already
  // in flight.
  if (call.subscription.status !== 'active') {
    await resolveCaller(prisma, call.id, 'unreachable', { error: 'subscription_not_active' });
    return { status: 'skipped', reason: 'unreachable' };
  }

  if (await isNumberBlocked(prisma, call.subscriptionId, call.fromNumber)) {
    await resolveCaller(prisma, call.id, 'blocked');
    return { status: 'skipped', reason: 'blocked' };
  }

  if (await isThrottled(prisma, call.clientId, call.fromNumber, now, call.id)) {
    await resolveCaller(prisma, call.id, 'throttled');
    return { status: 'skipped', reason: 'throttled' };
  }

  // A partir de aquí se envía. La fila se reclama antes de preparar nada: ver
  // «reclamar ANTES de enviar» en la cabecera de NOTIFY_SENDING.
  const claimed = await prisma.callEvent.updateMany({
    where: { id: call.id, notifiedCallerAt: null, callerNotifyChannel: null },
    data: { callerNotifyChannel: NOTIFY_SENDING },
  });
  if (claimed.count === 0) return { status: 'skipped', reason: 'already_resolved' };

  // Mientras no haya salido nada, un fallo nuestro (la base, un horario
  // ilegible) devuelve la fila a la cola. Después ya no.
  const progress = { dispatched: false };
  try {
    return await deliverToCaller(prisma, call, call.fromNumber, deps, now, progress);
  } catch (err) {
    if (!progress.dispatched) {
      const released = await finishCallerFailure(prisma, call, err instanceof Error ? err.message : 'unknown error', false);
      logError('recall_messaging.caller_prepare_failed', err, { callEventId: call.id }, 'warn');
      return released;
    }
    throw err;
  }
}

/** La mitad que envía, con la fila ya reclamada por notifyCaller. */
async function deliverToCaller(
  prisma: PrismaClient,
  call: CallRow,
  fromNumber: string,
  deps: MessagingDeps,
  now: Date,
  progress: { dispatched: boolean },
): Promise<CallerNotifyResult> {
  const hours = parseBusinessHours(call.subscription.businessHours);
  const open = isWithinBusinessHours(hours, now, call.subscription.timezone);
  const business = businessNameOf(call);
  // 15/11/2026 — el idioma que sugiere el prefijo, si el negocio lo tiene
  // activo; si no, español. Ver recall-caller-language.ts.
  const wanted = callerLanguageFor(fromNumber, parseCallerLanguages(call.subscription.callerLanguages));

  // --- WhatsApp first, when the number could plausibly have it ----------
  let lastError = 'no_channel_available';
  let permanent = false;

  if (looksLikeWhatsAppCapable(fromNumber)) {
    const credentials = metaCredentialsFor(call);
    if (!credentials) {
      lastError = 'meta_connection_unavailable';
    } else {
      // Fase 3 — los huecos se ofrecen SOLO con el negocio cerrado, y esa
      // restricción es la decisión de producto, no una simplificación.
      //
      // Con el negocio abierto el dueño suele devolver la llamada él mismo
      // en minutos — es la misma observación que justifica los 90 segundos
      // de espera de este módulo—, así que cambiar «te contestamos
      // enseguida» por «elige un hueco dentro de 45 minutos» convertiría
      // una llamada inmediata en una cita más tarde: peor servicio con más
      // pasos. Cerrado es justo donde el mensaje de antes era flojo: «el
      // lunes a las 8:00» no es una hora que nadie se haya comprometido a
      // cumplir, y elegir una sí.
      //
      // Con menos de MIN_OFFERED_SLOTS opciones se manda el mensaje de
      // siempre: una sola «opción» no es elegir.
      // Fase 0 bis — qué plantillas tiene APROBADAS este negocio. De eso
      // depende tanto qué se manda como si se puede dar el aviso por dado.
      const approved = call.subscription.metaConnection
        ? await approvedCallerTemplateNames(prisma, call.subscription.metaConnection.id)
        : new Set<string>();

      // La oferta de horarios SOLO si su plantilla está aprobada. Antes se
      // intentaba igual: con la plantilla aún pendiente, Meta responde 404
      // (132001), isRetryableWhatsAppError lo trata como definitivo y quien
      // llamó se quedaba SIN NINGÚN mensaje — lo contrario de lo que decía
      // el comentario de RECALL_TEMPLATES.callerSlots.
      //
      // Esencial (plan de precios del 01/10/2026) no lleva franjas: recibe
      // el mensaje de siempre, abierto o cerrado, como si no las hubiera.
      const offersSlots = recallTierIncludesExtras(call.subscription.clientProduct?.product?.tier);
      const slotsChoice = open || !offersSlots ? null : chooseCallerTemplate('slots', approved, wanted);
      // Las horas, en el idioma de la plantilla que de verdad va a salir.
      const slots = slotsChoice ? await offerableSlots(prisma, call, hours, now, slotsChoice.language) : [];
      const useSlots = slotsChoice !== null && slots.length >= MIN_OFFERED_SLOTS;

      // Sin ninguna versión aprobada en el espejo (sincronización caída, o
      // un alta muy reciente) se intenta la versión con aviso —la única que
      // existe en las altas nuevas— pero SIN reclamar el aviso. Equivocarse
      // aquí debe ser hacia no reclamarlo, nunca hacia reclamarlo. Y en
      // español: una traducción sin aprobación conocida no se arriesga.
      const baseKind: CallerTemplateKind = open ? 'open' : 'closed';
      const choice: CallerTemplateChoice = useSlots
        ? slotsChoice!
        : (chooseCallerTemplate(baseKind, approved, wanted) ?? {
            template: CALLER_TEMPLATE_VARIANTS[baseKind].withNotice,
            includesLegalNotice: false,
            language: 'es',
          });

      const template = useSlots
        ? { ...choice.template, bodyParams: [business, buildSlotList(slots)] }
        : open
          ? { ...choice.template, bodyParams: [business] }
          : {
              ...choice.template,
              bodyParams: [
                business,
                describeNextOpening(hours, now, call.subscription.timezone, choice.language) ??
                  VAGUE_OPENING[choice.language],
              ],
            };

      progress.dispatched = true;
      const sent = await sendTemplate(credentials.token, credentials.phoneNumberId, fromNumber, template);

      // Fase 0 — al libro mayor, salga bien o mal. Ver message-ledger.ts:
      // un envío rechazado no cuesta dinero pero explica un hueco en el
      // histórico, y sin su fila ese hueco no tiene respuesta.
      await recordSend(prisma, {
        clientId: call.clientId,
        subscriptionId: call.subscriptionId,
        tenantId: call.tenantId,
        productCode: 'recall',
        channel: 'whatsapp',
        kind: 'template',
        category: 'UTILITY',
        templateName: template.name,
        toE164: fromNumber,
        providerMessageId: sent.ok ? metaMessageId(sent.data) : null,
        ok: sent.ok,
        error: sent.ok ? null : sent.error,
        callEventId: call.id,
        sentAt: now,
      });

      if (sent.ok) {
        // Los huecos se guardan DESPUÉS de que el envío haya salido, y solo
        // los que de verdad viajaron en el mensaje: guardarlos antes
        // dejaría a alguien con una oferta abierta que nunca recibió, y su
        // «2» se resolvería contra una lista que no ha visto.
        if (useSlots) {
          await prisma.callEvent.update({
            where: { id: call.id },
            data: {
              callbackOfferedSlots: slotsToJson(slots) as unknown as Prisma.InputJsonValue,
              callbackOfferedAt: now,
            },
          });
        }
        await resolveCaller(prisma, call.id, 'whatsapp', {
          sent: now,
          contactId: call.contactId,
          // Solo si la plantilla que Meta ha enviado lleva el aviso de verdad.
          legalNotice: choice.includesLegalNotice,
          language: choice.language,
        });
        return { status: 'sent', channel: 'whatsapp' };
      }

      lastError = sent.error;
      // 131026 is the one error that means "try the other channel"
      // rather than "try again later": this number has no WhatsApp, and
      // it never will between now and the next tick.
      if (sent.code !== WHATSAPP_ERROR.UNDELIVERABLE) {
        permanent = !isRetryableWhatsAppError(sent);
        return finishCallerFailure(prisma, call, lastError, permanent);
      }
    }
  }

  // --- SMS fallback -----------------------------------------------------
  const provider = deps.telephony ?? ((await isTelephonyConfigured()) ? getTelephonyProvider() : null);
  const from = call.virtualNumber?.e164;
  if (!provider || !from) {
    return finishCallerFailure(prisma, call, `${lastError}; sms_unavailable`, false);
  }

  // Fase 0 — el aviso va también en el SMS. Para quien no tiene WhatsApp
  // este ES el primer contacto, y la obligación no depende del transporte.
  //
  // Limitación conocida y escrita donde se nota: no hay ruta de SMS
  // entrante en el repo, así que un "BAJA" contestado por SMS no se
  // procesa solo — ver la cabecera de recall-optout.ts.
  //
  // 15/11/2026 — en el idioma que sugiere el número (`wanted`): el SMS no
  // pasa por Meta, así que no espera a ninguna aprobación.
  const body = smsBody(
    wanted,
    business,
    open ? null : (describeNextOpening(hours, now, call.subscription.timezone, wanted) ?? VAGUE_OPENING[wanted]),
  );

  progress.dispatched = true;
  const sms = await provider.sendSms({ to: fromNumber, from, body });

  // `category` va nula: es de Meta, y en SMS el concepto no existe. El
  // coste de un SMS depende del destino, no de una categoría, y lo
  // rellenará igualmente la conciliación contra el proveedor.
  await recordSend(prisma, {
    clientId: call.clientId,
    subscriptionId: call.subscriptionId,
    tenantId: call.tenantId,
    productCode: 'recall',
    channel: 'sms',
    kind: 'free_form',
    toE164: fromNumber,
    providerMessageId: sms.ok ? sms.data.providerSid : null,
    ok: sms.ok,
    error: sms.ok ? null : sms.error,
    callEventId: call.id,
    sentAt: now,
  });

  if (sms.ok) {
    // El SMS lleva el aviso siempre: su texto se construye aquí mismo y no
    // depende de ninguna aprobación de Meta.
    await resolveCaller(prisma, call.id, 'sms', {
      sent: now,
      contactId: call.contactId,
      legalNotice: true,
      language: wanted,
    });
    return { status: 'sent', channel: 'sms' };
  }
  return finishCallerFailure(prisma, call, sms.error, sms.maybeSent === true);
}

/** Record a failed attempt, and stop trying once the budget is spent or
 *  the error is one that repetition cannot fix. */
async function finishCallerFailure(
  prisma: PrismaClient,
  call: CallRow,
  error: string,
  permanent: boolean,
): Promise<CallerNotifyResult> {
  const attempts = call.callerNotifyAttempts + 1;
  const giveUp = permanent || attempts >= MAX_NOTIFY_ATTEMPTS;
  await prisma.callEvent.update({
    where: { id: call.id },
    data: {
      callerNotifyAttempts: attempts,
      callerNotifyError: error.slice(0, 500),
      // null suelta la reclamación: el barrido siguiente lo reintenta.
      callerNotifyChannel: giveUp ? 'unreachable' : null,
    },
  });
  return { status: 'failed', error, giveUp };
}

// ---------------------------------------------------------------------------
// Owner notification
// ---------------------------------------------------------------------------

export type OwnerNotifyResult =
  | { status: 'sent' }
  | { status: 'skipped'; reason: 'not_found' | 'already_sent' | 'no_owner_number' | 'awaiting_transcript' | 'no_connection' }
  | { status: 'failed'; error: string; giveUp: boolean };

/**
 * Send the owner his message.
 *
 * No delay and no business hours: this is his own phone and his own
 * business, and the whole product promise is that he hears about the lost
 * call in minutes rather than at the end of the day. The 19:00 digest
 * (Fase 10) is a summary, not the notification.
 *
 * A withheld caller still produces one — "alguien llamó y no dejó número"
 * is exactly the kind of thing an owner wants to know, even though there
 * is nobody to ring back.
 */
export async function notifyOwner(
  prisma: PrismaClient,
  callId: string,
  deps: MessagingDeps = {},
): Promise<OwnerNotifyResult> {
  const now = deps.now ?? new Date();
  const call = (await prisma.callEvent.findUnique({
    where: { id: callId },
    select: CALL_SELECT,
  })) as CallRow | null;

  if (!call) return { status: 'skipped', reason: 'not_found' };
  if (call.notifiedOwnerAt) return { status: 'skipped', reason: 'already_sent' };

  const owner = call.subscription.ownerWhatsapp;
  if (!owner) return { status: 'skipped', reason: 'no_owner_number' };

  // Wait for the transcript, but not forever: Whisper being down should
  // delay this message, never cancel it.
  const graceExpired = call.startedAt.getTime() + TRANSCRIPT_GRACE_MINUTES * 60 * 1000 <= now.getTime();
  if (call.outcome === 'recorded' && !call.transcript && !graceExpired) {
    return { status: 'skipped', reason: 'awaiting_transcript' };
  }

  const credentials = metaCredentialsFor(call);
  if (!credentials) return { status: 'skipped', reason: 'no_connection' };

  // Antes de reclamar: si el recado no se puede leer, esto lanza, y con la
  // fila aún libre el barrido siguiente lo vuelve a intentar.
  const bodyParams = [describeCaller(call), describeMessage(call)];

  // Se reclama con la fecha de envío, que es lo que ya miran el barrido y
  // esta misma función; ownerNotifyError dice que aún está en curso. Si Meta
  // contesta que no, abajo se devuelve a null y se reintenta como siempre.
  const claimed = await prisma.callEvent.updateMany({
    where: { id: call.id, notifiedOwnerAt: null },
    data: { notifiedOwnerAt: now, ownerNotifyError: NOTIFY_SENDING },
  });
  if (claimed.count === 0) return { status: 'skipped', reason: 'already_sent' };

  // Fase 5d — el mismo aviso, también como notificación push en los
  // dispositivos donde el dueño instaló el portal.
  //
  // SOLO EN EL PRIMER INTENTO. Si WhatsApp falla, el barrido reintenta
  // notifyOwner hasta tres veces, y sin esta condición el móvil sonaría en
  // cada reintento. Con ella, el push sale exactamente una vez por llamada
  // —y sale aunque WhatsApp falle, que es justo cuando más sirve— sin
  // necesitar otra columna para recordarlo.
  //
  // SIN DATOS DEL LLAMANTE. Una notificación se ve en la pantalla de
  // bloqueo delante de quien esté mirando: ni el número ni el recado van
  // aquí. Eso se lee dentro, con la sesión abierta.
  //
  // Sin await de su resultado para decidir nada: sendPushToClient nunca
  // lanza, y un push fallido no puede afectar al WhatsApp que viene detrás.
  if (call.ownerNotifyAttempts === 0) {
    await sendPushToClient(prisma, call.clientId, {
      title: 'Nueva llamada perdida',
      body: call.outcome === 'recorded' ? 'Te han dejado un recado. Tócalo para verlo.' : 'Alguien te ha llamado.',
      url: '/portal/llamadas',
      // Mismo tag para todas: cinco llamadas seguidas son un aviso
      // actualizado, no cinco notificaciones apiladas.
      tag: 'missed-calls',
    });
  }

  const sent = await sendTemplate(credentials.token, credentials.phoneNumberId, owner, {
    ...RECALL_TEMPLATES.ownerMessage,
    bodyParams,
  });

  // Los mensajes al dueño cuestan lo mismo que los de fuera y entran en
  // el mismo margen: si solo se apuntaran los que salen al llamante, el
  // informe diría que este producto cuesta la mitad de lo que cuesta.
  await recordSend(prisma, {
    clientId: call.clientId,
    subscriptionId: call.subscriptionId,
    tenantId: call.tenantId,
    productCode: 'recall',
    channel: 'whatsapp',
    kind: 'template',
    category: 'UTILITY',
    templateName: RECALL_TEMPLATES.ownerMessage.name,
    toE164: owner,
    providerMessageId: sent.ok ? metaMessageId(sent.data) : null,
    ok: sent.ok,
    error: sent.ok ? null : sent.error,
    callEventId: call.id,
    sentAt: now,
  });

  if (sent.ok) {
    await prisma.callEvent.update({
      where: { id: call.id },
      data: { notifiedOwnerAt: now, ownerNotifyError: null },
    });
    return { status: 'sent' };
  }

  const attempts = call.ownerNotifyAttempts + 1;
  const giveUp = !isRetryableWhatsAppError(sent) || attempts >= MAX_NOTIFY_ATTEMPTS;
  await prisma.callEvent.update({
    where: { id: call.id },
    data: {
      ownerNotifyAttempts: attempts,
      ownerNotifyError: sent.error.slice(0, 500),
      // Con maybeSent se queda como avisado: puede que lo esté, y este es el
      // único campo que impide el segundo mensaje.
      ...(sent.maybeSent ? {} : { notifiedOwnerAt: null }),
    },
  });
  return { status: 'failed', error: sent.error, giveUp };
}

/** Template parameters cannot be empty, so every branch yields words. */
function describeCaller(call: CallRow): string {
  if (call.withheld || !call.fromNumber) return 'número oculto';
  return call.fromNumber;
}

function describeMessage(call: CallRow): string {
  const transcript = readText(call.transcript, 'CallEvent.transcript');
  if (transcript) return summarise(transcript, 700);
  if (call.outcome === 'no_message') return 'Colgó sin dejar mensaje.';
  return 'Dejó un mensaje que aún no hemos podido transcribir.';
}

// ---------------------------------------------------------------------------
// The sweep
// ---------------------------------------------------------------------------

export interface NotificationSweepResult {
  callersScanned: number;
  callersSent: number;
  callersSkipped: number;
  callersFailed: number;
  ownersScanned: number;
  ownersSent: number;
  ownersFailed: number;
}

/**
 * One tick's worth of outbound messaging.
 *
 * Callers first: theirs is the message with a deadline attached — a
 * "we saw your call" that arrives an hour late is worse than useless,
 * while the owner's message is still worth reading whenever it lands.
 *
 * Per-call try/catch, same discipline as conversation-digest.ts and the
 * transcription sweep: one bad row must never cost everyone else their
 * turn.
 */
export async function sweepPendingNotifications(
  prisma: PrismaClient,
  deps: MessagingDeps & { limit?: number } = {},
): Promise<NotificationSweepResult> {
  const now = deps.now ?? new Date();
  const limit = deps.limit ?? 25;
  const due = new Date(now.getTime() - CALLER_DELAY_SECONDS * 1000);

  const result: NotificationSweepResult = {
    callersScanned: 0,
    callersSent: 0,
    callersSkipped: 0,
    callersFailed: 0,
    ownersScanned: 0,
    ownersSent: 0,
    ownersFailed: 0,
  };

  await closeInterruptedSends(prisma, now);

  const callers = await prisma.callEvent.findMany({
    where: {
      // NULL is the only "undecided" value; every terminal outcome, sent
      // or skipped, writes this column.
      callerNotifyChannel: null,
      notifiedCallerAt: null,
      withheld: false,
      fromNumber: { not: null },
      // 'pending' calls are still ringing and 'blocked' ones were refused
      // at the door.
      outcome: { in: ['recorded', 'no_message'] },
      startedAt: { lte: due },
      callerNotifyAttempts: { lt: MAX_NOTIFY_ATTEMPTS },
    },
    orderBy: { startedAt: 'asc' },
    take: limit,
    select: { id: true },
  });

  result.callersScanned = callers.length;
  for (const row of callers) {
    try {
      const outcome = await notifyCaller(prisma, row.id, { ...deps, now });
      if (outcome.status === 'sent') result.callersSent += 1;
      else if (outcome.status === 'failed') result.callersFailed += 1;
      else result.callersSkipped += 1;
    } catch (err) {
      result.callersFailed += 1;
      logError('recall_messaging.caller_sweep_item_failed', err, { callEventId: row.id }, 'warn');
    }
  }

  const owners = await prisma.callEvent.findMany({
    where: {
      notifiedOwnerAt: null,
      outcome: { in: ['recorded', 'no_message', 'withheld'] },
      ownerNotifyAttempts: { lt: MAX_NOTIFY_ATTEMPTS },
      subscription: { status: 'active', ownerWhatsapp: { not: null } },
    },
    orderBy: { startedAt: 'asc' },
    take: limit,
    select: { id: true },
  });

  result.ownersScanned = owners.length;
  for (const row of owners) {
    try {
      const outcome = await notifyOwner(prisma, row.id, { ...deps, now });
      if (outcome.status === 'sent') result.ownersSent += 1;
      else if (outcome.status === 'failed') result.ownersFailed += 1;
    } catch (err) {
      result.ownersFailed += 1;
      logError('recall_messaging.owner_sweep_item_failed', err, { callEventId: row.id }, 'warn');
    }
  }

  return result;
}

/**
 * Los envíos que se quedaron a medias porque el proceso murió (un despliegue
 * en mitad del barrido). No se repiten —no hay forma de saber si salieron—,
 * pero tampoco se callan: se dejan con su motivo y en el log.
 */
async function closeInterruptedSends(prisma: PrismaClient, now: Date): Promise<void> {
  const stale = new Date(now.getTime() - SENDING_STALE_MINUTES * 60_000);
  try {
    const [callers, owners] = [
      await prisma.callEvent.updateMany({
        where: { callerNotifyChannel: NOTIFY_SENDING, updatedAt: { lt: stale } },
        data: { callerNotifyChannel: 'unreachable', callerNotifyError: NOTIFY_INTERRUPTED },
      }),
      await prisma.callEvent.updateMany({
        where: { ownerNotifyError: NOTIFY_SENDING, updatedAt: { lt: stale } },
        data: { ownerNotifyError: NOTIFY_INTERRUPTED },
      }),
    ];
    if (callers.count + owners.count > 0) {
      logError(
        'recall_messaging.sends_interrupted',
        new Error(`${callers.count} aviso(s) a quien llamó y ${owners.count} al dueño quedaron a medias`),
        {},
        'error',
      );
    }
  } catch (err) {
    logError('recall_messaging.close_interrupted_failed', err, {}, 'warn');
  }
}

/** Fire-and-forget owner notification for the recording/transcription
 *  path, so the owner hears in seconds rather than waiting for the next
 *  tick. The sweep still guarantees eventual delivery, which is why any
 *  error here can be swallowed. */
export function notifyOwnerInBackground(prisma: PrismaClient, callId: string): void {
  void notifyOwner(prisma, callId).catch((err) => {
    logError('recall_messaging.background_owner_failed', err, { callEventId: callId }, 'warn');
  });
}

// ---------------------------------------------------------------------------
// Fase 3 — el recordatorio de la devolución de llamada
// ---------------------------------------------------------------------------

/** Cuánto antes del hueco se avisa. El tick corre cada cinco minutos, así
 *  que el aviso real cae entre diez y quince minutos antes: tiempo para
 *  coger el teléfono, no tanto como para olvidarlo otra vez. */
export const CALLBACK_REMINDER_LEAD_MINUTES = 15;

/** Cuánto se sigue avisando después de la hora. Un recordatorio con diez
 *  minutos de retraso todavía sirve; con dos horas ya no es un aviso, es
 *  un reproche. Pasado esto se estampa sin enviar, para que la fila deje
 *  de aparecer en cada tick. */
export const CALLBACK_REMINDER_GRACE_MINUTES = 20;

export interface CallbackReminderSweepResult {
  scanned: number;
  sent: number;
  expired: number;
  failed: number;
}

/**
 * Avisa al dueño de las devoluciones que le tocan ahora.
 *
 * No lleva contador de intentos, a diferencia del resto de este módulo, y
 * es deliberado: esto es un aviso con fecha de caducidad, así que lo que
 * acota los reintentos es la propia ventana
 * (`CALLBACK_REMINDER_GRACE_MINUTES`), no un presupuesto. Un fallo
 * pasajero se reintenta en el tick siguiente mientras la hora siga siendo
 * relevante, y deja de intentarse solo cuando ya no lo es — que es
 * exactamente el comportamiento que se quiere, y sin una columna más.
 */
export async function sweepDueCallbackReminders(
  prisma: PrismaClient,
  deps: MessagingDeps & { limit?: number } = {},
): Promise<CallbackReminderSweepResult> {
  const now = deps.now ?? new Date();
  const limit = deps.limit ?? 25;

  const result: CallbackReminderSweepResult = { scanned: 0, sent: 0, expired: 0, failed: 0 };

  const rows = await prisma.callEvent.findMany({
    where: {
      callbackRemindedAt: null,
      callbackSlotAt: {
        not: null,
        // Desde el margen de aviso hacia delante, y hacia atrás solo lo
        // que dure la gracia: una devolución de la semana pasada que
        // nunca se avisó no puede resucitar aquí.
        lte: new Date(now.getTime() + CALLBACK_REMINDER_LEAD_MINUTES * 60_000),
        gte: new Date(now.getTime() - CALLBACK_REMINDER_GRACE_MINUTES * 60_000 - 7 * 24 * 60 * 60_000),
      },
    },
    orderBy: { callbackSlotAt: 'asc' },
    take: limit,
    select: CALL_SELECT,
  });

  result.scanned = rows.length;

  for (const row of rows as unknown as Array<CallRow & { callbackSlotAt: Date }>) {
    try {
      const outcome = await sendCallbackReminder(prisma, row, now);
      if (outcome === 'sent') result.sent += 1;
      else if (outcome === 'expired') result.expired += 1;
      else if (outcome === 'failed') result.failed += 1;
    } catch (err) {
      result.failed += 1;
      logError('recall_messaging.callback_reminder_failed', err, { callEventId: row.id }, 'warn');
    }
  }

  return result;
}

async function sendCallbackReminder(
  prisma: PrismaClient,
  call: CallRow & { callbackSlotAt: Date },
  now: Date,
): Promise<'sent' | 'expired' | 'failed' | 'taken'> {
  const expired = call.callbackSlotAt.getTime() + CALLBACK_REMINDER_GRACE_MINUTES * 60_000 < now.getTime();

  // Se estampa sin enviar cuando ya no toca. Una suscripción pausada es un
  // cliente que pidió que paremos, y parar significa parar también con los
  // avisos que quedaban en cola.
  if (expired || call.subscription.status !== 'active') {
    await prisma.callEvent.update({ where: { id: call.id }, data: { callbackRemindedAt: now } });
    return 'expired';
  }

  const owner = call.subscription.ownerWhatsapp;
  const credentials = metaCredentialsFor(call);
  if (!owner || !credentials) {
    // Sin a quién avisar o sin por dónde: no hay nada que reintentar en el
    // tick siguiente, así que se cierra en vez de mirarlo cada cinco
    // minutos hasta que caduque.
    await prisma.callEvent.update({ where: { id: call.id }, data: { callbackRemindedAt: now } });
    return 'expired';
  }

  // Reclamado antes de enviar; si Meta contesta que no, se suelta abajo.
  const claimed = await prisma.callEvent.updateMany({
    where: { id: call.id, callbackRemindedAt: null },
    data: { callbackRemindedAt: now },
  });
  if (claimed.count === 0) return 'taken';

  const at = new Intl.DateTimeFormat('es-ES', {
    timeZone: call.subscription.timezone,
    hour: '2-digit',
    minute: '2-digit',
  }).format(call.callbackSlotAt);

  const sent = await sendTemplate(credentials.token, credentials.phoneNumberId, owner, {
    ...RECALL_TEMPLATES.ownerCallback,
    bodyParams: [describeCaller(call), `a las ${at}`],
  });

  await recordSend(prisma, {
    clientId: call.clientId,
    subscriptionId: call.subscriptionId,
    tenantId: call.tenantId,
    productCode: 'recall',
    channel: 'whatsapp',
    kind: 'template',
    category: 'UTILITY',
    templateName: RECALL_TEMPLATES.ownerCallback.name,
    toE164: owner,
    providerMessageId: sent.ok ? metaMessageId(sent.data) : null,
    ok: sent.ok,
    error: sent.ok ? null : sent.error,
    callEventId: call.id,
    sentAt: now,
  });

  if (!sent.ok) {
    logError('recall_messaging.callback_reminder_send_failed', new Error(sent.error), { callEventId: call.id }, 'warn');
    if (!sent.maybeSent) {
      await prisma.callEvent.update({ where: { id: call.id }, data: { callbackRemindedAt: null } });
    }
    return 'failed';
  }

  return 'sent';
}
