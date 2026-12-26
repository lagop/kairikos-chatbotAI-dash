import 'server-only';
import type { PrismaClient, Prisma } from '@prisma/client';
import { buildChatbotContext, type BotInstanceRef } from './chatbot-config';
import { generateBotReply, toBusinessHours, type ContactCapture, type ConversationTurn } from './chatbot-reply-ai';
import { containsContactData, contactNoticeText, withContactNotice } from './contact-notice';
import { retrieveKnowledge } from './chatbot-knowledge';
import { botShouldReply } from './chatbot-handoff';
import { sendHandoffAlertEmail } from './handoff-alert-email';
import { omitPersonalDataInEmails } from './health-privacy';
import { logError } from './observability';
import { consumeMessageAllowance } from './chatbot-usage';
import { notifyChatbotCapReached } from './chatbot-cap-email';
import { isReservedSessionId } from './conversation-session-id';
import { loadBookingLinkForBot, withBookingLink } from './chatbot-booking-link';
import { loadCalendarForBot, type CalendarForBot } from './chatbot-calendar';
import {
  appendPortalText,
  bookableServices,
  bookingTodayLine,
  findLatestBookingOffer,
  offerCalendarSlots,
  requestCalendarBooking,
  resolveBookingService,
  type BookingOffer,
  type CalendarTurnContext,
} from './chatbot-bookings';
import {
  cancelBookingFromChat,
  cancelScopeFor,
  findLatestCancelOffer,
  offerCancellation,
  type CancelOffer,
} from './chatbot-booking-cancel';
import { offerReschedule, offerSlotsToReplace, resolveReplacement } from './chatbot-booking-reschedule';
import type { BotConfig } from './chatbot-config';
import { assertCanSealPersonalText, openJson, sealJson } from './personal-text-crypto';

// =============================================================================
// Fase 1.2 — orquestación de un turno de conversación.
//
// Junta las tres piezas: la configuración aprobada del wizard
// (chatbot-config.ts), el motor (chatbot-reply-ai.ts) y el transcript. Las
// cinco rutas /api/internal/channels/*\/reply son envoltorios finos sobre
// esto: cada una resuelve su cliente desde el identificador de su
// plataforma y delega aquí, para que no vuelva a haber cinco copias de la
// misma lógica como pasaba con /context antes de la Fase 1.1.
//
// Los dos turnos (el del cliente y el del bot) se escriben en UNA sola
// operación, al final. Así no puede quedar a medias si el modelo falla, y
// no hay dos escrituras compitiendo por la misma fila.
//
// Si el modelo falla o no hay clave, el turno del CLIENTE se guarda igual:
// el portal es el sistema de registro, y perder lo que dijo una persona
// porque nuestra IA estaba caída sería el peor de los fallos posibles.
// =============================================================================

/** Cómo se identifica la conversación en curso. Dos estrategias, porque
 *  los canales son distintos de verdad:
 *
 *   • 'exact' — el widget web genera su propio id de sesión por pageview y
 *     lo manda en cada mensaje; la fila se identifica por él.
 *   • 'inactivity' — en WhatsApp/Telegram/Messenger/Instagram el
 *     identificador (el número o el chat) es estable para siempre, así que
 *     la conversación se corta por inactividad: pasadas 6 horas sin
 *     actividad, el siguiente mensaje abre una conversación nueva.
 *
 *  Es la misma convención que ya usan las rutas /message; aquí está en un
 *  solo sitio. */
export type ConversationKey =
  | { kind: 'exact'; externalSessionId: string }
  | { kind: 'inactivity'; sessionPrefix: string };

const INACTIVITY_MS = 6 * 60 * 60_000;

export interface TranscriptEntry {
  role: 'user' | 'assistant';
  content: string;
  at: string;
  /** Citas, fase A — los huecos que el servidor añadió a este turno del bot,
   *  tal cual los vio la persona. «El 2» del turno siguiente se resuelve
   *  contra esto, nunca recalculando (ver findLatestBookingOffer). */
  bookingOffer?: BookingOffer;
  /** Cancelación desde el chat — las citas de la persona que el servidor
   *  enumeró en este turno. «El 1» del turno siguiente se resuelve contra
   *  esto (ver findLatestCancelOffer). */
  cancelOffer?: CancelOffer;
}

