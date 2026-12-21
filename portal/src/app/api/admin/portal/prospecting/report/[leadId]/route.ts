import { NextResponse, type NextRequest } from 'next/server';
import { prisma, isDatabaseConfigured } from '@/lib/prisma';
import { authenticateAdminRequest } from '@/lib/operator-session';
import { captureCompetitorSnapshot } from '@/lib/prospecting-competitors';
import { refreshLeadFromPlaces } from '@/lib/places-retention';
import { buildReportModel, type MissedCallAssumptions } from '@/lib/prospecting-report';
import { renderProspectingReportHtml } from '@/lib/prospecting-report-html';
import { reportShareUrl } from '@/lib/prospecting-share';
import { publicOrigin } from '@/lib/public-origin';
import { readText } from '@/lib/personal-text-crypto';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

// =============================================================================
// A1 · GET /api/admin/portal/prospecting/report/[leadId]
//
// Devuelve el informe de un prospecto como página HTML, lista para
// enseñar en la llamada o mandar por WhatsApp.
//
// Es ruta de OPERADOR, no de cliente: hoy el que prospecta es Kairikos con
// su propia campaña, y el informe cuesta una llamada de pago a Google por
// prospecto. Abrirlo a /api/portal/* sin más lo convertiría en un botón que
// cualquier cliente puede pulsar cientos de veces sobre su lista de leads,
// y el tope mensual de la campaña no cubre este gasto: cuenta llamadas a
// Place Details, no búsquedas. Cuando el informe se ofrezca al cliente hará
// falta su propio cupo.
//
// Los tres supuestos del cálculo llegan por query string porque se ajustan
// EN la llamada, hablando con el negocio ("¿cuántas se te escapan?"). Van
// saneados en prospecting-report.ts, no aquí: la ruta es fina.
// =============================================================================

function number(param: string | null): number | undefined {
  if (param === null) return undefined;
  const n = Number(param);
  return Number.isFinite(n) ? n : undefined;
}

export async function GET(req: NextRequest, ctx: { params: Promise<{ leadId: string }> }) {
  const auth = await authenticateAdminRequest(req);
  if (!auth.ok) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  if (!isDatabaseConfigured) return NextResponse.json({ error: 'service_unavailable' }, { status: 503 });

  const found = await prisma.lead.findUnique({
    where: { id: (await ctx.params).leadId },
    select: {
      id: true,
      clientId: true,
      tenantId: true,
      externalPlaceId: true,
      contactName: true,
      contactPhone: true,
      website: true,
      summary: true,
      latitude: true,
      longitude: true,
      primaryType: true,
      searchCategory: true,
      searchLocation: true,
      placesPurgedAt: true,
    },
  });
  if (!found) return NextResponse.json({ error: 'not_found' }, { status: 404 });

  // 26/10/2026 — un prospecto purgado por caducado (lib/places-retention.ts)
  // solo conserva su place ID: se vuelve a pedir a Google antes de montar el
  // informe. Si Google no responde, el informe sale con lo que quede.
  const fresh = found.placesPurgedAt ? await refreshLeadFromPlaces(prisma, found) : null;
  const lead = fresh ? { ...found, ...fresh } : found;

  const url = new URL(req.url);
  const assumptions: Partial<MissedCallAssumptions> = {
    missedCallsPerWeek: number(url.searchParams.get('llamadas')),
    averageJobValue: number(url.searchParams.get('encargo')),
    closeRate: number(url.searchParams.get('cierre')),
  };

  const snapshot = await captureCompetitorSnapshot(
    prisma,
    {
      leadId: lead.id,
      clientId: lead.clientId,
      tenantId: lead.tenantId,
      placeId: lead.externalPlaceId,
      name: lead.contactName,
      latitude: lead.latitude,
      longitude: lead.longitude,
      primaryType: lead.primaryType,
      searchCategory: lead.searchCategory,
      searchLocation: lead.searchLocation,
    },
    { force: url.searchParams.get('refrescar') === '1' },
  );

  if (!snapshot.ok) {
    // Errores distintos, remedios distintos: sin clave de Places es
    // configuración del operador; un lead sin rubro no se arregla tocando
    // nada. Se devuelven como JSON porque quien los ve es el operador.
    const status = snapshot.error === 'not_configured' ? 503 : 422;
    return NextResponse.json({ error: snapshot.error }, { status });
  }

  const model = buildReportModel({
    subject: {
      name: lead.contactName ?? 'Este negocio',
      rating: snapshot.data.subjectRating,
      reviewCount: snapshot.data.subjectReviewCount,
      // El barrido guarda la dirección dentro de `summary` como frase
      // ("Negocio encontrado en …"); se recorta aquí en vez de cambiar lo
      // que escribe prospecting.ts, que es lo que ve el cliente en su lista.
      address: readText(lead.summary, 'Lead.summary', null)?.replace(/^Negocio encontrado en\s*/i, '').replace(/\.$/, '') ?? null,
      phone: lead.contactPhone,
      website: lead.website,
      category: lead.searchCategory,
      location: lead.searchLocation,
      // Decide el encargo medio de partida: 30 € en una peluquería, 300 € en
      // una fontanería. Ver JOB_VALUE_BY_PRIMARY_TYPE.
      primaryType: lead.primaryType,
    },
    competitors: snapshot.data.competitors,
    assumptions,
    capturedAt: snapshot.data.capturedAt,
  });

  // El enlace público lleva las mismas cifras que el operador acaba de ajustar
  // con el negocio en la llamada: /informe/[token] lee los mismos tres
  // parámetros y los sanea igual.
  let shareUrl: string | null = null;
  if (snapshot.data.shareToken) {
    const query = new URLSearchParams();
    for (const key of ['llamadas', 'encargo', 'cierre']) {
      const value = url.searchParams.get(key);
      if (value !== null && value.trim() !== '') query.set(key, value.trim());
    }
    const base = reportShareUrl(publicOrigin(req), snapshot.data.shareToken);
    const qs = query.toString();
    shareUrl = qs ? `${base}?${qs}` : base;
  }

  return new NextResponse(renderProspectingReportHtml(model, { shareUrl }), {
    status: 200,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      // Información de un negocio de terceros: ni caché compartida ni
      // buscadores. La frescura real la gobierna el TTL del snapshot.
      'cache-control': 'private, no-store',
      'x-robots-tag': 'noindex, nofollow',
    },
  });
}
