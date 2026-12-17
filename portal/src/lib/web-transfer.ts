import 'server-only';
import type { PrismaClient } from '@prisma/client';

// =============================================================================
// 17/12/2026 — la cuenta a la que se transfieren los pagos de las webs por
// presupuesto (decisión del 20/11/2026: Web Premium se paga por transferencia
// a la cuenta del propietario, en tres pagos).
//
// Vive en la fila singleton de WebSalesSettings, junto al tope de webs por
// autoservicio, y se cambia en /admin/portal/settings/web. Nunca en el código:
// un IBAN escrito aquí acabaría en el repositorio y en cada copia de él.
//
// Sin titular o sin IBAN no se genera ninguna factura de presupuesto
// (transfer_details_missing): una factura sin adónde pagarla deja al cliente
// escribiendo a soporte, y el pago esperando, justo cuando acaba de aceptar.
// =============================================================================

/** La fila singleton de WebSalesSettings (la reexporta web-self-serve.ts). */
export const WEB_SALES_SETTINGS_SINGLETON_ID = '00000000-0000-0000-0000-000000000003';

export interface WebTransferDetails {
  holder: string;
  /** Normalizado: mayúsculas, sin espacios. */
  iban: string;
}

export const MAX_TRANSFER_HOLDER_LENGTH = 140;

/** Mayúsculas y sin espacios (ni guiones, que algunos bancos ponen al copiar). */
export function normalizeIban(raw: string): string {
  return raw.replace(/[\s-]+/g, '').toUpperCase();
}

/**
 * ISO 13616: dos letras de país, dos dígitos de control y hasta 30
 * alfanuméricos; se mueven los cuatro primeros al final, cada letra pasa a
 * número (A=10 … Z=35) y el resultado módulo 97 tiene que dar 1. Se calcula
 * por trozos para no salirse de la precisión de un número de JavaScript.
 * Recibe el IBAN ya normalizado.
 */
export function isValidIban(iban: string): boolean {
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(iban)) return false;
  const rearranged = iban.slice(4) + iban.slice(0, 4);
  let remainder = 0;
  for (const ch of rearranged) {
    const value = ch >= 'A' && ch <= 'Z' ? String(ch.charCodeAt(0) - 55) : ch;
    for (const digit of value) {
      remainder = (remainder * 10 + Number(digit)) % 97;
    }
  }
  return remainder === 1;
}

/** «ES91 2100 0418 4502 0005 1332», como lo imprimen los bancos. */
export function formatIban(iban: string): string {
  return normalizeIban(iban).replace(/(.{4})(?=.)/g, '$1 ');
}

/** El pie de cada factura de presupuesto en Stripe: el PDF que recibe el
 *  cliente dice por sí solo adónde y con qué concepto pagar. */
export function transferInvoiceFooter(details: WebTransferDetails): string {
  return `Pago por transferencia a ${details.holder}, IBAN ${formatIban(details.iban)}. En el concepto, indica el número de esta factura.`;
}

/** Null si falta el titular o el IBAN (o la fila aún no existe). */
export async function getWebTransferDetails(prisma: PrismaClient): Promise<WebTransferDetails | null> {
  const row = await prisma.webSalesSettings.findUnique({
    where: { id: WEB_SALES_SETTINGS_SINGLETON_ID },
    select: { transferHolder: true, transferIban: true },
  });
  const holder = row?.transferHolder?.trim();
  const iban = row?.transferIban?.trim();
  if (!holder || !iban) return null;
  return { holder, iban };
}

/** Lo que enseña la página de ajustes: lo guardado, aunque esté a medias. */
export async function getWebTransferSettings(
  prisma: PrismaClient,
): Promise<{ holder: string | null; iban: string | null }> {
  const row = await prisma.webSalesSettings.findUnique({
    where: { id: WEB_SALES_SETTINGS_SINGLETON_ID },
    select: { transferHolder: true, transferIban: true },
  });
  return { holder: row?.transferHolder ?? null, iban: row?.transferIban ? formatIban(row.transferIban) : null };
}

export type UpdateWebTransferResult = { ok: true; details: WebTransferDetails } | { ok: false; error: 'invalid_holder' | 'invalid_iban' };

/** Valida y guarda. El IBAN se guarda normalizado; el titular, recortado. */
export async function updateWebTransferDetails(
  prisma: PrismaClient,
  input: { holder: string; iban: string },
  actorEmail: string | null,
): Promise<UpdateWebTransferResult> {
  const holder = input.holder.trim();
  if (!holder || holder.length > MAX_TRANSFER_HOLDER_LENGTH) return { ok: false, error: 'invalid_holder' };
  const iban = normalizeIban(input.iban);
  if (!isValidIban(iban)) return { ok: false, error: 'invalid_iban' };
  await prisma.webSalesSettings.upsert({
    where: { id: WEB_SALES_SETTINGS_SINGLETON_ID },
    create: { id: WEB_SALES_SETTINGS_SINGLETON_ID, transferHolder: holder, transferIban: iban, updatedBy: actorEmail },
    update: { transferHolder: holder, transferIban: iban, updatedBy: actorEmail },
  });
  return { ok: true, details: { holder, iban } };
}
