import 'server-only';
import type { PrismaClient } from '@prisma/client';
import { isCrawlableUrl } from './chatbot-knowledge-crawl';
import { logError } from './observability';
import { CHATBOT_PRODUCT_CODE } from './wizard-catalog';

// =============================================================================
// Citas desde el chatbot, fase 0 (04/12/2026) — docs/plan-citas-chatbot.md.
//
// El negocio pega el enlace de su herramienta de reservas (Calendly, Cal.com,
// su perfil de Doctoralia…) y el bot lo ofrece cuando alguien pide cita. Nada
// más: no consulta ni escribe en ningún calendario, no sabe qué huecos hay y
// no puede confirmar nada. Eso son las fases A y B.
//
// Tres decisiones que no son detalle:
//
//   1. El enlace NO lo escribe el modelo. El modelo solo marca
//      `offerBookingLink` (chatbot-reply-ai.ts) y el servidor pega la URL
//      guardada detrás de su mensaje (withBookingLink). Es el mismo reparto que
//      el aviso de contacto (contact-notice.ts): lo que tiene que ser exacto no
//      se le pide a un LLM. Así el bot no puede inventarse un enlace, ni
//      estropear el bueno, ni ofrecer el de otro negocio.
//
//   2. Sin enlace, nada cambia. Ni el prompt ni la respuesta: los chatbots que
//      no lo configuren —todos los de hoy, incluida la cuenta interna que usa
//      el revisor de Meta— contestan byte a byte igual. Lo cubren los tests.
//
//   3. La lectura del turno nunca rompe el turno. Si la consulta falla (por
//      ejemplo, código desplegado antes que la migración), el bot responde
//      como siempre y queda un `warn`. Un enlace de reservas que falta es una
//      molestia; un bot mudo en WhatsApp, no.
//
// El permiso sale de Product.features.bookingLink (la tarifa de ESE chatbot),
// y cierra por defecto: sin la clave, no hay enlace, aunque haya uno guardado
// de cuando la tarifa sí lo incluía.
// =============================================================================

/** Un enlace de reservas real cabe de sobra (los de Doctoralia, los más
 *  largos que hemos visto, rondan los 120). El tope es para que nadie meta
 *  un texto entero en el campo. */
export const MAX_BOOKING_LINK_CHARS = 500;

export type BookingLinkError = 'empty' | 'too_long' | 'not_https' | 'invalid_url' | 'host_not_allowed' | 'has_credentials';

export type NormalizeBookingLinkResult = { ok: true; url: string } | { ok: false; error: BookingLinkError };

/** Mensajes para el cliente, en su idioma. Aquí y no en el componente para
 *  que la ruta y la pantalla digan lo mismo. */
export const BOOKING_LINK_ERROR_MESSAGES: Readonly<Record<BookingLinkError, string>> = Object.freeze({
  empty: 'Pega el enlace de tu herramienta de reservas.',
  too_long: `El enlace es demasiado largo (máximo ${MAX_BOOKING_LINK_CHARS} caracteres).`,
  not_https: 'El enlace tiene que empezar por https://.',
  invalid_url: 'Eso no parece un enlace válido.',
  host_not_allowed: 'El enlace tiene que ser de una web pública.',
  has_credentials: 'El enlace no puede llevar usuario ni contraseña.',
});

const HAS_SCHEME_RE = /^[a-z][a-z0-9+.-]*:/i;

/**
 * Valida y normaliza el enlace que pega el cliente. Pura, para probarla sin
 * red ni base de datos.
 *
 * Solo https. Si no trae esquema («calendly.com/clinica») se le antepone
 * https://; si trae otro (javascript:, data:, http:, ftp:…) se rechaza. Ojo
 * con el orden: completar el esquema ANTES de comprobarlo convertiría
 * «ftp://archivos.example» en una URL válida con host «ftp» (la misma
 * trampa de safePublicUrl en prospecting/campaign/suggest).
 */
export function normalizeBookingLink(raw: string): NormalizeBookingLinkResult {
  const value = raw.trim();
  if (value.length === 0) return { ok: false, error: 'empty' };
  if (value.length > MAX_BOOKING_LINK_CHARS) return { ok: false, error: 'too_long' };
  // Un enlace no lleva espacios ni caracteres de control; si los trae, es un
  // texto pegado de más, no una URL que haya que «arreglar».
  // eslint-disable-next-line no-control-regex
  if (/[\s\u0000-\u001f\u007f]/.test(value)) return { ok: false, error: 'invalid_url' };

  let candidate = value;
  if (HAS_SCHEME_RE.test(value)) {
    if (!/^https:\/\//i.test(value)) return { ok: false, error: 'not_https' };
  } else {
    if (value.startsWith('//')) return { ok: false, error: 'invalid_url' };
    candidate = `https://${value}`;
  }

  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    return { ok: false, error: 'invalid_url' };
  }
  if (url.protocol !== 'https:') return { ok: false, error: 'not_https' };
  if (url.username || url.password) return { ok: false, error: 'has_credentials' };
  // localhost, IPs privadas, hosts sin punto: un enlace que el cliente final
  // no podría abrir. Mismo filtro que el rastreo de la base de conocimiento.
  if (!isCrawlableUrl(url.href)) return { ok: false, error: 'host_not_allowed' };

  const href = url.href;
  if (href.length > MAX_BOOKING_LINK_CHARS) return { ok: false, error: 'too_long' };
  return { ok: true, url: href };
}

