import type { Metadata } from 'next';
import Link from 'next/link';
import { PageHeading } from '@/components/portal/PageHeading';
import { formatPriceEUR } from '@/lib/portal-data';
import { portalProductName } from '@/lib/product-home';
import { resolveClientFromSession } from '@/lib/portal-session';
import { assertSameClient, requirePortalSession } from '@/lib/session';
import { getBillingForClient, type ClientBillingSummary } from '@/lib/stripe-billing';

export const metadata: Metadata = {
  title: 'Facturación',
  description: 'Lo que tienes contratado, tu próximo cobro y tus facturas.',
  alternates: { canonical: '/portal/billing' },
  robots: { index: false, follow: false },
};

const DATE_FMT = new Intl.DateTimeFormat('es-ES', {
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  timeZone: 'Atlantic/Canary',
});
const formatDate = (iso: string | null) => (iso ? DATE_FMT.format(new Date(iso)) : '—');

const INVOICE_STATUS: Record<string, { label: string; className: string }> = {
  paid: { label: 'Pagada', className: 'pill-success' },
  open: { label: 'Pendiente', className: 'pill-warning' },
  uncollectible: { label: 'Sin cobrar', className: 'pill-danger' },
  void: { label: 'Anulada', className: 'pill-muted' },
};

function subscriptionNote(s: ClientBillingSummary['subscriptions'][number]): string {
  if (s.status === 'past_due' || s.status === 'unpaid') return 'El último cobro ha fallado. Revisa tu tarjeta.';
  if (s.status === 'incomplete') return 'Pendiente del primer pago.';
  if (s.status === 'canceled') return 'Dada de baja.';
  if (s.cancelAtPeriodEnd) return `Se da de baja el ${formatDate(s.currentPeriodEnd)}.`;
  if (s.status === 'trialing') return `Primer cobro el ${formatDate(s.currentPeriodEnd)}.`;
  return s.currentPeriodEnd ? `Se renueva el ${formatDate(s.currentPeriodEnd)}.` : 'Activa.';
}

