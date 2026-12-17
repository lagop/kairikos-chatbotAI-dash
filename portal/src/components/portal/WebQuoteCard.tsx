'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { maintenanceLine } from '@/lib/custom-care-rules';
import {
  installmentHint,
  installmentLabel,
  nextInstallmentIndex,
  openInstallmentIndex,
  resolveInstallmentPercents,
  resolveInstallments,
} from '@/lib/web-quote-installments';

export interface ClientWebQuoteData {
  status: string;
  amountCents: number;
  // WebQuote v2 — adelanto en euros de los presupuestos anteriores al
  // 17/12/2026. Los nuevos usan installmentPercents.
  depositCents: number | null;
  /** 17/12/2026 — reparto en pagos por transferencia (vacío = el de antes). */
  installmentPercents: number[];
  installmentsPaid: number;
  currency: string;
  description: string;
  /** 11/11/2026 — cuota de mantenimiento; null = sin mantenimiento. */
  monthlyCents: number | null;
  monthlyStartsAfterMonths: number;
}

export interface ClientWebQuoteInvoiceData {
  hostInvoiceUrl: string | null;
  /** 17/12/2026 — el PDF y el número (el concepto de la transferencia). */
  invoicePdfUrl: string | null;
  number: string | null;
}

/** La cuenta a la que se transfiere, con el IBAN ya en grupos de 4. */
export interface ClientWebTransferData {
  holder: string;
  iban: string;
}

// =============================================================================
// WebQuote Fase 4 — client-facing status card for /portal/web, rendered
// above the (unchanged) WebBrief form/summary whenever
// ClientProduct('web').status === 'quote_pending'. Mirrors the
// operator's WebQuoteEditor state machine but read-only except for the
// single "Aceptar presupuesto" action available in 'sent'.
// =============================================================================

const ERROR_LABEL: Record<string, string> = {
  not_sent: 'Este presupuesto ya no está disponible para aceptar — actualiza la página.',
  web_quote_not_found: 'No se encontró el presupuesto — actualiza la página.',
  service_unavailable: 'No disponible en este momento — contacta con soporte.',
};

function formatPrice(cents: number, currency: string): string {
  return new Intl.NumberFormat('es-ES', { style: 'currency', currency }).format(cents / 100);
}

// 17/12/2026 — Web Premium se paga por transferencia (decisión del
// 20/11/2026): la tarjeta ya no ofrece «Pagar factura» con tarjeta ni remite
// a soporte para transferir; da los datos de la transferencia y el concepto,
// y enlaza el PDF de la factura.
function InvoicedAmount({
  amountCents,
  currency,
  description,
  label,
  invoice,
  transfer,
}: {
  amountCents: number;
  currency: string;
  description: string;
  label: string | null;
  invoice: ClientWebQuoteInvoiceData | null;
  transfer: ClientWebTransferData | null;
}) {
  const invoiceUrl = invoice?.invoicePdfUrl ?? invoice?.hostInvoiceUrl ?? null;
  return (
    <>
      <p className="text-2xl font-semibold">
        {label ? <span className="mr-2 text-sm font-normal text-kairikos-muted">{label}:</span> : null}
        {formatPrice(amountCents, currency)}
      </p>
      <p className="text-sm text-kairikos-text">{description}</p>
      {transfer ? (
        <div className="space-y-1 rounded-lg border border-kairikos-border bg-kairikos-surface2 p-3 text-sm" data-testid="web-quote-card-transfer">
          <p className="font-semibold">Págala por transferencia</p>
          <p>
            <span className="text-kairikos-muted">Titular:</span> {transfer.holder}
          </p>
          <p>
            <span className="text-kairikos-muted">IBAN:</span> <span className="font-mono">{transfer.iban}</span>
          </p>
          <p>
            <span className="text-kairikos-muted">Importe:</span> {formatPrice(amountCents, currency)}
          </p>
          <p>
            <span className="text-kairikos-muted">Concepto:</span> {invoice?.number ?? 'el número de la factura'}
          </p>
        </div>
      ) : (
        <p className="text-sm text-kairikos-muted">Te hemos enviado por correo los datos para pagarla por transferencia.</p>
      )}
      {invoiceUrl ? (
        <a href={invoiceUrl} target="_blank" rel="noreferrer" className="btn-ghost inline-block" data-testid="web-quote-card-invoice-link">
          Ver factura (PDF) →
        </a>
      ) : null}
      <p className="text-xs text-kairikos-muted">
        Cuando recibamos la transferencia, la verás aquí como pagada. ¿Alguna duda?{' '}
        <a href="/portal/support" className="underline hover:text-kairikos-text">
          Escríbenos
        </a>
        .
      </p>
    </>
  );
}

