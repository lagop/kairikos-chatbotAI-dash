import type { Metadata } from 'next';
import { UsageMeterCard } from '@/components/portal/UsageMeterCard';
import { getUsagePackOffer } from '@/lib/usage-packs';
import { USAGE_PACKS } from '@/lib/usage-pack-catalog';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { prisma, isDatabaseConfigured } from '@/lib/prisma';
import { requirePortalSession } from '@/lib/session';
import { resolveClientFromSession } from '@/lib/portal-session';
import {
  hasLeadsInboxAccess,
  parseLeadStatusFilter,
  parseLeadSort,
  LEAD_STATUS_FILTERS,
  type LeadStatusFilter,
  type LeadSortOption,
} from '@/lib/leads';
import { hasLeadsProduct } from '@/lib/lead-entitlement';
import { isProductContracted } from '@/lib/client-product-access';
import { PageHeading } from '@/components/portal/PageHeading';
import { EmptyState } from '@/components/portal/EmptyState';
import { ProductPitch } from '@/components/portal/ProductPitch';
import { SelfServeProductCard, type SelfServeTierOption } from '@/components/portal/SelfServeProductCard';
import { LeadStatusControls } from '@/components/portal/LeadStatusControls';
import { RefreshFromGoogleButton } from '@/components/portal/RefreshFromGoogleButton';
import { suggestedOutreachMessage, whatsappLink, mailtoLink } from '@/lib/lead-contact-links';
import { ProspectingProfileCard } from '@/components/portal/ProspectingProfileCard';
import { PROSPECTING_CONSENT_VERSION } from '@/lib/prospecting-contact';
import { nombreRemitente } from '@/lib/prospecting-presentacion';
import { ProspectingMetricsCard } from '@/components/portal/ProspectingMetricsCard';
import { loadProspectingMetrics } from '@/lib/prospecting-metrics';
import { LeadExportCard, type LeadWebhookState } from '@/components/portal/LeadExportCard';
import { LeadsQualificationCard } from '@/components/portal/LeadsQualificationCard';
import { suggestLeadQualificationFields } from '@/lib/cross-product-prefill';
import { decryptLeadWebhook } from '@/lib/lead-webhook-crypto';
import { readText } from '@/lib/personal-text-crypto';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Captación con IA',
  robots: { index: false, follow: false },
};

// =============================================================================
// Real, standalone content page for the 'leads' product ("Sistema IA de
// captación" in the catalog, "Captación con IA" in the portal nav — see
// portal-nav.ts). A real folder (not the generic /portal/[product]
// catch-all), same reasoning as /portal/web: this product now has real
// content (a descriptive pitch + a working purchase CTA) worth its own
// route, per the catch-all's own comment about when a product graduates
// out of it. No entry needed in that page's CANONICAL_HREF map — the
// folder name already matches the product code.
//
// Unlike 'web' (custom-quoted), 'leads' is sold at a fixed price via the
// same self-serve Stripe checkout used on /portal/productos — this page
// reuses SelfServeProductCard rather than inventing a second purchase
// flow.
// =============================================================================

function tierLabel(tier: string): string {
  return tier === 'standard' ? 'Estándar' : tier.charAt(0).toUpperCase() + tier.slice(1);
}

