import type { Metadata } from 'next';
import { WebCareCard } from '@/components/portal/WebCareCard';
import { WebResultsCard } from '@/components/portal/WebResultsCard';
import { getWebCareState } from '@/lib/web-care';
import { loadWebResultsPanel } from '@/lib/web-results-report';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { prisma, isDatabaseConfigured } from '@/lib/prisma';
import { requirePortalSession } from '@/lib/session';
import { resolveClientFromSession } from '@/lib/portal-session';
import { WEB_ACCESSIBLE_STATUSES } from '@/lib/client-product-access';
import { resolveWebQuoteContext } from '@/lib/web-quotes';
import { PageHeading } from '@/components/portal/PageHeading';
import { WebBriefForm, type WebBriefFormValues } from '@/components/portal/WebBriefForm';
import {
  WebQuoteCard,
  type ClientWebQuoteData,
  type ClientWebQuoteInvoiceData,
  type ClientWebTransferData,
} from '@/components/portal/WebQuoteCard';
import { formatIban, getWebTransferDetails } from '@/lib/web-transfer';
import { WebDeliveryCard } from '@/components/portal/WebDeliveryCard';
import { WebsiteEditorCard, type WebsiteEditorData } from '@/components/portal/WebsiteEditorCard';
import { SiteContentEditor } from '@/components/portal/SiteContentEditor';
import { loadSiteEditorData } from '@/lib/site-editor-data';
import { buildDeliveryProgress, hasDeliveryTracking, type DeliveryProgress } from '@/lib/web-delivery';
import { GOAL_LABELS, CONTENT_PROVIDED_BY_LABELS, type GOAL_OPTIONS, type CONTENT_PROVIDED_BY_OPTIONS } from '@/lib/web-brief-schema';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Plataforma web profesional',
  robots: { index: false, follow: false },
};

// =============================================================================
// WP-XX — one project's detail page: brief + quote status + accept flow.
// Moved out of /portal/web (now a 0/1/N resolver — see that file) so a
// client with multiple 'web' projects (see ClientProduct's schema
// comment) gets a real, bookmarkable URL per project instead of all of
// them fighting over a single /portal/web.
// =============================================================================

function jsonToStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

