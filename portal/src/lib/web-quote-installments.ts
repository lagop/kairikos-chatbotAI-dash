// =============================================================================
// 17/12/2026 — los pagos de un presupuesto de web.
//
// Decisión del propietario (20/11/2026): Web Premium se cobra por
// transferencia a su cuenta en tres pagos — 50 % al firmar, 25 % al aprobar
// el diseño y 25 % antes de publicar —, y el reparto se puede cambiar en cada
// presupuesto (50/50, o un solo pago). Cada pago tiene su propia factura de
// Stripe; el operador marca cada transferencia recibida con «mark-paid».
//
// Sin 'server-only' a propósito: el editor del operador (componente de
// cliente) usa estas mismas funciones para la vista previa de los importes,
// así que lo que ve al guardar es exactamente lo que se facturará.
// =============================================================================

export const DEFAULT_INSTALLMENT_PERCENTS: readonly number[] = [50, 25, 25];
export const MAX_INSTALLMENTS = 4;

/** 1 a 4 enteros, cada uno de 1 a 100, que suman exactamente 100. */
export function validateInstallmentPercents(percents: unknown): percents is number[] {
  if (!Array.isArray(percents)) return false;
  if (percents.length < 1 || percents.length > MAX_INSTALLMENTS) return false;
  if (!percents.every((p) => Number.isInteger(p) && p >= 1 && p <= 100)) return false;
  return percents.reduce((sum: number, p: number) => sum + p, 0) === 100;
}

/** «50/25/25», «50 / 50», «100», «50,25,25»… → [50, 25, 25]. Null si no es
 *  una lista de números (la validez del reparto la decide validateInstallmentPercents). */
export function parseInstallmentPercents(text: string): number[] | null {
  const parts = text
    .split(/[\s/,;+]+/)
    .map((p) => p.trim().replace(/%$/, ''))
    .filter((p) => p !== '');
  if (parts.length === 0) return null;
  if (!parts.every((p) => /^\d+$/.test(p))) return null;
  return parts.map((p) => Number(p));
}

export function formatInstallmentPercents(percents: readonly number[]): string {
  return percents.join('/');
}

export interface InstallmentSource {
  amountCents: number;
  depositCents: number | null;
  installmentPercents: readonly number[] | null | undefined;
}

/**
 * Los importes de cada pago, en céntimos. Siempre suman amountCents.
 * - Con porcentajes: cada pago es el suelo de su parte y el último se lleva
 *   el resto, para que el redondeo nunca cobre un céntimo de más ni de menos.
 * - Sin porcentajes (presupuestos anteriores al 17/12/2026): el adelanto
 *   antiguo y el saldo, o un solo pago.
 */
export function resolveInstallments(quote: InstallmentSource): number[] {
  const percents = quote.installmentPercents ?? [];
  if (percents.length > 0) {
    const cents = percents.map((p) => Math.floor((quote.amountCents * p) / 100));
    const allButLast = cents.slice(0, -1).reduce((sum, c) => sum + c, 0);
    cents[cents.length - 1] = quote.amountCents - allButLast;
    return cents;
  }
  // Comparación laxa: un select() que olvidara la columna (undefined) se
  // trata como «sin adelanto», no como un adelanto con un importe basura.
  if (quote.depositCents != null) {
    return [quote.depositCents, quote.amountCents - quote.depositCents];
  }
  return [quote.amountCents];
}

/** Los porcentajes de cada pago. Para un adelanto antiguo se calculan
 *  redondeados, solo para enseñarlos: los importes salen de resolveInstallments. */
export function resolveInstallmentPercents(quote: InstallmentSource): number[] {
  const percents = quote.installmentPercents ?? [];
  if (percents.length > 0) return [...percents];
  const cents = resolveInstallments(quote);
  if (cents.length === 1 || quote.amountCents <= 0) return cents.map(() => Math.round(100 / cents.length));
  const first = Math.round((cents[0] * 100) / quote.amountCents);
  return [first, 100 - first];
}

/**
 * Null si el reparto se puede facturar; 'invalid_installments' si no.
 * Con más de un pago, todos tienen que ser de al menos un céntimo: Stripe no
 * emite una factura de 0 € con sentido, y un presupuesto de 1 céntimo en tres
 * pagos daría dos de 0. Un pago único conserva lo de siempre (importe ≥ 0).
 */