/** Citas, fase 0 — si `url` aparece entera en `text`: lo que sigue a la URL
 *  no puede seguir siendo parte de ella (`…/clinica` dentro de
 *  `…/clinica-2` no cuenta). Una coma, un punto o un paréntesis detrás sí,
 *  que es como la escribe el modelo en mitad de una frase. Pura. */
export function containsWholeUrl(text: string, url: string): boolean {
  if (url.length === 0) return false;
  for (let i = text.indexOf(url); i !== -1; i = text.indexOf(url, i + 1)) {
    const next = text.charAt(i + url.length);
    if (next === '' || !/[A-Za-z0-9\-_~/?#=&%+]/.test(next)) return true;
  }
  return false;
}

/** Citas, fase A — la agenda solo se usa si además el chatbot tiene horario y
 *  zona horaria en el paso 5: sin ellos no hay forma de saber qué es un hueco,
 *  y el turno sigue como siempre. Pura. */
export function calendarTurnContext(
  calendar: CalendarForBot | null,
  config: BotConfig,
  now: Date,
): CalendarTurnContext | null {
  if (!calendar) return null;
  const horario = config.horario ?? {};
  const timezone = typeof horario.timezone === 'string' && horario.timezone ? horario.timezone : null;
  const hours = toBusinessHours(horario);
  if (!timezone || !hours || Object.values(hours).every((day) => day.length === 0)) return null;
  return { calendar, hours, timezone, now };
}

export interface ReplyToIncomingMessageInput {
  clientId: string;
  tenantId: string | null;
  /** Fase 4 multi-instancia — QUÉ chatbot contesta. Lo resuelve la ruta del
   *  canal con resolveChatbotForChannel. Decide tres cosas que antes iban por
   *  cliente y que con dos chatbots se habrían mezclado:
   *
   *   - la conversación: la clave de sesión de WhatsApp es el teléfono de
   *     quien escribe, no el número del negocio, así que alguien que escribe
   *     a los dos WhatsApp de un cliente en menos de 6 h habría fundido las
   *     dos conversaciones en una;
   *   - la configuración y la tarifa con las que responde el bot;
   *   - la base de conocimiento que consulta.
   *
   *  null = el comportamiento de siempre, por cliente: correcto con un solo
   *  chatbot, que es el caso de todos los clientes de hoy. */
  instance: BotInstanceRef | null;
  key: ConversationKey;
  /** Canal de origen, tal y como se guarda en Lead.channel. */
  channel: string;
  message: string;
  /** Widget v2 — línea opcional sobre dónde está el visitante (la página, el
   *  tratamiento), ya redactada por web-widget-context.ts. Va al prompt de
   *  ESTE turno y a ningún sitio más: no entra en el transcript ni cambia el
   *  mensaje guardado, porque no es algo que haya dicho la persona. */
  visitorContext?: string | null;
  /** Ver GenerateBotReplyInput.contactCapture. Solo la ruta pública del
   *  widget manda 'form'; el resto de canales, 'text' por defecto. */
  contactCapture?: ContactCapture;
  now?: Date;
}

export type ReplyToIncomingMessageResult =
  | {
      ok: true;
      conversationId: string;
      reply: string;
      escalate: boolean;
      escalateReason: string | null;
      /** Con contactCapture 'form': hay que enseñar el formulario de contacto
       *  (el bot lo pide, deriva, o la persona ha escrito su teléfono o su
       *  correo en el texto). Con 'text', siempre false: el aviso ya va en
       *  `reply`. */
      askContact: boolean;
      /** La URL de reservas que el servidor añadió al final de `reply` en este
       *  turno (ver chatbot-booking-link.ts), tal cual aparece en el texto.
       *  Solo existe si se añadió: el widget web la usa para hacer clicable
       *  ESA URL y ninguna otra, sin fiarse de lo que escriba el modelo. */
      bookingLink?: string;
    }
  | { ok: true; skipped: true; reason: 'no_api_key'; conversationId: string }
  /** Fase 3 — una persona tiene esta conversación. El turno del cliente
   *  queda guardado, pero no hay respuesta que entregar: contesta el
   *  humano desde el portal. Quien llama (n8n) no debe enviar nada. */
  | { ok: true; skipped: true; reason: 'human_handoff'; conversationId: string }
  /** El chatbot agotó su tope de mensajes del mes (ver chatbot-usage.ts).
   *  El turno del cliente queda guardado; no se llama al modelo. Quien
   *  llama no debe enviar nada NI reintentar: mañana sigue agotado. */
  | { ok: true; skipped: true; reason: 'monthly_cap_reached'; conversationId: string }
  | { ok: false; error: string; conversationId: string };

interface ExistingConversation {
  id: string;
  startedAt: Date;
  duration: number | null;
  outcome: string | null;
  transcript: Prisma.JsonValue;
  // Fase 3 — el estado del traspaso decide si el bot puede hablar.
  handoffRequestedAt: Date | null;
  handoffTakenAt: Date | null;
  handoffClosedAt: Date | null;
  channel: string | null;
  contactNoticeShownAt: Date | null;
}

/** Turnos legibles a partir del transcript guardado, que es un Json libre
 *  ("message list, metadata, tool calls, etc." según el esquema): lo que no
 *  tenga forma de turno se ignora en vez de romper la respuesta. */
export function readTranscriptTurns(transcript: Prisma.JsonValue | null): ConversationTurn[] {
  if (!Array.isArray(transcript)) return [];
  const turns: ConversationTurn[] = [];
  for (const entry of transcript) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const { role, content } = entry as Record<string, unknown>;
    if ((role !== 'user' && role !== 'assistant') || typeof content !== 'string') continue;
    turns.push({ role, content });
  }
  return turns;
}

/**
 * Quita el turno del cliente que quedó "colgando" de un intento anterior
 * fallido, cuando este mensaje es exactamente ese mismo.
 *
 * Cuando el modelo falla, el turno del cliente sí se guarda (ver la
 * cabecera de este archivo), así que un reintento de n8n con el MISMO
 * mensaje lo duplicaría — encontrado en real el 2026-09-07, con "Sí, quiero
 * reservar" apareciendo dos veces seguidas en el transcript.
 *
 * La condición es estrecha a propósito: solo cuenta si el ÚLTIMO apunte es
 * un turno de cliente idéntico, es decir, uno que nunca llegó a recibir
 * respuesta. Si el bot ya contestó, el último apunte es suyo, y entonces un
 * "sí" repetido por la persona se conserva como lo que es: otro mensaje.
 */
export function dropDanglingRetry(entries: unknown[], message: string): unknown[] {
  const last = entries[entries.length - 1];
  if (!last || typeof last !== 'object' || Array.isArray(last)) return entries;
  const { role, content } = last as Record<string, unknown>;
  return role === 'user' && content === message ? entries.slice(0, -1) : entries;
}

/** La clave exacta la manda el navegador del visitante (widget web), así
 *  que no puede tener la forma de la de otro canal. Ver
 *  conversation-session-id.ts. */
export class ReservedSessionIdError extends Error {
  constructor() {
    super('reserved_session_id');
    this.name = 'ReservedSessionIdError';
  }
}

/** El transcript sale ya descifrado. Si no se puede leer, LANZA, y el turno
 *  falla: seguir con un historial vacío lo borraría al guardar. */
async function findOpenConversation(
  prisma: PrismaClient,
  clientId: string,
  key: ConversationKey,
  channel: string,
  now: Date,
  clientProductId: string | null,
): Promise<ExistingConversation | null> {
  const select = {
    id: true,
    startedAt: true,
    duration: true,
    outcome: true,
    transcript: true,
    handoffRequestedAt: true,
    handoffTakenAt: true,
    handoffClosedAt: true,
    channel: true,
    contactNoticeShownAt: true,
  };

  if (key.kind === 'exact') {
    if (isReservedSessionId(key.externalSessionId)) throw new ReservedSessionIdError();
    const row = await prisma.chatbotConversation.findUnique({
      where: { clientId_externalSessionId: { clientId, externalSessionId: key.externalSessionId } },
      select,
    });
    // Segunda capa: una fila de otro canal nunca se devuelve a este, aunque
    // la clave coincida. NULL es una fila anterior a Fase 1.5 y se acepta.
    if (row && row.channel != null && row.channel !== channel) throw new ReservedSessionIdError();
    return row && { ...row, transcript: openJson(row.transcript) };
  }

  const latest = await prisma.chatbotConversation.findFirst({
    where: {
      clientId,
      externalSessionId: { startsWith: key.sessionPrefix },
      // El prefijo solo no basta: una fila creada por otro canal con un id
      // que imita este prefijo se tomaría como la conversación abierta.
      channel,
      // Ver ReplyToIncomingMessageInput.instance: sin esto, dos chatbots del
      // mismo cliente compartirían la conversación de quien escribe a ambos.
      ...(clientProductId ? { clientProductId } : {}),
    },
    orderBy: { startedAt: 'desc' },
    select,
  });
  if (!latest) return null;

  const lastActivityMs = latest.startedAt.getTime() + (latest.duration ?? 0) * 1000;
  return now.getTime() - lastActivityMs <= INACTIVITY_MS ? { ...latest, transcript: openJson(latest.transcript) } : null;
}

/**
 * Un turno completo: lee la conversación abierta, genera la respuesta con
 * la configuración aprobada del cliente y guarda ambos turnos.
 *
 * `escalate` se traduce a `outcome: 'escalated'` en la propia fila: es el
 * gancho del que colgará la bandeja de traspaso a humano (Fase 3), y
 * dejarlo puesto ahora no cuesta nada.
 */
export async function replyToIncomingMessage(
  prisma: PrismaClient,
  input: ReplyToIncomingMessageInput,
): Promise<ReplyToIncomingMessageResult> {
  const now = input.now ?? new Date();
  // Sin poder cifrar no se podría guardar nada: se para aquí, antes de leer y
  // de pagar la IA. El fallo ya queda en el log.
  try {
    assertCanSealPersonalText();
  } catch {
    return { ok: false, error: 'personal_text_key_unavailable', conversationId: '' };
  }
  const existing = await findOpenConversation(
    prisma,
    input.clientId,
    input.key,
    input.channel,
    now,
    input.instance?.clientProductId ?? null,
  );

  const priorTranscript = dropDanglingRetry(
    Array.isArray(existing?.transcript) ? [...(existing!.transcript as unknown[])] : [],
    input.message,
  );
  const history = readTranscriptTurns(priorTranscript as Prisma.JsonValue);

  const userEntry: TranscriptEntry = { role: 'user', content: input.message, at: now.toISOString() };

  // Fase 3 — si una persona tiene la conversación, el bot se calla. El
  // turno del cliente se guarda igual: perder lo que dijo alguien porque
  // hay un humano atendiendo sería el mismo fallo que perderlo porque
  // falló la IA. Va ANTES de llamar al modelo para no gastar la llamada.
  if (existing && !botShouldReply(existing)) {
    const conversationId = await persist(
      prisma,
      input,
      existing,
      [...priorTranscript, userEntry],
      existing.outcome,
      null,
      now,
    );
    return { ok: true, skipped: true, reason: 'human_handoff', conversationId };
  }

  // El tope de mensajes del mes: después de descartar los casos que no
  // gastan (arriba, el traspaso a una persona) y ANTES de pedir
  // configuración, conocimiento y respuesta, que es lo que cuesta dinero.
  // Sin instancia no se puede contar —no se sabe de qué contratación es—, y
  // entonces se deja pasar: el aislamiento por chatbot ya falló antes que
  // esto y no es aquí donde se arregla.
  if (input.instance) {
    const allowance = await consumeMessageAllowance(prisma, {
      clientProductId: input.instance.clientProductId,
      clientId: input.clientId,
      tenantId: input.tenantId,
      tier: input.instance.tier,
    }, now);
    if (!allowance.allowed) {
      const conversationId = await persist(
        prisma,
        input,
        existing,
        [...priorTranscript, userEntry],
        existing?.outcome ?? null,
        existing?.handoffRequestedAt ?? null,
        now,
      );
      logError(
        'chatbot_usage.monthly_cap_reached',
        new Error('monthly_cap_reached'),
        { clientId: input.clientId, clientProductId: input.instance.clientProductId, used: allowance.used, cap: allowance.cap },
        'warn',
      );
      // Plan de precios del 01/10/2026: la primera vez del mes sin saldo, se
      // avisa al cliente. Sin await: el turno no espera a un correo.
      if (allowance.alertNow) {
        void notifyChatbotCapReached(prisma, {
          clientId: input.clientId,
          clientProductId: input.instance.clientProductId,
          cap: allowance.cap,
        });
      }
      return { ok: true, skipped: true, reason: 'monthly_cap_reached', conversationId };
    }
  }

  // Fase 3 — la configuración y el material relevante se piden a la vez:
  // son dos consultas independientes y encadenarlas solo añadiría latencia
  // a un turno de conversación que una persona está esperando.
  // retrieveKnowledge nunca lanza; sin base de conocimiento devuelve [].
  //
  // Citas, fase 0 (04/12/2026) — el enlace de reservas va en el mismo
  // Promise.all. Es de UN chatbot, así que sin instancia no se busca.
  // loadBookingLinkForBot nunca lanza: sin enlace, sin permiso o con la
  // consulta caída devuelve null, y entonces el turno es el de siempre.
  //
  // Citas, fase A — la agenda, igual: de UN chatbot, en el mismo Promise.all,
  // y loadCalendarForBot nunca lanza. Sin agenda encendida, el turno es el de
  // siempre.
  const [context, knowledge, bookingLink, calendarHandle] = await Promise.all([
    buildChatbotContext(prisma, input.clientId, input.instance),
    retrieveKnowledge(prisma, input.clientId, input.message, undefined, input.instance?.clientProductId ?? null),
    input.instance ? loadBookingLinkForBot(prisma, input.instance.clientProductId) : Promise.resolve(null),
    input.instance ? loadCalendarForBot(prisma, input.instance.clientProductId) : Promise.resolve(null),
  ]);
  const calendarTurn = calendarTurnContext(calendarHandle, context.config, now);
  const services = calendarTurn ? bookableServices(context.config.servicios) : [];

  const generated = await generateBotReply({
    businessName: context.businessName,
    config: context.config,
    history,
    message: input.message,
    now,
    knowledge,
    ...(input.visitorContext ? { visitorContext: input.visitorContext } : {}),
    ...(input.contactCapture ? { contactCapture: input.contactCapture } : {}),
    ...(bookingLink ? { bookingLink } : {}),
    ...(calendarTurn
      ? {
          calendarBooking: {
            services: services.map((s) => s.name),
            today: bookingTodayLine(now, calendarTurn.timezone),
            // Fase B — solo si es directa: la solicitud es la regla de la fase A.
            ...(calendarTurn.calendar.bookingMode === 'directa' ? { mode: 'directa' as const } : {}),
          },
        }
      : {}),
  });

  // El aviso de privacidad de los datos de contacto (contact-notice.ts). Se
  // dispara si el bot los pide o si la persona los escribe por su cuenta: lo
  // segundo no depende del modelo, así que el aviso llega como muy tarde en
  // la respuesta al mensaje que trae los datos.
  const contactRequested =
    generated.ok && !('skipped' in generated) && (generated.askContact || containsContactData(input.message));
  let askContact = false;
  let contactNoticeShownAt: Date | null = null;
  let reply = generated.ok && !('skipped' in generated) ? generated.reply : '';
  let offeredBookingLink: string | null = null;
  let bookingOffer: BookingOffer | null = null;
  let cancelOffer: CancelOffer | null = null;
  // Citas, fase A — en la web, después de apuntar una solicitud (o si la
  // agenda no contesta) hace falta el contacto: se abre el formulario.
  let calendarWantsContact = false;
  if (generated.ok && !('skipped' in generated)) {
    // Citas, fase A — la lista de huecos y el acuse los escribe el servidor
    // (chatbot-bookings.ts), debajo del texto del modelo y antes del aviso
    // de contacto, que va siempre el último. Sin agenda, `cita` y
    // `reservar` se ignoran aunque el modelo los marque.
    if (calendarTurn && generated.cancelar) {
      // Cancelación desde el chat (chatbot-booking-cancel.ts): en dos pasos.
      // Sin una lista vigente enseñada en este chat, «el 1» no cancela nada:
      // se enseña la lista. Quién es la persona lo dice la plataforma (la
      // clave de la conversación), nunca el modelo.
      const scope = cancelScopeFor(input.channel, input.key, existing?.id ?? null);
      const clientProductId = calendarTurn.calendar.clientProductId;
      const lastCancelOffer = findLatestCancelOffer(priorTranscript, now);
      if (generated.cancelar.cita !== null && lastCancelOffer) {
        const result = await cancelBookingFromChat(prisma, {
          clientId: input.clientId,
          clientProductId,
          scope,
          offer: lastCancelOffer,
          choice: generated.cancelar.cita,
          channel: input.channel,
          businessName: context.businessName,
          now,
        });
        reply = appendPortalText(reply, result.text);
        if (!result.ok && result.offer) cancelOffer = result.offer;
      } else {
        const result = await offerCancellation(prisma, { clientProductId, scope, now });
        reply = appendPortalText(reply, result.text);
        if (result.ok) cancelOffer = result.offer;
      }
    } else if (calendarTurn && generated.cambiar) {
      // Cambiar de día (chatbot-booking-reschedule.ts): misma identidad que
      // cancelar. Solo ofrece: la cita vieja no se toca hasta que la nueva
      // quede confirmada.
      const result = await offerReschedule(prisma, calendarTurn, {
        scope: cancelScopeFor(input.channel, input.key, existing?.id ?? null),
        list: findLatestCancelOffer(priorTranscript, now),
        choice: generated.cambiar.cita,
        preference: { desde: generated.cambiar.desde, franja: generated.cambiar.franja },
      });
      reply = appendPortalText(reply, result.text);
      if (result.kind === 'slots') bookingOffer = result.offer;
      if (result.kind === 'list') cancelOffer = result.list;
    } else if (calendarTurn && (generated.reservar || generated.cita)) {
      const byForm = input.contactCapture === 'form';
      const lastOffer = findLatestBookingOffer(priorTranscript, now);
      // Cambiar de día: la oferta vigente sustituye a una cita. Se vuelve a
      // comprobar que esa cita sigue siendo de esta persona y activa; si ya
      // no, lo que se reserve va como una cita más.
      const replaces = lastOffer?.replaces
        ? await resolveReplacement(prisma, {
            clientProductId: calendarTurn.calendar.clientProductId,
            scope: cancelScopeFor(input.channel, input.key, existing?.id ?? null),
            bookingId: lastOffer.replaces.bookingId,
            now,
          })
        : null;
      if (generated.reservar && lastOffer && existing) {
        const result = await requestCalendarBooking(prisma, calendarTurn, {
          offer: lastOffer,
          choice: generated.reservar.hueco,
          customerName: generated.reservar.nombre,
          conversationId: existing.id,
          channel: input.channel,
          byForm,
          businessName: context.businessName,
          replaces,
        });
        reply = appendPortalText(reply, result.text);
        if (!result.ok && result.reason === 'slot_taken') bookingOffer = result.offer;
        if (!result.ok && result.reason === 'invalid_choice') bookingOffer = lastOffer;
        calendarWantsContact = result.ok ? byForm : result.reason === 'calendar_unavailable' && byForm;
      } else if (replaces && lastOffer) {
        // Una búsqueda justo después de una oferta de cambio («mejor el
        // jueves») sigue siendo el cambio, con el servicio y la duración de
        // la cita vieja.
        const search = generated.cita ?? { servicio: null, desde: null, franja: null };
        const result = await offerSlotsToReplace(prisma, calendarTurn, {
          replaces,
          service: { name: lastOffer.service, durationMinutes: lastOffer.durationMinutes },
          preference: { desde: search.desde, franja: search.franja },
        });
        reply = appendPortalText(reply, result.text);
        if (result.kind === 'slots') bookingOffer = result.offer;
      } else {
        // Una búsqueda, o una elección sin oferta vigente (caducó, o el
        // modelo marcó `reservar` sin que se ofreciera nada): se ofrecen
        // huecos, nunca se apunta uno que la persona no ha visto.
        const search = generated.cita ?? { servicio: lastOffer?.service ?? null, desde: null, franja: null };
        const service = resolveBookingService(search.servicio, services, calendarTurn.calendar.defaultDurationMinutes);
        const result = await offerCalendarSlots(prisma, calendarTurn, {
          service,
          preference: { desde: search.desde, franja: search.franja },
        });
        if (result.ok) {
          reply = appendPortalText(reply, result.text);
          bookingOffer = result.offer;
        } else if (bookingLink) {
          // La agenda no contesta o no hay huecos: si hay enlace de la fase 0,
          // ese es el respaldo, y lo pega el servidor como siempre.
          reply = withBookingLink(appendPortalText(reply, result.text), bookingLink);
          offeredBookingLink = bookingLink;
        } else {
          reply = appendPortalText(reply, result.text);
          calendarWantsContact = byForm;
        }
      }
    }
    // El enlace lo pega el servidor, nunca el modelo (ver
    // chatbot-booking-link.ts). Antes del aviso de contacto, que va siempre
    // el último. Si el modelo marca la oferta pero este chatbot no tiene
    // enlace, no pasa nada: no hay URL que añadir.
    if (bookingLink && generated.offerBookingLink && !offeredBookingLink) {
      reply = withBookingLink(reply, bookingLink);
      offeredBookingLink = bookingLink;
    } else if (bookingLink && !offeredBookingLink && containsWholeUrl(reply, bookingLink)) {
      // El modelo escribió él mismo el enlace del negocio sin marcar la
      // oferta. Pasa cuando el negocio ya lo tenía en sus preguntas frecuentes
      // o en sus reglas antes de la fase 0: así le ocurrió a la cuenta
      // Kairikos el 04/12/2026, con la URL en mitad de la frase y sin poder
      // pulsarla en la web. Es la URL guardada y validada, no una inventada,
      // así que se da por ofrecida para que el widget la enlace. NO se mueve
      // al final (withBookingLink la quitaría de la frase y la dejaría coja).
      offeredBookingLink = bookingLink;
    }
    if (input.contactCapture === 'form') {
      askContact = contactRequested || generated.escalate || calendarWantsContact;
    } else if (contactRequested && !existing?.contactNoticeShownAt) {
      reply = withContactNotice(reply, contactNoticeText(context.config, context.businessName));
      contactNoticeShownAt = now;
    }
  }

  const entries: unknown[] = [...priorTranscript, userEntry];
  let outcome: string | null = existing?.outcome ?? null;
  // Fase 3 — se estampa la PRIMERA vez que escala y no se vuelve a tocar:
  // es "desde cuándo espera esta conversación a una persona", y la bandeja
  // ordena por ese dato. Reescribirlo en cada turno haría que la que lleva
  // más tiempo esperando pareciera la más reciente.
  let handoffRequestedAt: Date | null = existing?.handoffRequestedAt ?? null;
  let escalateReason: string | null = null;

  if (generated.ok && !('skipped' in generated)) {
    entries.push({
      role: 'assistant',
      content: reply,
      at: now.toISOString(),
      ...(bookingOffer ? { bookingOffer } : {}),
      ...(cancelOffer ? { cancelOffer } : {}),
    } satisfies TranscriptEntry);
    if (generated.escalate) {
      outcome = 'escalated';
      handoffRequestedAt ??= now;
      escalateReason = generated.escalateReason;
    }
  }

  const firstHandoff = handoffRequestedAt !== null && existing?.handoffRequestedAt == null;
  const conversationId = await persist(prisma, input, existing, entries, outcome, handoffRequestedAt, now, contactNoticeShownAt);

  // El aviso va DESPUÉS de guardar y nunca rompe el turno: si el email
  // falla, la conversación ya está en la bandeja y el negocio la verá al
  // entrar — que es exactamente lo que pasaba siempre antes de esto.
  // Solo en la primera derivación: uno por turno sería ruido.
  if (firstHandoff) {
    await notifyHandoff(prisma, input, conversationId, context.businessName, escalateReason).catch(() => null);
  }

  if ('skipped' in generated) {
    return { ok: true, skipped: true, reason: generated.reason, conversationId };
  }
  if (!generated.ok) {
    return { ok: false, error: generated.error, conversationId };
  }
  return {
    ok: true,
    conversationId,
    reply,
    escalate: generated.escalate,
    escalateReason: generated.escalateReason,
    askContact,
    ...(offeredBookingLink ? { bookingLink: offeredBookingLink } : {}),
  };
}

/**
 * El email de "tienes a alguien esperando". Aislado aquí y no en línea
 * arriba para que el camino feliz del turno se lea de un vistazo, y para
 * poder tragarse cualquier fallo —incluida una base de datos que no
 * contesta al buscar el email— sin tocar la respuesta que ya se generó.
 */
async function notifyHandoff(
  prisma: PrismaClient,
  input: ReplyToIncomingMessageInput,
  conversationId: string,
  businessName: string,
  escalateReason: string | null,
): Promise<void> {
  const client = await prisma.chatbotClient.findUnique({
    where: { id: input.clientId },
    select: { email: true },
  });
  if (!client?.email) return;

  const result = await sendHandoffAlertEmail({
    to: client.email,
    businessName,
    conversationId,
    channel: input.channel,
    lastMessage: input.message,
    reason: escalateReason,
    omitPersonalData: await omitPersonalDataInEmails(prisma, input.clientId),
  });
  if (!result.ok) {
    logError('chatbot_conversation.handoff_alert_failed', new Error(result.error), { conversationId }, 'warn');
  }
}

async function persist(
  prisma: PrismaClient,
  input: ReplyToIncomingMessageInput,
  existing: ExistingConversation | null,
  entries: unknown[],
  outcome: string | null,
  handoffRequestedAt: Date | null,
  now: Date,
  /** Solo cuando ESTE turno añadió el aviso de contacto; si no, no se toca. */
  contactNoticeShownAt: Date | null = null,
): Promise<string> {
  const notice = contactNoticeShownAt ? { contactNoticeShownAt } : {};
  if (existing) {
    const updated = await prisma.chatbotConversation.update({
      where: { id: existing.id },
      data: {
        duration: Math.max(0, Math.round((now.getTime() - existing.startedAt.getTime()) / 1000)),
        outcome,
        handoffRequestedAt,
        ...notice,
        // Fase 1.5 — también al actualizar, para que una conversación
        // abierta antes de que existiera el campo se rellene sola.
        channel: input.channel,
        transcript: sealJson(entries as Prisma.InputJsonValue),
      },
      select: { id: true },
    });
    return updated.id;
  }

  const externalSessionId =
    input.key.kind === 'exact' ? input.key.externalSessionId : `${input.key.sessionPrefix}${now.getTime()}`;

  const created = await prisma.chatbotConversation.create({
    data: {
      clientId: input.clientId,
      // La conversación nace atribuida a su chatbot: es lo que la bandeja, los
      // resúmenes y la búsqueda de arriba usan para no mezclarla con otra.
      clientProductId: input.instance?.clientProductId ?? null,
      tenantId: input.tenantId,
      externalSessionId,
      channel: input.channel,
      startedAt: now,
      duration: 0,
      outcome,
      handoffRequestedAt,
      ...notice,
      transcript: sealJson(entries as Prisma.InputJsonValue),
    },
    select: { id: true },
  });
  return created.id;
}
