import { NextResponse, type NextRequest } from 'next/server';
import { prisma, isDatabaseConfigured } from '@/lib/prisma';
import { authenticateAdminRequest } from '@/lib/operator-session';
import { AUDIENCE_SAMPLE_PHOTO, sampleContext, sectorSamples, SITE_CONTENT_SAMPLES, type SiteContentSampleName } from '@/lib/site-content-samples';
import { renderSiteFiles, type SiteTemplatePart, type SiteTemplateSource } from '@/lib/site-template';
import type { SiteContent } from '@/lib/site-content';
import { SITE_TEMPLATE_BASE } from '@/lib/site-template-base';
import { parseTemplateStyle } from '@/lib/site-style';
import { SITE_VARIANT_SETS, withVariantSet } from '@/lib/site-section-variants';
import { conEstructura, parseTemplateStructure, templateAudience, type SiteTemplateStructure } from '@/lib/site-template-structure';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

// =============================================================================
// Webs con IA, entrega 2 (27/10/2026) — GET /api/admin/portal/site-templates/[id]/preview
//
// Una plantilla pintada con un contenido de muestra (?contenido=normal |
// exagerado | minimo). «base» es la plantilla hecha a mano.
//
// ?comprobar=1 la sirve SIN el <script> de la plantilla: es la versión que
// mide el navegador del operador. Sin JavaScript todo tiene que verse (la
// regla de las animaciones), y sin animaciones las medidas no dependen de en
// qué momento de la transición se tomen.
//
// La foto de portada es la del sector de muestra servida por el portal: la
// vista previa no se publica en ninguna parte.
//
// ?acento=%23rrggbb y ?tipografia=<pareja> la pintan con el color o la letra
// de un negocio (site-style.ts): el laboratorio mide así las muestras y las
// parejas que ofrece la plantilla, no solo su versión original.
//
// 02/11/2026 — ?estructura=1, con la estructura propia de la plantilla
// (site-template-structure.ts): la portada como sale en sus borradores. Sin
// él, todas las secciones, que es lo que mide el laboratorio: el dueño puede
// añadir cualquiera desde el editor.
// =============================================================================

export async function GET(req: NextRequest, props: { params: Promise<{ templateId: string }> }) {
  const params = await props.params;
  const auth = await authenticateAdminRequest(req);
  if (!auth.ok) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });

  let template: SiteTemplateSource = SITE_TEMPLATE_BASE;
  let foto = '/web-draft/trades.jpg';
  let sector: string | null = null;
  let estructura: SiteTemplateStructure | null = null;
  if (params.templateId !== 'base') {
    if (!isDatabaseConfigured) return NextResponse.json({ error: 'service_unavailable' }, { status: 503 });
    const row = await prisma.siteTemplate.findUnique({ where: { id: params.templateId }, select: { marco: true, secciones: true, estilo: true, estructura: true, sector: true } });
    if (!row || !row.marco) return NextResponse.json({ error: 'not_found' }, { status: 404 });
    // 28/10/2026 — con la foto de SU sector: una de belleza medida con la de
    // una obra se ve rara y no dice nada de cómo quedará.
    if (row.sector && ['beauty', 'trades', 'health', 'food', 'professional'].includes(row.sector)) foto = `/web-draft/${row.sector}.jpg`;
    // 30/10/2026 — y con el texto de su sector (sectorSamples): una de salud
    // con «Fontanería Ejemplo» no se podía juzgar.
    // 24/12/2026 — o de su oficio, si está reservada: Hogaza con el menú de un
    // restaurante no se puede juzgar.
    sector = templateAudience(row.estructura) ?? row.sector;
    foto = AUDIENCE_SAMPLE_PHOTO[sector ?? ''] ?? foto;
    template = { marco: row.marco, secciones: row.secciones as Partial<Record<SiteTemplatePart, string>>, estilo: parseTemplateStyle(row.estilo) };
    estructura = parseTemplateStructure(row.estructura);
  }

  const requested = req.nextUrl.searchParams.get('contenido') ?? 'normal';
  const sample = (requested in SITE_CONTENT_SAMPLES ? requested : 'normal') as SiteContentSampleName;
  // Las fotos de muestra son rutas del sitio publicado (assets/…); aquí no
  // existen, así que se sirve la del sector, como la portada.
  const muestra = sectorSamples(sector);
  let content = JSON.parse(JSON.stringify(muestra.samples[sample]).replaceAll('"assets/portada.jpg"', JSON.stringify(foto))) as SiteContent;
  // Entrega 5: ?pagina=blog o ?pagina=blog/entrada-1 (las comprobaciones
  // miden también la lista y el artículo). Vacío, la portada.
  const pagina = (req.nextUrl.searchParams.get('pagina') ?? '').replace(/^\/+|\/+$/g, '');
  const acento = (req.nextUrl.searchParams.get('acento') ?? '').toLowerCase();
  const tipografia = req.nextUrl.searchParams.get('tipografia') ?? '';
  content.estilo = { acento: /^#[0-9a-f]{6}$/.test(acento) ? acento : '', tipografia: /^[a-z0-9-]{1,30}$/.test(tipografia) ? tipografia : '' };
  // 30/10/2026 — ?variantes=k: el juego k de variantes de sección en todas
  // (site-section-variants.ts), como lo mide el laboratorio.
  const variantesParam = req.nextUrl.searchParams.get('variantes') ?? '';
  const variantes = /^\d{1,2}$/.test(variantesParam) ? Number(variantesParam) : -1;
  if (Number.isInteger(variantes) && variantes >= 0 && variantes < SITE_VARIANT_SETS) content = withVariantSet(content, variantes);
  if (estructura && req.nextUrl.searchParams.get('estructura') === '1') content = conEstructura(content, estructura);
  if (req.nextUrl.searchParams.get('comprobar') === '1') {
    template = { ...template, marco: template.marco.replace(/<script\b[\s\S]*?<\/script>/gi, '') };
  }

  let html: string;
  try {
    const files = renderSiteFiles(template, content, {
      ...sampleContext(sector, sample),
      fotos: { portada: foto, equipo: null, trabajo: null },
    });
    const file = files.find((f) => f.path === (pagina ? `${pagina}/index.html` : 'index.html'));
    if (!file) return NextResponse.json({ error: 'page_not_found' }, { status: 404 });
    html = file.content.toString('utf8');
  } catch (err) {
    return NextResponse.json({ error: 'render_failed', detail: err instanceof Error ? err.message : '' }, { status: 422 });
  }
  return new NextResponse(html, {
    status: 200,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'private, no-store',
      'x-robots-tag': 'noindex, nofollow',
    },
  });
}