export default async function PortalLeadsPage(
  props: {
    searchParams?: Promise<{ estado?: string; orden?: string; pack?: string }>;
  }
) {
  const searchParams = await props.searchParams;
  await requirePortalSession();
  const resolved = await resolveClientFromSession();
  if (!resolved) {
    redirect('/portal/login?next=/portal/leads');
  }

  const hasInboxAccess =
    isDatabaseConfigured && resolved.source === 'database'
      ? await hasLeadsInboxAccess(prisma, resolved.clientId)
      : false;

  // RGPD (PR 5a, baja): sin el buzón contratado pero con solicitudes
  // guardadas (una baja en su plazo), el cliente puede descargarlas igual.
  const savedLeads =
    !hasInboxAccess && isDatabaseConfigured && resolved.source === 'database'
      ? await prisma.lead.count({ where: { clientId: resolved.clientId } })
      : 0;

  if (!hasInboxAccess) {
    let leadsTiers: SelfServeTierOption[] = [];
    let leadsPendingProductId: string | null = null;
    let prospectingTiers: SelfServeTierOption[] = [];
    let prospectingPendingProductId: string | null = null;
    if (isDatabaseConfigured && resolved.source === 'database') {
      const [leadsProducts, leadsPendingRow, prospectingProducts, prospectingPendingRow] = await Promise.all([
        prisma.product.findMany({
          where: { code: 'leads', isActive: true, selfServeEligible: true, launchPending: false },
          orderBy: { priceCents: 'asc' },
          select: { id: true, tier: true, priceCents: true, setupFeeCents: true, currency: true, stripeAnnualPriceId: true },
        }),
        prisma.clientProduct.findFirst({
          where: { clientId: resolved.clientId, status: 'pending_payment', product: { code: 'leads' } },
          select: { productId: true },
        }),
        // Fase A de "Prospección con IA" — mostrado como upsell aquí en
        // vez de una segunda página de venta separada. Ambos productos
        // alimentan el mismo buzón de leads (hasLeadsInboxAccess), así
        // que la puerta de entrada económica ('leads') y la de más
        // valor ('prospecting') tienen sentido en la misma pitch.
        prisma.product.findMany({
          where: { code: 'prospecting', isActive: true, selfServeEligible: true, launchPending: false },
          orderBy: { priceCents: 'asc' },
          select: { id: true, tier: true, priceCents: true, setupFeeCents: true, currency: true, stripeAnnualPriceId: true },
        }),
        prisma.clientProduct.findFirst({
          where: { clientId: resolved.clientId, status: 'pending_payment', product: { code: 'prospecting' } },
          select: { productId: true },
        }),
      ]);
      leadsTiers = leadsProducts.map((p) => ({
        productId: p.id,
        tier: p.tier,
        tierLabel: tierLabel(p.tier),
        priceCents: p.priceCents,
        setupFeeCents: p.setupFeeCents,
        currency: p.currency,
        annualAvailable: Boolean(p.stripeAnnualPriceId) && p.priceCents > 0,
      }));
      leadsPendingProductId = leadsPendingRow?.productId ?? null;
      prospectingTiers = prospectingProducts.map((p) => ({
        productId: p.id,
        tier: p.tier,
        tierLabel: tierLabel(p.tier),
        priceCents: p.priceCents,
        setupFeeCents: p.setupFeeCents,
        currency: p.currency,
        annualAvailable: Boolean(p.stripeAnnualPriceId) && p.priceCents > 0,
      }));
      prospectingPendingProductId = prospectingPendingRow?.productId ?? null;
    }

    return (
      <div className="space-y-6">
        <PageHeading
          eyebrow="Portal"
          title="Captación con IA"
          description="Un sistema de IA que prioriza tus contactos, para que tu equipo se enfoque en los que realmente van a convertir."
        />
        {savedLeads > 0 ? (
          <div className="card space-y-2" data-testid="leads-saved-export">
            <h2 className="font-semibold">Tus solicitudes guardadas</h2>
            <p className="text-sm">
              Tienes {savedLeads} {savedLeads === 1 ? 'solicitud guardada' : 'solicitudes guardadas'}. Puedes descargarlas en
              CSV aunque el servicio ya no esté activo.
            </p>
            <a href="/api/portal/leads/export" download className="btn-primary inline-block" data-testid="leads-saved-export-link">
              Descargar las solicitudes (CSV)
            </a>
          </div>
        ) : null}
        <ProductPitch
          tagline="Menos tiempo filtrando consultas a mano, más tiempo cerrando ventas."
          features={[
            'La IA analiza cada contacto entrante y lo prioriza según su probabilidad de convertirse en cliente.',
            'Tu equipo ve primero los leads que más importan, no una lista sin ordenar.',
            'Configuración incluida en el alta — no hace falta que tu equipo aprenda nada nuevo.',
          ]}
        >
          {isDatabaseConfigured && resolved.source === 'database' && leadsTiers.length > 0 ? (
            leadsPendingProductId ? (
              <SelfServeProductCard code="leads" label="Captación con IA" status="pending" productId={leadsPendingProductId} />
            ) : (
              <SelfServeProductCard code="leads" label="Captación con IA" status="available" tiers={leadsTiers} />
            )
          ) : isDatabaseConfigured && resolved.source === 'database' ? (
            <EmptyState
              title="Habla con nosotros"
              description="Todavía no se puede contratar solo desde el portal. Escríbenos y lo dejamos montado."
              action={
                <Link href="/portal/support" className="btn-primary">
                  Quiero información
                </Link>
              }
            />
          ) : (
            <EmptyState
              title="No disponible en modo demo"
              description="La contratación de productos requiere una cuenta real conectada a facturación."
            />
          )}
        </ProductPitch>

        {isDatabaseConfigured && resolved.source === 'database' && prospectingTiers.length > 0 ? (
          <ProductPitch
            tagline="¿Y si además saliéramos a buscarte clientes nuevos? Prospección con IA."
            features={[
              'Encontramos negocios reales en tu zona y de tu sector: no solo priorizamos, buscamos.',
              'Los prospectos aparecen aquí mismo, en la misma lista, junto a los que ya te escriben.',
              'Tú decides el sector y la zona desde tu propio panel, sin esperar a nadie.',
            ]}
          >
            {prospectingPendingProductId ? (
              <SelfServeProductCard code="prospecting" label="Prospección con IA" status="pending" productId={prospectingPendingProductId} />
            ) : (
              <SelfServeProductCard code="prospecting" label="Prospección con IA" status="available" tiers={prospectingTiers} />
            )}
          </ProductPitch>
        ) : null}
      </div>
    );
  }

  // Leads Fase 4 — no hay paso de "setup" real para este producto (su
  // catálogo del wizard es un emptyCatalog, y ClientProduct.onboardingState
  // nunca llega a 'live' para 'leads' — el único código que lo escribe
  // está hardcodeado a chatbot). En cuanto isProductContracted es true, el
  // panel real se muestra directamente, sin esperar ningún estado extra.
  //
  // Leads Fase 8 — estado y orden vienen de la query string, validados
  // con la misma disciplina que recall-client-view.ts: un valor
  // desconocido u hostil nunca rompe la página, cae al valor por
  // defecto (todos los estados, más recientes primero).
  const statusFilter = parseLeadStatusFilter(searchParams?.estado);
  const sort = parseLeadSort(searchParams?.orden);

  const [leadRows, hasProspecting, hasLeads, client] = await Promise.all([
    prisma.lead.findMany({
      where: { clientId: resolved.clientId, ...(statusFilter ? { status: statusFilter } : {}) },
      orderBy:
        sort === 'prioridad'
          ? [{ score: { sort: 'desc', nulls: 'last' } }, { createdAt: 'desc' }]
          : [{ createdAt: 'desc' }],
    }),
    isProductContracted(prisma, resolved.clientId, 'prospecting'),
    // Plan de precios del 01/10/2026 — incluida en Chatbot Premium.
    hasLeadsProduct(prisma, resolved.clientId),
    // Fase D — el nombre con el que el cliente se presenta en los mensajes
    // que escribe él mismo a un prospecto (ver lead-contact-links.ts).
    prisma.chatbotClient.findUnique({ where: { id: resolved.clientId }, select: { name: true, companyName: true } }),
  ]);
  const leads = leadRows.map((lead) => ({
    ...lead,
    summary: readText(lead.summary, 'Lead.summary'),
    scoreReason: readText(lead.scoreReason, 'Lead.scoreReason'),
  }));
  const businessName = client?.companyName?.trim() || client?.name?.trim() || 'nuestro negocio';

  // Fase A — the profile card only makes sense for a client who actually
  // bought 'prospecting'; a 'leads'-only client (the common case) never
  // pays for this extra query.
  const prospectingCampaign = hasProspecting
    ? await prisma.prospectingCampaign.findFirst({
        where: { clientId: resolved.clientId },
        select: {
          // Varias búsquedas desde el 29/09/2026 (ProspectingSearch).
          searches: { select: { category: true, locationQuery: true }, orderBy: { createdAt: 'asc' } },
          clientWebsite: true,
          businessDescription: true,
          idealCustomer: true,
          exclusions: true,
          presentacion: true,
          consentAcknowledgedAt: true,
          consentVersion: true,
          autoContactPausedAt: true,
        },
      })
    : null;
  // Un consentimiento de una versión anterior no deja enviar nada (ver la
  // puerta de prospecting-contact.ts), así que la tarjeta no lo recibe: si lo
  // enseñara como «activo», el cliente creería que se está escribiendo en su
  // nombre cuando no sale ni un mensaje. Vuelve a ver la vista previa y a
  // autorizar, que es justo lo que la versión nueva quiere que haga.
  const prospectingProfile = prospectingCampaign
    ? (({ consentVersion, ...resto }) => ({
        ...resto,
        consentAcknowledgedAt:
          consentVersion === PROSPECTING_CONSENT_VERSION ? resto.consentAcknowledgedAt : null,
      }))(prospectingCampaign)
    : null;

  // Fase 3.4 — mismo criterio que el perfil: solo se consulta si el cliente
  // paga por prospección. Un cliente 'leads'-only no tiene leads outbound
  // y esta agregación le saldría vacía siempre.
  const prospectingMetrics = hasProspecting ? await loadProspectingMetrics(prisma, resolved.clientId) : null;

  // Packs de uso (01/10/2026): cuántos negocios lleva este mes y cuántos le
  // quedan de packs. Consulta aparte para no mezclar el consumo con el perfil
  // que se edita en su tarjeta.
  const [prospectingUsage, prospectingPackOffer] = hasProspecting
    ? await Promise.all([
        prisma.prospectingCampaign.findFirst({
          where: { clientId: resolved.clientId },
          select: {
            clientProductId: true,
            leadsFoundThisMonth: true,
            monthlyLeadCap: true,
            usageResetAt: true,
            packLeadsRemaining: true,
          },
        }),
        getUsagePackOffer('pack_prospecting_leads'),
      ])
    : [null, null];
  const now = new Date();
  const prospectingUsedThisMonth =
    prospectingUsage &&
    prospectingUsage.usageResetAt.getUTCFullYear() === now.getUTCFullYear() &&
    prospectingUsage.usageResetAt.getUTCMonth() === now.getUTCMonth()
      ? Math.min(prospectingUsage.leadsFoundThisMonth, prospectingUsage.monthlyLeadCap)
      : 0;

  // Fase 4 — la salida hacia fuera. Quien ve el buzón puede llevárselo,
  // así que no lleva su propia comprobación de producto: llegar aquí ya
  // exige hasLeads o hasProspecting.
  const webhookRow = await prisma.leadWebhook.findUnique({
    where: { clientId: resolved.clientId },
    select: {
      urlCiphertext: true,
      urlIv: true,
      urlTag: true,
      secretCiphertext: true,
      secretIv: true,
      secretTag: true,
      enabled: true,
      lastDeliveryAt: true,
      lastDeliveryError: true,
    },
  });
  const webhook: LeadWebhookState | null = webhookRow
    ? {
        // Cifrada desde el 30/09/2026. Si no se puede descifrar, la tarjeta
        // enseña el campo vacío y el cliente la vuelve a guardar.
        url: decryptLeadWebhook(webhookRow)?.url ?? '',
        enabled: webhookRow.enabled,
        lastDeliveryAt: webhookRow.lastDeliveryAt?.toISOString() ?? null,
        lastDeliveryError: webhookRow.lastDeliveryError,
      }
    : null;

  // "Sistema IA de captación" — the qualification card only makes sense
  // for a client who bought 'leads' itself (the classifier only scores
  // inbound conversation leads, not prospecting's outbound Places finds).
  const leadsQualificationProfile = hasLeads
    ? await prisma.leadQualificationProfile.findUnique({
        where: { clientId: resolved.clientId },
        select: { perfilClienteIdeal: true, senalesDescarte: true, emailAviso: true },
      })
    : null;

  // Fase 4 — no volver a preguntar lo que ya nos dijo configurando el
  // chatbot. Solo sugiere lo que está vacío, y nunca escribe nada.
  const leadsPrefill = hasLeads
    ? await suggestLeadQualificationFields(prisma, resolved.clientId, leadsQualificationProfile)
    : [];

  return (
    <div className="space-y-6">
      <PageHeading
        eyebrow="Portal"
        title="Captación con IA"
        description="Los contactos que la IA ha priorizado para ti."
      />

      {hasLeads ? <LeadsQualificationCard profile={leadsQualificationProfile} prefill={leadsPrefill} /> : null}
      {hasProspecting ? <ProspectingProfileCard profile={prospectingProfile} businessName={nombreRemitente(client)} /> : null}
      {prospectingMetrics ? <ProspectingMetricsCard metrics={prospectingMetrics} /> : null}
      {prospectingUsage ? (
        <UsageMeterCard
          title="Negocios encontrados"
          unit="negocios"
          used={prospectingUsedThisMonth}
          cap={prospectingUsage.monthlyLeadCap}
          packRemaining={prospectingUsage.packLeadsRemaining}
          clientProductId={prospectingUsage.clientProductId}
          packReturn={searchParams?.pack ?? null}
          offer={
            prospectingPackOffer
              ? {
                  packCode: 'pack_prospecting_leads',
                  label: USAGE_PACKS.pack_prospecting_leads.label,
                  price: new Intl.NumberFormat('es-ES', {
                    style: 'currency',
                    currency: prospectingPackOffer.currency,
                    maximumFractionDigits: 0,
                  }).format(prospectingPackOffer.priceCents / 100),
                }
              : null
          }
        />
      ) : null}

      <LeadExportCard webhook={webhook} />

      <LeadsFilterBar statusFilter={statusFilter} sort={sort} />

      {leads.length === 0 ? (
        <EmptyState
          title={statusFilter ? 'Ningún lead con ese estado' : 'Sin leads todavía'}
          description={
            statusFilter
              ? 'Prueba a quitar el filtro para ver el resto de tus leads.'
              : 'En cuanto la IA detecte un contacto interesado en una conversación, aparecerá aquí.'
          }
        />
      ) : (
        <section className="space-y-3" data-testid="leads-list">
          {leads.map((lead) => (
            <LeadRow key={lead.id} lead={lead} businessName={businessName} />
          ))}
        </section>
      )}
    </div>
  );
}

