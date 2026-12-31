import 'server-only';
import type { PrismaClient } from '@prisma/client';
import { linkify, sendCarteraEmail, type RenderedEmail, type SendResult } from './cartera/emails';
import { isProductContracted } from './client-product-access';
import { portalBaseUrl } from './portal-base-url';

// =============================================================================
// 31/12/2026 — caducidad de las reseñas que Google ya no nos renueva.
//
// Las políticas de las API de Perfil de Empresa solo dejan guardar 30 días el
// contenido que se obtiene de ellas. Mientras la ficha está conectada, cada
// sincronización lo renueva. Hay tres casos en que nadie lo renovaba ni lo
// borraba, y las reseñas se quedaban para siempre:
//
//   1. El cliente desconectó la ficha ('revoked').
//   2. El acceso caducó o se retiró desde Google ('needs_reconnect').
//   3. La reseña ya no está en Google (`removedAt`), con la ficha conectada.
//
// El plazo se cuenta desde `syncedAt`, la última vez que Google nos dio esa
// reseña, y no desde el clic en «Desconectar» o el fallo del acceso: es lo que
// mide la política, y no hace falta guardar otra fecha. Con la ficha
// sincronizando cada hora casi coinciden; si llevaba tiempo sin sincronizar, el
// borrado llega antes, nunca después.
//
// Es un borrado de la fila entera, con su borrador de IA y quién aprobó la
// respuesta. La respuesta publicada sigue en Google, y si el cliente reconecta,
// la siguiente sincronización vuelve a traer las reseñas. La conexión se queda.
//
// El caso 2 es el único que se nota fuera: esas reseñas siguen saliendo en la
// web del cliente (lib/review-feed.ts), así que se le avisa una semana antes.
// El aviso NO condiciona el borrado: el plazo es de Google, no nuestro. Si el
// correo falla, se reintenta en cada pasada y el fallo llega al operador
// (cron-alerts.ts).
//
// Limitación conocida: una ficha 'active' cuya sincronización falla más de 30
// días seguidos por otra causa (la API de Google caída, la cuota a 0) conserva
// sus reseñas. Ahí el arreglo es nuestro, no del cliente, y borrarlas le
// vaciaría la web por un fallo que él no puede resolver.
// =============================================================================

export const GOOGLE_REVIEW_RETENTION_DAYS = 30;
/** Con cuánta antelación se avisa de las fichas que piden reconectar. */
export const GOOGLE_REVIEW_NOTICE_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Idempotente: lo borrado no vuelve a entrar. El estado de la conexión va en
 *  el mismo DELETE, así que una ficha reconectada entre medias no pierde nada. */
export async function purgeExpiredGoogleReviews(
  prisma: PrismaClient,
  now: Date = new Date(),
): Promise<{ reviewsDeleted: number }> {
  const cutoff = new Date(now.getTime() - GOOGLE_REVIEW_RETENTION_DAYS * DAY_MS);
  const { count } = await prisma.googleReview.deleteMany({
    where: {
      syncedAt: { lt: cutoff },
      OR: [{ connection: { status: { in: ['revoked', 'needs_reconnect'] } } }, { removedAt: { not: null } }],
    },
  });
  return { reviewsDeleted: count };
}

export function renderReviewExpiryEmail(info: {
  businessName: string;
  locationNames: readonly string[];
  expiresAt: Date;
}): RenderedEmail {
  const day = new Intl.DateTimeFormat('es-ES', { day: 'numeric', month: 'long', timeZone: 'Europe/Madrid' }).format(info.expiresAt);
  const one = info.locationNames.length === 1;
  const paragraphs = [
    `Hola, ${info.businessName}:`,
    `Google ya no nos da acceso a ${one ? 'tu ficha' : 'estas fichas tuyas'}: ${info.locationNames.join(', ')}. Suele pasar al cambiar la contraseña de Google o al retirar el permiso desde tu cuenta.`,
    `Google solo nos deja guardar las reseñas 30 días sin actualizarlas. Si no vuelves a conectar ${one ? 'la ficha' : 'las fichas'}, el ${day} las borraremos del portal y, si tu web las muestra, dejarán de salir también ahí. En Google no se borra nada.`,
    `Para evitarlo, entra en tu portal y vuelve a conectar tu cuenta de Google: ${portalBaseUrl()}/portal/resenas`,
    'Si conectas después de esa fecha, las reseñas se vuelven a traer de Google.',
    '— Kairikos',
  ];
  const escape = (s: string) =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  return {
    subject: `Vuelve a conectar Google antes del ${day} para no perder tus reseñas en el portal`,
    text: paragraphs.join('\n\n'),
    html: paragraphs.map((p) => `<p>${linkify(escape(p))}</p>`).join('\n'),
  };
}