export default async function PortalWebProjectPage(
  props: {
    params: Promise<{ clientProductId: string }>;
    searchParams: Promise<{ edit?: string; checkout?: string }>;
  }
) {
  const searchParams = await props.searchParams;
  const params = await props.params;
  await requirePortalSession();
  const resolved = await resolveClientFromSession();
  if (!resolved) {
    redirect(`/portal/login?next=/portal/web/${params.clientProductId}`);
  }
  if (!isDatabaseConfigured || resolved.source !== 'database') {
    notFound();
  }

  const webClientProduct = await prisma.clientProduct.findFirst({
    where: { id: params.clientProductId, clientId: resolved.clientId, product: { code: 'web' } },
    select: { id: true, status: true, clientSiteId: true },
  });
  if (!webClientProduct || !WEB_ACCESSIBLE_STATUSES.includes(webClientProduct.status)) {
    notFound();
  }

  // Cuidado de la web (01/10/2026): solo con la web ya pagada.
  const care =
    webClientProduct.status === 'active'
      ? await getWebCareState(prisma, resolved.clientId, webClientProduct.clientSiteId)
      : null;

  // Informe mensual de resultados (28/11/2026): lo que produjo la web, con
  // el mismo cálculo que el correo del día 1. Solo con la web ya activa.
  const results =
    webClientProduct.status === 'active'
      ? await loadWebResultsPanel(prisma, { clientId: resolved.clientId, clientSiteId: webClientProduct.clientSiteId })
      : null;
  const resultsCard = results ? <WebResultsCard {...results} /> : null;

  // WebQuote Fase 4 — while the 'web' ClientProduct is still in
  // 'quote_pending' (pre-payment), show the quote status above the
  // brief. Once it flips to 'active', this stays null and the page
  // behaves exactly as before.
  let isQuotePending = false;
  let webQuote: ClientWebQuoteData | null = null;
  let webQuoteInvoice: ClientWebQuoteInvoiceData | null = null;
  let webTransfer: ClientWebTransferData | null = null;
  let delivery: {
    progress: DeliveryProgress;
    previewUrl: string | null;
    deliveredAt: string | null;
    deliveryAcceptedAt: string | null;
  } | null = null;
  const context = await resolveWebQuoteContext(prisma, webClientProduct.id);

  // Fase 3 — el seguimiento de la entrega. Va FUERA del bloque de
  // 'quote_pending' a propósito: eso es el estado PREVIO al pago, y la
  // entrega solo existe después. Estuvo dentro y por eso no se veía nunca.
  if (context?.webQuote && hasDeliveryTracking(context.webQuote.status)) {
    const rows = await prisma.webProjectMilestone.findMany({
      where: { webQuoteId: context.webQuote.id },
      select: { key: true, status: true, startedAt: true, completedAt: true, note: true },
    });
    delivery = {
      progress: buildDeliveryProgress(rows),
      previewUrl: context.webQuote.previewUrl,
      deliveredAt: context.webQuote.deliveredAt?.toISOString() ?? null,
      deliveryAcceptedAt: context.webQuote.deliveryAcceptedAt?.toISOString() ?? null,
    };
  }
  if (context?.clientProduct.status === 'quote_pending') {
    isQuotePending = true;
    webQuote = context.webQuote
      ? {
          status: context.webQuote.status,
          amountCents: context.webQuote.amountCents,
          depositCents: context.webQuote.depositCents,
          installmentPercents: context.webQuote.installmentPercents,
          installmentsPaid: context.webQuote.installmentsPaid,
          currency: context.webQuote.currency,
          description: context.webQuote.description,
          monthlyCents: context.webQuote.monthlyCents,
          monthlyStartsAfterMonths: context.webQuote.monthlyStartsAfterMonths,
        }
      : null;
    if (
      context.webQuote &&
      ['invoiced', 'invoiced_deposit', 'invoiced_final', 'paid'].includes(context.webQuote.status)
    ) {
      const invoiceRow = await prisma.invoice.findFirst({
        where: { clientProductId: context.clientProduct.id },
        orderBy: { createdAt: 'desc' },
        select: { hostInvoiceUrl: true, invoicePdfUrl: true, number: true },
      });
      webQuoteInvoice = invoiceRow
        ? { hostInvoiceUrl: invoiceRow.hostInvoiceUrl, invoicePdfUrl: invoiceRow.invoicePdfUrl, number: invoiceRow.number }
        : null;
      // 17/12/2026 — Web Premium se paga por transferencia: la tarjeta da
      // la cuenta y el concepto junto a la factura abierta.
      const transfer = await getWebTransferDetails(prisma);
      webTransfer = transfer ? { holder: transfer.holder, iban: formatIban(transfer.iban) } : null;
    }

  }

  const brief = await prisma.webBrief.findUnique({ where: { clientProductId: webClientProduct.id } });
  // Producto Web, Fase 1 — su web, cuando ya existe. Null mientras el
  // proyecto está en brief o presupuesto: no hay nada que editar todavía.
  const siteRow = await prisma.clientWebsite.findUnique({
    where: { clientProductId: webClientProduct.id },
  });
  const website: WebsiteEditorData | null = siteRow
    ? {
        clientProductId: webClientProduct.id,
        status: siteRow.status,
        lastPublishedAt: siteRow.lastPublishedAt?.toISOString() ?? null,
        phone: siteRow.phone,
        address: siteRow.address,
        city: siteRow.city,
        copy: siteRow.copy as unknown as WebsiteEditorData['copy'],
      }
    : null;

  // Webs con IA, entrega 4 (27/10/2026): con contenido v2, el editor nuevo
  // (secciones, bloques, datos de ejemplo, datos legales); si no, el de
  // siempre. Y se enseña SIEMPRE que la web exista: antes solo salía con el
  // formulario enviado, y quien compra con «La quiero» no lo rellena, así que
  // nunca habría visto su web para editarla.
  const editorData = siteRow ? await loadSiteEditorData(prisma, siteRow) : null;
  const editor =
    siteRow && editorData ? (
      <SiteContentEditor
        apiBase={`/api/portal/website/${webClientProduct.id}`}
        initialContent={editorData.content}
        phone={siteRow.phone}
        address={siteRow.address}
        status={siteRow.status}
        lastPublishedAt={siteRow.lastPublishedAt?.toISOString() ?? null}
        iconIds={editorData.iconIds}
        iconSymbols={editorData.iconSymbols}
        campos={editorData.campos}
        estilo={editorData.estilo}
        updatedAt={siteRow.updatedAt.toISOString()}
      />
    ) : website ? (
      <WebsiteEditorCard data={website} />
    ) : null;

  const wantsEdit = searchParams.edit === '1';

  if (brief?.status === 'submitted' && !wantsEdit) {
    const pages = jsonToStringArray(brief.pagesNeeded);
    const integrations = jsonToStringArray(brief.integrationsNeeded);
    return (
      <div className="space-y-6">
        <PageHeading
          eyebrow="Portal"
          title="Plataforma web profesional"
          description={`Brief enviado ${brief.submittedAt ? new Intl.DateTimeFormat('es-ES', { day: '2-digit', month: 'short', year: 'numeric' }).format(brief.submittedAt) : ''}.`}
          actions={
            <Link href={`/portal/web/${webClientProduct.id}?edit=1`} className="btn-ghost" data-testid="web-brief-edit-link">
              Editar respuestas
            </Link>
          }
        />
        {isQuotePending ? <WebQuoteCard clientProductId={webClientProduct.id} webQuote={webQuote} invoice={webQuoteInvoice} transfer={webTransfer} /> : null}
        {delivery ? (
          <WebDeliveryCard
            progress={delivery.progress}
            previewUrl={delivery.previewUrl}
            deliveredAt={delivery.deliveredAt}
            deliveryAcceptedAt={delivery.deliveryAcceptedAt}
          />
        ) : null}
        {resultsCard}
        {editor}
        {care ? (
          <WebCareCard
            webClientProductId={webClientProduct.id}
            offer={care.offer}
            contract={care.contract}
            customOffer={care.customOffer}
            checkoutReturn={searchParams.checkout ?? null}
          />
        ) : null}
        <div className="card space-y-4" data-testid="web-brief-summary">
          <SummaryRow label="Negocio" value={brief.businessName} />
          <SummaryRow label="Sector" value={brief.vertical} />
          <SummaryRow
            label="Objetivo"
            value={brief.goal ? (GOAL_LABELS[brief.goal as (typeof GOAL_OPTIONS)[number]] ?? brief.goal) : null}
          />
          <SummaryRow label="Público objetivo" value={brief.targetAudience} />
          <SummaryRow
            label="Marca existente"
            value={brief.hasExistingBrand === null ? null : brief.hasExistingBrand ? 'Sí' : 'No'}
          />
          <SummaryRow label="Notas de marca" value={brief.brandAssetsNote} />
          <SummaryRow label="Páginas" value={pages.length > 0 ? pages.join(', ') : null} />
          <SummaryRow label="Otras páginas" value={brief.otherPagesNote} />
          <SummaryRow
            label="Textos"
            value={
              brief.contentProvidedBy
                ? (CONTENT_PROVIDED_BY_LABELS[brief.contentProvidedBy as (typeof CONTENT_PROVIDED_BY_OPTIONS)[number]] ?? brief.contentProvidedBy)
                : null
            }
          />
          <SummaryRow label="Dominio deseado" value={brief.desiredDomain} />
          <SummaryRow label="Referencias" value={brief.referenceWebsites} />
          <SummaryRow label="Integraciones" value={integrations.length > 0 ? integrations.join(', ') : null} />
          <SummaryRow label="Otras integraciones" value={brief.otherIntegrationsNote} />
          <SummaryRow label="Notas adicionales" value={brief.additionalNotes} />
        </div>
        <p className="text-sm text-kairikos-muted">
          ¿Necesitas cambiar algo que no está en este formulario?{' '}
          <Link href="/portal/support" className="underline hover:text-kairikos-text">
            Escríbenos a soporte
          </Link>
          .
        </p>
      </div>
    );
  }

  const initial: Partial<WebBriefFormValues> | null = brief
    ? {
        businessName: brief.businessName ?? '',
        vertical: brief.vertical ?? '',
        goal: brief.goal ?? '',
        targetAudience: brief.targetAudience ?? '',
        hasExistingBrand: brief.hasExistingBrand,
        brandAssetsNote: brief.brandAssetsNote ?? '',
        pagesNeeded: jsonToStringArray(brief.pagesNeeded),
        otherPagesNote: brief.otherPagesNote ?? '',
        contentProvidedBy: brief.contentProvidedBy ?? '',
        desiredDomain: brief.desiredDomain ?? '',
        referenceWebsites: brief.referenceWebsites ?? '',
        integrationsNeeded: jsonToStringArray(brief.integrationsNeeded),
        otherIntegrationsNote: brief.otherIntegrationsNote ?? '',
        additionalNotes: brief.additionalNotes ?? '',
      }
    : null;

  return (
    <div className="space-y-6">
      <PageHeading
        eyebrow="Portal"
        title="Plataforma web profesional"
        description={
          editor
            ? 'Tu web ya está hecha: edítala aquí. Si quieres que la rediseñemos, cuéntanos más abajo cómo es tu negocio.'
            : 'Cuéntanos sobre tu negocio para que empecemos a diseñar tu sitio.'
        }
      />
      {isQuotePending ? <WebQuoteCard clientProductId={webClientProduct.id} webQuote={webQuote} invoice={webQuoteInvoice} transfer={webTransfer} /> : null}
      {resultsCard}
      {editor}
      {editor ? <h2 className="pt-4 text-lg font-semibold">Para orientar el diseño (opcional)</h2> : null}
      <WebBriefForm clientProductId={webClientProduct.id} initial={initial} />
    </div>
  );
}

function SummaryRow({ label, value }: { label: string; value: string | null }) {
  if (!value) return null;
  return (
    <div>
      <p className="text-xs font-semibold uppercase tracking-wider text-kairikos-muted">{label}</p>
      <p className="mt-1 whitespace-pre-wrap text-sm">{value}</p>
    </div>
  );
}