export function WebQuoteCard({
  clientProductId,
  webQuote,
  invoice,
  transfer,
}: {
  clientProductId: string;
  webQuote: ClientWebQuoteData | null;
  invoice: ClientWebQuoteInvoiceData | null;
  transfer: ClientWebTransferData | null;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function accept() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/portal/web-quote/accept', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clientProductId }),
      });
      if (!res.ok) {
        const detail = await res.json().catch(() => null);
        setError(ERROR_LABEL[detail?.error] ?? 'No se pudo aceptar el presupuesto.');
        setBusy(false);
        return;
      }
      router.refresh();
    } catch (err) {
      setError(`Error de red: ${err instanceof Error ? err.message : 'desconocido'}`);
      setBusy(false);
    }
  }

  const status = webQuote && webQuote.status !== 'cancelled' ? webQuote.status : 'waiting';
  const installments = webQuote ? resolveInstallments(webQuote) : [];
  const percents = webQuote ? resolveInstallmentPercents(webQuote) : [];
  const count = installments.length;
  const openIndex = webQuote ? openInstallmentIndex(status, webQuote.installmentsPaid) : null;
  const openLabel =
    openIndex && count > 1
      ? [installmentLabel(openIndex, count), installmentHint(openIndex, count)].filter(Boolean).join(', ')
      : null;
  const nextIndex = webQuote ? nextInstallmentIndex(webQuote.installmentsPaid) : 0;
  const nextHint = installmentHint(nextIndex, count);

  return (
    <section className="card space-y-3" aria-label="Estado del presupuesto" data-testid="web-quote-card" data-status={status}>
      <h2 className="text-lg font-semibold">Presupuesto</h2>

      {status === 'waiting' || status === 'draft' ? (
        <p className="text-sm text-kairikos-muted" data-testid="web-quote-card-waiting">
          Estamos preparando tu presupuesto a medida — te avisaremos aquí en cuanto esté listo.
        </p>
      ) : null}

      {status === 'sent' && webQuote ? (
        <>
          <p className="text-2xl font-semibold">{formatPrice(webQuote.amountCents, webQuote.currency)}</p>
          <p className="text-sm text-kairikos-text">{webQuote.description}</p>
          <div className="text-sm text-kairikos-text" data-testid="web-quote-card-schedule">
            {count === 1 ? (
              <p>Un solo pago por transferencia al aceptar.</p>
            ) : (
              <>
                <p>Se paga por transferencia, en {count} pagos:</p>
                <ul className="mt-1 list-disc pl-5">
                  {installments.map((cents, i) => {
                    const hint = installmentHint(i + 1, count);
                    return (
                      <li key={i}>
                        {percents[i]} %{hint ? ` ${hint}` : ''}: {formatPrice(cents, webQuote.currency)}
                      </li>
                    );
                  })}
                </ul>
              </>
            )}
          </div>
          <p className="text-sm text-kairikos-text" data-testid="web-quote-card-maintenance">
            {maintenanceLine(webQuote.monthlyCents, webQuote.monthlyStartsAfterMonths, webQuote.currency)}
          </p>
          {error ? (
            <p className="text-sm text-kairikos-danger" data-testid="web-quote-card-error">
              {error}
            </p>
          ) : null}
          <button
            type="button"
            className="btn-primary"
            onClick={accept}
            disabled={busy}
            data-testid="web-quote-card-accept"
          >
            {busy ? 'Aceptando…' : 'Aceptar presupuesto'}
          </button>
        </>
      ) : null}

      {status === 'accepted' ? (
        <p className="text-sm text-kairikos-muted" data-testid="web-quote-card-accepted">
          Presupuesto aceptado — estamos preparando tu factura.
        </p>
      ) : null}

      {openIndex && webQuote && installments[openIndex - 1] !== undefined ? (
        <InvoicedAmount
          amountCents={installments[openIndex - 1]}
          currency={webQuote.currency}
          description={webQuote.description}
          label={openLabel}
          invoice={invoice}
          transfer={transfer}
        />
      ) : null}

      {status === 'deposit_paid' && webQuote ? (
        <p className="text-sm text-kairikos-muted" data-testid="web-quote-card-deposit-paid">
          {installmentLabel(Math.max(1, webQuote.installmentsPaid), count)} recibido. Te enviaremos la factura del
          siguiente pago{nextHint ? ` ${nextHint}` : ''}.
        </p>
      ) : null}

      {status === 'paid' ? (
        <p className="text-sm text-kairikos-muted" data-testid="web-quote-card-paid">
          Pago recibido — estamos activando tu cuenta.
        </p>
      ) : null}
    </section>
  );
}