/** ¿Incluye la tarifa el enlace de reservas? Cierra por defecto: solo `true`
 *  literal cuenta, igual que channel-access.ts con un catálogo mal escrito. */
export function isBookingLinkInPlan(features: unknown): boolean {
  if (!features || typeof features !== 'object' || Array.isArray(features)) return false;
  return (features as Record<string, unknown>).bookingLink === true;
}

/**
 * La respuesta del bot con el enlace detrás. Pura.
 *
 * Si el modelo ha copiado la URL en su texto pese a la regla, se quita de ahí
 * para que no salga dos veces. Va en su propia línea, al final, para que
 * WhatsApp, Messenger, Instagram y Telegram la conviertan en enlace.
 */
export function withBookingLink(reply: string, url: string): string {
  const withoutUrl = reply.split(url).join('').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  return withoutUrl.length > 0 ? `${withoutUrl}\n\n${url}` : url;
}

/**
 * El enlace que debe ofrecer ESTE chatbot en este turno, o null. Nunca lanza.
 *
 * Solo devuelve algo si hay enlace guardado, la contratación está activa, es
 * de chatbot y su tarifa lo incluye. El enlace se vuelve a validar al leerlo:
 * si mañana endurecemos las reglas, uno viejo que ya no las cumple deja de
 * ofrecerse en vez de seguir saliendo.
 */
export async function loadBookingLinkForBot(prisma: PrismaClient, clientProductId: string): Promise<string | null> {
  try {
    const row = await prisma.chatbotBookingLink.findUnique({
      where: { clientProductId },
      select: {
        url: true,
        clientProduct: { select: { status: true, product: { select: { code: true, features: true } } } },
      },
    });
    if (!row?.url) return null;
    const cp = row.clientProduct;
    if (cp.status !== 'active' || cp.product.code !== CHATBOT_PRODUCT_CODE) return null;
    if (!isBookingLinkInPlan(cp.product.features)) return null;
    const checked = normalizeBookingLink(row.url);
    return checked.ok ? checked.url : null;
  } catch (err) {
    logError('chatbot_booking_link.load_failed', err, { clientProductId }, 'warn');
    return null;
  }
}

export interface BookingLinkSettings {
  /** La tarifa de este chatbot incluye el enlace de reservas. */
  allowed: boolean;
  url: string | null;
}

/**
 * Lo que ve el cliente en el asistente. Tampoco lanza: la página del
 * asistente se pinta para todos los pasos, y un fallo aquí no puede tumbar
 * los otros once.
 */
export async function getBookingLinkSettings(
  prisma: PrismaClient,
  clientProductId: string,
): Promise<BookingLinkSettings> {
  try {
    const [cp, row] = await Promise.all([
      prisma.clientProduct.findUnique({
        where: { id: clientProductId },
        select: { status: true, product: { select: { code: true, features: true } } },
      }),
      prisma.chatbotBookingLink.findUnique({ where: { clientProductId }, select: { url: true } }),
    ]);
    const allowed =
      !!cp && cp.status === 'active' && cp.product.code === CHATBOT_PRODUCT_CODE && isBookingLinkInPlan(cp.product.features);
    return { allowed, url: row?.url ?? null };
  } catch (err) {
    logError('chatbot_booking_link.settings_failed', err, { clientProductId }, 'warn');
    return { allowed: false, url: null };
  }
}

/**
 * Guarda (o quita, con `url: null`) el enlace de un chatbot y deja su rastro.
 * Quien llama ya validó la URL con normalizeBookingLink y comprobó el permiso.
 * Sin cambios, no escribe nada: guardar dos veces lo mismo no es un evento.
 */
export async function saveBookingLink(
  prisma: PrismaClient,
  input: { clientId: string; clientProductId: string; url: string | null; actorId: string },
): Promise<{ changed: boolean }> {
  return prisma.$transaction(async (tx) => {
    const existing = await tx.chatbotBookingLink.findUnique({
      where: { clientProductId: input.clientProductId },
      select: { id: true, url: true },
    });
    const before = existing?.url ?? null;
    if (before === input.url) return { changed: false };

    const row = existing
      ? await tx.chatbotBookingLink.update({
          where: { id: existing.id },
          data: { url: input.url },
          select: { id: true },
        })
      : await tx.chatbotBookingLink.create({
          data: { clientProductId: input.clientProductId, clientId: input.clientId, url: input.url },
          select: { id: true },
        });

    await tx.chatbotBookingLinkAudit.create({
      data: {
        bookingLinkId: row.id,
        clientId: input.clientId,
        action: input.url ? 'set' : 'cleared',
        before,
        after: input.url,
        actorId: input.actorId,
      },
    });
    return { changed: true };
  });
}