const STATUS_FILTER_LABEL: Record<LeadStatusFilter, string> = {
  nuevo: 'Nuevo',
  contactado: 'Contactado',
  convertido: 'Convertido',
  descartado: 'Descartado',
};

/** Plain query-param navigation, same convention as MonthLink/PageLink
 *  in /portal/llamadas — no client component needed for a set of links
 *  that just change which page renders. */
function LeadsFilterBar({ statusFilter, sort }: { statusFilter: LeadStatusFilter | null; sort: LeadSortOption }) {
  function href(overrides: { estado?: LeadStatusFilter | null; orden?: LeadSortOption }): string {
    const params = new URLSearchParams();
    const nextStatus = 'estado' in overrides ? overrides.estado : statusFilter;
    const nextSort = overrides.orden ?? sort;
    if (nextStatus) params.set('estado', nextStatus);
    if (nextSort !== 'recientes') params.set('orden', nextSort);
    const qs = params.toString();
    return qs ? `/portal/leads?${qs}` : '/portal/leads';
  }

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
      <nav className="flex flex-wrap items-center gap-2" aria-label="Filtrar por estado" data-testid="leads-status-filter">
        <Link
          href={href({ estado: null })}
          className={statusFilter === null ? 'pill-success' : 'pill-muted'}
          data-testid="leads-filter-todos"
        >
          Todos
        </Link>
        {LEAD_STATUS_FILTERS.map((status) => (
          <Link
            key={status}
            href={href({ estado: status })}
            className={statusFilter === status ? 'pill-success' : 'pill-muted'}
            data-testid={`leads-filter-${status}`}
          >
            {STATUS_FILTER_LABEL[status]}
          </Link>
        ))}
      </nav>
      <nav className="flex items-center gap-2" aria-label="Ordenar" data-testid="leads-sort">
        <Link
          href={href({ orden: 'recientes' })}
          className={sort === 'recientes' ? 'font-semibold text-kairikos-text' : 'text-kairikos-accent2 hover:underline'}
          data-testid="leads-sort-recientes"
        >
          Más recientes
        </Link>
        <span className="text-kairikos-muted">·</span>
        <Link
          href={href({ orden: 'prioridad' })}
          className={sort === 'prioridad' ? 'font-semibold text-kairikos-text' : 'text-kairikos-accent2 hover:underline'}
          data-testid="leads-sort-prioridad"
        >
          Mayor prioridad
        </Link>
      </nav>
    </div>
  );
}