// Auditoría del 26/12/2026 — esta página enseñaba el plan y la cuota de
// ChatbotClient.tier, una columna de cuando solo existía el chatbot: quien tenía
// SEO y Llamadas veía «Starter» y un precio que nadie le cobraba. Ahora sale de
// lo contratado y de sus suscripciones.
export default async function BillingPage(
  props: {
    searchParams: Promise<{ client?: string }>;
  }
) {
  const searchParams = await props.searchParams;
  const session = await requirePortalSession();
  assertSameClient(session, searchParams.client ?? null);
  const resolved = await resolveClientFromSession();
  const billing = resolved?.source === 'database' ? await getBillingForClient(resolved.clientId) : null;

  const subscriptions = billing?.subscriptions ?? [];
  // Un borrador de factura es cosa nuestra: el cliente no puede hacer nada con él.
  const invoices = (billing?.recentInvoices ?? []).filter((i) => i.status !== 'draft');
  const oneTime = billing?.oneTimePurchases ?? [];
  const portalUrl = billing?.customer.portalUrl ?? null;
  const needsHelpToManage = subscriptions.some((s) => !s.managedInPortal && s.status !== 'canceled');

  return (
    <div className="space-y-6">
      <PageHeading
        eyebrow="Facturación"
        title="Lo que pagas y tus facturas"
        description="Tus servicios contratados, el próximo cobro y las facturas para descargar."
        actions={
          portalUrl ? (
            <a
              href={portalUrl}
              target="_blank"
              rel="noreferrer noopener"
              className="btn-primary"
              data-testid="stripe-portal-link"
            >
              Cambiar tarjeta o datos de pago
            </a>
          ) : null
        }
      />

      <section className="card" data-testid="invoice-info" aria-labelledby="proximo-cobro">
        <h2 id="proximo-cobro" className="text-sm text-kairikos-muted">
          Próximo cobro
        </h2>
        {billing?.upcomingInvoice ? (
          <p className="mt-1 text-lg font-semibold">
            {formatPriceEUR(billing.upcomingInvoice.amountDueCents)}{' '}
            <span className="text-sm font-normal text-kairikos-muted" data-testid="next-invoice-date">
              el {formatDate(billing.upcomingInvoice.dueAt)}
            </span>
          </p>
        ) : (
          <p className="mt-1 text-sm" data-testid="next-invoice-date">
            No tienes ningún cobro previsto.
          </p>
        )}
      </section>

      <section className="card" aria-labelledby="servicios">
        <h2 id="servicios" className="text-lg font-semibold">
          Servicios contratados
        </h2>
        {subscriptions.length === 0 && oneTime.length === 0 ? (
          <p className="mt-3 text-sm text-kairikos-muted">
            Todavía no tienes nada contratado.{' '}
            <Link className="text-kairikos-accent2 hover:underline" href="/portal/productos">
              Ver productos
            </Link>
          </p>
        ) : (
          <ul className="mt-3 divide-y divide-kairikos-border">
            {subscriptions.map((s) => (
              <li key={s.id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-3">
                <div className="min-w-0">
                  <p className="font-medium">{portalProductName(s.product.code, s.product.name)}</p>
                  <p className="text-sm text-kairikos-muted">{subscriptionNote(s)}</p>
                </div>
                <p className="font-semibold tabular-nums">
                  {formatPriceEUR(s.amountCents ?? s.product.priceCents)}
                  <span className="text-sm font-normal text-kairikos-muted">
                    {s.billingInterval === 'year' ? ' al año' : ' al mes'}
                  </span>
                </p>
              </li>
            ))}
            {oneTime.map((p) => (
              <li
                key={p.clientProductId}
                className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-3"
              >
                <div className="min-w-0">
                  <p className="font-medium">{portalProductName(p.product.code, p.product.name)}</p>
                  <p className="text-sm text-kairikos-muted">
                    {p.invoice?.status === 'paid' ? `Pagado el ${formatDate(p.invoice.paidAt)}.` : 'Sin cobro automático.'}
                  </p>
                </div>
                {p.invoice && p.invoice.amountDueCents > 0 ? (
                  <p className="font-semibold tabular-nums">
                    {formatPriceEUR(p.invoice.amountDueCents)}
                    <span className="text-sm font-normal text-kairikos-muted"> pago único</span>
                  </p>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="card" aria-labelledby="facturas">
        <h2 id="facturas" className="text-lg font-semibold">
          Facturas
        </h2>
        {invoices.length === 0 ? (
          <p className="mt-3 text-sm text-kairikos-muted">Aquí aparecerán tus facturas en cuanto se emita la primera.</p>
        ) : (
          <ul className="mt-3 divide-y divide-kairikos-border">
            {invoices.map((i) => {
              const status = INVOICE_STATUS[i.status] ?? { label: i.status, className: 'pill-muted' };
              const link = i.invoicePdfUrl ?? i.hostInvoiceUrl;
              return (
                <li key={i.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3">
                  <div className="min-w-0">
                    <p className="font-medium">{formatDate(i.issuedAt)}</p>
                    {i.number ? <p className="text-sm text-kairikos-muted">Factura {i.number}</p> : null}
                  </div>
                  <div className="flex flex-wrap items-center gap-3">
                    <span className={`pill ${status.className}`}>{status.label}</span>
                    <span className="font-semibold tabular-nums">{formatPriceEUR(i.amountDueCents)}</span>
                    {i.status === 'open' && i.hostInvoiceUrl ? (
                      <a className="btn-primary" href={i.hostInvoiceUrl} target="_blank" rel="noreferrer noopener">
                        Pagar
                      </a>
                    ) : link ? (
                      <a
                        className="text-sm text-kairikos-accent2 hover:underline"
                        href={link}
                        target="_blank"
                        rel="noreferrer noopener"
                        aria-label={`Descargar la factura ${i.number ?? `del ${formatDate(i.issuedAt)}`}`}
                      >
                        Descargar
                      </a>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <p className="text-sm text-kairikos-muted">
        {needsHelpToManage
          ? 'Para cambiar la tarjeta, darte de baja o corregir tus datos de facturación, '
          : '¿Alguna duda con una factura? '}
        <Link className="text-kairikos-accent2 hover:underline" href="/portal/support">
          {needsHelpToManage ? 'escríbenos' : 'Escríbenos'}
        </Link>
        .
      </p>
    </div>
  );
}