export function installmentsError(amountCents: number, percents: readonly number[]): 'invalid_installments' | null {
  if (!validateInstallmentPercents([...percents])) return 'invalid_installments';
  if (percents.length > 1) {
    const cents = resolveInstallments({ amountCents, depositCents: null, installmentPercents: percents });
    if (cents.some((c) => c <= 0)) return 'invalid_installments';
  }
  return null;
}

/** Cuándo se paga cada uno (índice desde 1). '' si el reparto no tiene un
 *  calendario fijo (4 pagos): se nombran solo con «Pago i de n». */
export function installmentHint(index: number, count: number): string {
  if (count === 1) return 'al aceptar';
  if (count === 2) return index === 1 ? 'al firmar' : index === 2 ? 'antes de publicar' : '';
  if (count === 3) {
    return index === 1 ? 'al firmar' : index === 2 ? 'al aprobar el diseño' : index === 3 ? 'antes de publicar' : '';
  }
  return '';
}

export function installmentLabel(index: number, count: number): string {
  return count === 1 ? 'Pago único' : `Pago ${index} de ${count}`;
}

export type InstallmentInvoiceRole = 'full' | 'deposit' | 'installment' | 'final';

/** El papel de la factura de cada pago (metadata kairikos_invoice_role). El
 *  webhook de invoice.paid decide con él si activa la web (full/final) o solo
 *  apunta el pago (deposit/installment). */
export function invoiceRoleFor(index: number, count: number): InstallmentInvoiceRole {
  if (count === 1) return 'full';
  if (index === 1) return 'deposit';
  if (index === count) return 'final';
  return 'installment';
}

/** El pago que toca facturar después de los ya cobrados. max(1, …) porque un
 *  presupuesto con adelanto anterior a la migración podía tener 0 pagos
 *  anotados estando ya en deposit_paid. */
export function nextInstallmentIndex(installmentsPaid: number): number {
  return Math.max(1, installmentsPaid) + 1;
}

/** El pago cuya factura está abierta en este estado, o null si no hay ninguna. */
export function openInstallmentIndex(status: string, installmentsPaid: number): number | null {
  if (status === 'invoiced' || status === 'invoiced_deposit') return 1;
  if (status === 'invoiced_final') return nextInstallmentIndex(installmentsPaid);
  return null;
}

/** Los pagos ya recibidos según el estado (para enseñarlo, no para decidir). */
export function paidInstallmentsFor(status: string, installmentsPaid: number, count: number): number {
  if (status === 'paid') return count;
  if (status === 'deposit_paid' || status === 'invoiced_final') return Math.max(1, installmentsPaid);
  return 0;
}

function formatMoney(cents: number, currency: string): string {
  return new Intl.NumberFormat('es-ES', { style: 'currency', currency }).format(cents / 100);
}

/** «Pagos por transferencia: 50 % al firmar (1.425,00 €), 25 % al aprobar el
 *  diseño (712,50 €) y 25 % antes de publicar (712,50 €).» */
export function paymentScheduleLine(quote: InstallmentSource & { currency: string }): string {
  const cents = resolveInstallments(quote);
  if (cents.length === 1) return 'Un solo pago por transferencia al aceptar.';
  const percents = resolveInstallmentPercents(quote);
  const parts = cents.map((c, i) => {
    const hint = installmentHint(i + 1, cents.length);
    return `${percents[i]} %${hint ? ` ${hint}` : ''} (${formatMoney(c, quote.currency)})`;
  });
  const joined = parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', ')} y ${parts[parts.length - 1]}`;
  return `Pagos por transferencia: ${joined}.`;
}

const BASE_STATUS_LABEL: Record<string, string> = {
  draft: 'Borrador',
  sent: 'Enviado al cliente',
  accepted: 'Aceptado por el cliente',
  invoiced: 'Facturado',
  paid: 'Pagado',
  cancelled: 'Cancelado',
};

/** La etiqueta del estado para el operador, con el pago en el que va
 *  («Pago 2 de 3 facturado», «Pago 1 de 3 recibido»). */
export function webQuoteStatusLabel(status: string, installmentsPaid: number, count: number): string {
  if (status === 'invoiced_deposit') return `Pago 1 de ${count} facturado`;
  if (status === 'deposit_paid') return `Pago ${Math.max(1, installmentsPaid)} de ${count} recibido`;
  if (status === 'invoiced_final') return `Pago ${nextInstallmentIndex(installmentsPaid)} de ${count} facturado`;
  return BASE_STATUS_LABEL[status] ?? status;
}