const STATUS_LABEL: Record<string, string> = {
  nuevo: 'Nuevo',
  contactado: 'Contactado',
  convertido: 'Convertido',
  descartado: 'Descartado',
};

const STATUS_PILL: Record<string, string> = {
  nuevo: 'pill-warning',
  contactado: 'pill-warning',
  convertido: 'pill-success',
  descartado: 'pill-muted',
};

const DATE_FMT = new Intl.DateTimeFormat('es-ES', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });

/**
 * Fase D — los dos botones con los que el cliente contacta a mano a un
 * prospecto que encontramos nosotros. No envían nada: abren WhatsApp o su
 * gestor de correo con el texto ya escrito, que él revisa antes de mandar.
 * Ver lead-contact-links.ts.
 */
function OutreachLinks({
  lead,
  businessName,
}: {
  lead: { contactName: string | null; contactPhone: string | null; contactEmail: string | null };
  businessName: string;
}) {
  const message = suggestedOutreachMessage({ businessName, prospectName: lead.contactName });
  const wa = whatsappLink(lead.contactPhone, message);
  const mail = mailtoLink(lead.contactEmail, { subject: businessName, body: message });
  if (!wa && !mail) {
    return (
      <p className="text-xs text-kairikos-muted" data-testid="lead-outreach-none">
        No encontramos ni teléfono ni correo en su web.
      </p>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="lead-outreach">
      {wa ? (
        <a className="btn-ghost text-sm" href={wa} target="_blank" rel="noopener noreferrer" data-testid="lead-outreach-whatsapp">
          Escribir por WhatsApp
        </a>
      ) : null}
      {mail ? (
        <a className="btn-ghost text-sm" href={mail} data-testid="lead-outreach-email">
          Escribir un correo
        </a>
      ) : null}
      <span className="text-xs text-kairikos-muted">Se abre con un texto ya escrito; lo envías tú.</span>
    </div>
  );
}

function LeadRow({
  lead,
  businessName,
}: {
  /** Cómo se presenta el cliente al escribir a un prospecto. */
  businessName: string;
  lead: {
    id: string;
    status: string;
    contactName: string | null;
    contactPhone: string | null;
    contactEmail: string | null;
    summary: string | null;
    score: number | null;
    scoreReason: string | null;
    channel: string | null;
    source: string;
    createdAt: Date;
    optedOutAt: Date | null;
    placesPurgedAt?: Date | null;
    placesUnavailable?: string | null;
    externalPlaceId?: string | null;
  };
}) {
  const contactParts = [lead.contactName, lead.contactPhone, lead.contactEmail].filter(Boolean);
  // 26/10/2026 — un prospecto que nadie tocó en 30 días pierde los datos que
  // vinieron de Google (lib/places-retention.ts): sus condiciones no dejan
  // guardarlos más. Se dice, en vez de enseñar una tarjeta en blanco.
  const emptyLabel = lead.placesPurgedAt ? 'Datos de Google caducados (más de 30 días sin contactar)' : 'Sin datos de contacto';
  const canRefresh = Boolean(lead.placesPurgedAt && lead.externalPlaceId);
  return (
    <div id={`solicitud-${lead.id}`} className="card scroll-mt-24 space-y-2" data-testid="lead-row" data-status={lead.status} data-source={lead.source}>
      {canRefresh ? (
        <div className="flex flex-wrap items-center gap-2" data-testid="lead-places-expired">
          {lead.placesUnavailable ? (
            <span className="text-sm text-kairikos-danger" data-testid="lead-places-unavailable">
              {lead.placesUnavailable === 'closed'
                ? 'En Google este negocio figura como cerrado definitivamente.'
                : 'Google ya no encuentra este negocio: su ficha cambió o se retiró.'}
            </span>
          ) : null}
          <RefreshFromGoogleButton endpoint={`/api/portal/leads/${lead.id}/actualizar-google`} />
        </div>
      ) : null}
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="text-xs uppercase tracking-wider text-kairikos-muted">
            {DATE_FMT.format(lead.createdAt)}
            {lead.channel ? ` · ${lead.channel}` : ''}
          </p>
          <h3 className="mt-1 text-base font-semibold">
            {contactParts.length > 0 ? contactParts.join(' · ') : emptyLabel}
          </h3>
        </div>
        <div className="flex items-center gap-2">
          {lead.source === 'outbound' ? (
            <span
              className="pill-muted"
              data-testid="lead-source-outbound"
              title="Lo encontramos nosotros — Prospección con IA, no te escribió."
            >
              Prospección
            </span>
          ) : null}
          {lead.score !== null ? (
            <span className="pill-muted" data-testid="lead-score" title={lead.scoreReason ?? undefined}>
              Prioridad {lead.score}
            </span>
          ) : null}
          {lead.optedOutAt ? (
            <span
              className="pill-danger"
              data-testid="lead-opted-out"
              title="Pidió que no se le contacte. No le escribimos más, ni a los otros locales con su mismo teléfono."
            >
              No quiere contacto
            </span>
          ) : null}
          <span className={STATUS_PILL[lead.status] ?? 'pill-muted'} data-testid="lead-status-pill">
            {STATUS_LABEL[lead.status] ?? lead.status}
          </span>
        </div>
      </div>
      {lead.summary ? <p className="text-sm text-kairikos-text">{lead.summary}</p> : null}
      {lead.scoreReason ? (
        <p className="text-xs italic text-kairikos-muted" data-testid="lead-score-reason">
          Por qué esta prioridad: {lead.scoreReason}
        </p>
      ) : null}
      {/* A quien se opuso no se le ofrece escribirle: el botón de WhatsApp
          con el texto ya escrito es justo lo que pidió que no pase. */}
      {lead.source === 'outbound' && !lead.optedOutAt ? <OutreachLinks lead={lead} businessName={businessName} /> : null}
      <LeadStatusControls
        leadId={lead.id}
        status={lead.status as 'nuevo' | 'contactado' | 'convertido' | 'descartado'}
        source={lead.source}
        optedOut={lead.optedOutAt !== null}
      />
    </div>
  );
}