export interface ReviewExpiryNoticeOptions {
  send?: (to: string, email: RenderedEmail) => Promise<SendResult>;
}

/**
 * Un correo por cliente, con todas sus fichas a punto de caducar: un mismo
 * permiso de Google cubre varias, y se caen a la vez. La marca se pone ANTES de
 * enviar, para que dos pasadas no lo manden dos veces, y se quita si no sale.
 * Volver a conectar la limpia (oauth/callback), así que la próxima vez se avisa
 * de nuevo.
 *
 * Lanza al final si algún envío falló, después de intentar los demás.
 */
export async function sendReviewExpiryNotices(
  prisma: PrismaClient,
  now: Date = new Date(),
  opts: ReviewExpiryNoticeOptions = {},
): Promise<{ noticesSent: number }> {
  const send = opts.send ?? sendCarteraEmail;
  const stale = new Date(now.getTime() - (GOOGLE_REVIEW_RETENTION_DAYS - GOOGLE_REVIEW_NOTICE_DAYS) * DAY_MS);

  const connections = await prisma.googleBusinessConnection.findMany({
    where: {
      status: 'needs_reconnect',
      reviewsExpiryNoticeAt: null,
      // Sin las retiradas: el cliente ya no las ve en ningún sitio.
      reviews: { some: { removedAt: null, syncedAt: { lt: stale } } },
    },
    select: {
      id: true,
      clientId: true,
      locationName: true,
      client: { select: { email: true, name: true, companyName: true } },
      reviews: { where: { removedAt: null }, orderBy: { syncedAt: 'asc' }, take: 1, select: { syncedAt: true } },
    },
  });

  const byClient = new Map<string, typeof connections>();
  for (const c of connections) byClient.set(c.clientId, [...(byClient.get(c.clientId) ?? []), c]);

  let noticesSent = 0;
  const errors: string[] = [];
  for (const [clientId, rows] of byClient) {
    // Solo con Reseñas contratado: sin él, ni el portal ni la web las enseñan
    // (quien conectó la ficha por Llamadas no pierde nada que vea).
    if (!(await isProductContracted(prisma, clientId, 'reviews'))) continue;

    const where = { id: { in: rows.map((r) => r.id) }, status: 'needs_reconnect' };
    const claimed = await prisma.googleBusinessConnection.updateMany({
      where: { ...where, reviewsExpiryNoticeAt: null },
      data: { reviewsExpiryNoticeAt: now },
    });
    if (claimed.count === 0) continue;

    const oldest = Math.min(...rows.map((r) => r.reviews[0]?.syncedAt.getTime() ?? now.getTime()));
    const { client } = rows[0]!;
    const result = await send(
      client.email,
      renderReviewExpiryEmail({
        businessName: client.companyName ?? client.name,
        locationNames: rows.map((r) => r.locationName),
        // Si ya venció (el acceso cayó tras semanas de fallos), se borran hoy.
        expiresAt: new Date(Math.max(now.getTime(), oldest + GOOGLE_REVIEW_RETENTION_DAYS * DAY_MS)),
      }),
    );
    if (result.ok && !('skipped' in result)) {
      noticesSent += 1;
      continue;
    }
    await prisma.googleBusinessConnection.updateMany({ where, data: { reviewsExpiryNoticeAt: null } });
    if (!result.ok) errors.push(`${clientId}: ${result.error}`);
  }

  if (errors.length > 0) throw new Error(`aviso de caducidad de reseñas sin enviar: ${errors.join('; ')}`);
  return { noticesSent };
}
