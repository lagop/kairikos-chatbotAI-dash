import 'server-only';

import { Prisma, type PrismaClient } from '@prisma/client';
import { getOperatorAlertRecipients } from './operator-alert-settings';
import { sendOperatorNotification } from './operator-notify';
import { portalBaseUrl } from './portal-base-url';
import { logError } from './observability';

// =============================================================================
// 29/12/2026 — el interruptor del lanzamiento.
//
// Kairikos anuncia sus siete productos, pero una parte depende de que Meta y
// Google aprueben cosas que no están en nuestra mano. Hasta hoy eso solo lo
// sabía el cotizador de la portada: /planes, /empezar y el portal dejaban pagar
// Reseñas o el Chatbot Pro sin decir nada, y quien pagaba no recibía lo que
// había comprado.
//
// La decisión es salir con todo a la vez cuando se resuelva, así que esto es un
// solo dato por escalón (Product.launchPending) y una pantalla que los abre
// todos de un golpe (/admin/portal/settings/launch). De él cuelga lo demás:
//
//   - el cliente no puede pagarlo por ningún camino (las rutas de checkout y de
//     alta lo rechazan; las pantallas solo dejan de ofrecerlo);
//   - en su lugar, /empezar pide un correo para avisarle;
//   - sale en /api/public/catalogo, de donde lo leen kairikos.com y su
//     cotizador;
//   - la lista de llamadas y el correo de seguimiento dejan de venderlo.
//
// Lo que NO bloquea: el alta que hace un operador desde la ficha del cliente.
// Un piloto se da de alta a sabiendas.
// =============================================================================

/** ¿Está a la venta este producto? Con un solo escalón en lanzamiento ya no,
 *  que es la respuesta prudente para quien pregunta por el producto entero. */
export async function isProductLaunched(prisma: Pick<PrismaClient, 'product'>, code: string): Promise<boolean> {
  const rows = await prisma.product.findMany({
    where: { code, isActive: true },
    select: { launchPending: true },
  });
  return rows.length > 0 && rows.every((r) => !r.launchPending);
}

export interface LaunchActor {
  operatorId: string;
  operatorEmail: string | null;
}

/**
 * Pone o quita «en lanzamiento». Devuelve cuántos cambiaron de verdad: repetir
 * el clic no deja filas de auditoría de más.
 */
export async function setLaunchPending(
  prisma: PrismaClient,
  productIds: string[],
  pending: boolean,
  actor: LaunchActor,
): Promise<number> {
  return prisma.$transaction(async (tx) => {
    const rows = await tx.product.findMany({
      where: { id: { in: productIds }, launchPending: !pending },
      select: { id: true },
    });
    if (rows.length === 0) return 0;
    const ids = rows.map((r) => r.id);
    await tx.product.updateMany({ where: { id: { in: ids } }, data: { launchPending: pending } });
    await tx.stripeCatalogAudit.createMany({
      data: ids.map((productId) => ({
        productId,
        action: 'launch_pending_changed',
        before: { launchPending: !pending },
        after: { launchPending: pending },
        actorOperatorId: actor.operatorId,
        actorEmail: actor.operatorEmail,
      })),
    });
    return ids.length;
  });
}

export interface LaunchInterestInput {
  productId: string;
  email: string;
  name: string;
  businessName: string | null;
  ipHash: string | null;
}

export type LaunchInterestResult = 'saved' | 'already_saved' | 'not_launching';

/** Apunta a alguien para avisarle y se lo cuenta al operador. */
export async function registerLaunchInterest(
  prisma: PrismaClient,
  input: LaunchInterestInput,
): Promise<LaunchInterestResult> {
  const product = await prisma.product.findFirst({
    where: { id: input.productId, isActive: true, launchPending: true },
    select: { id: true, name: true },
  });
  // Se abrió mientras rellenaba el formulario: que lo contrate.
  if (!product) return 'not_launching';

  try {
    await prisma.launchInterest.create({ data: { ...input, email: input.email.trim().toLowerCase() } });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') return 'already_saved';
    throw err;
  }

  // El aviso es un extra: el contacto ya está guardado y se ve en el panel.
  try {
    const res = await sendOperatorNotification({
      kind: 'launch-interest',
      to: await getOperatorAlertRecipients(),
      ...renderLaunchInterest(product.name, input),
    });
    if (!res.ok) logError('launch_interest.notify_failed', new Error(res.error), { productId: product.id }, 'warn');
  } catch (err) {
    logError('launch_interest.notify_failed', err, { productId: product.id }, 'warn');
  }
  return 'saved';
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** El correo al operador. Pura, para poder testearla: el nombre lo escribe un
 *  desconocido y va dentro de un HTML. */
export function renderLaunchInterest(
  productName: string,
  who: Pick<LaunchInterestInput, 'name' | 'email' | 'businessName'>,
): { subject: string; text: string; html: string } {
  const quien = who.businessName ? `${who.name} (${who.businessName})` : who.name;
  const panel = `${portalBaseUrl()}/admin/portal/settings/launch`;
  // Sin saltos de línea en el asunto, vengan de donde vengan.
  const subject = `Quiere que le avisemos: ${productName}`.replace(/[\r\n]+/g, ' ');
  const linea = `${quien} · ${who.email} quiere saber cuándo se puede contratar ${productName}.`;
  return {
    subject,
    text: `${linea}\n\nLa lista entera: ${panel}`,
    html: `<p>${escapeHtml(linea)}</p><p><a href="${panel}">Ver la lista entera</a></p>`,
  };
}
