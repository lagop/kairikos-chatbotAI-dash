import { NextResponse, type NextRequest } from 'next/server';
import { prisma, isDatabaseConfigured } from '@/lib/prisma';
import { optOutByReviewToken } from '@/lib/review-request-campaign';
import { InMemoryRateLimiter } from '@/lib/operator-crypto';
import { clientIpFromHeaders } from '@/lib/client-ip';
import { logError } from '@/lib/observability';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

// =============================================================================
// 26/12/2026 — baja de los correos que piden una reseña
// (lib/review-request-campaign.ts).
//
// Al revés que /api/public/baja, el GET NO da de baja: enseña un botón. Aquella
// es de correos nuestros, donde lo peor de que un antivirus abra el enlace es
// escribir a uno menos. Esta afecta a los clientes de NUESTRO cliente: los
// filtros de correo de una empresa le vaciarían la lista sin que nadie lo
// hubiera pedido, y no hay pantalla donde verlo.
//
// El POST sirve al botón y a la baja de un clic de RFC 8058 (la que lanza
// Gmail). La respuesta es la misma con un testigo inventado.
// =============================================================================

const ipRateLimiter = new InMemoryRateLimiter(15 * 60 * 1000);

function page(title: string, body: string): string {
  return `<!doctype html>
<html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>${title}</title>
<style>body{font-family:system-ui,-apple-system,sans-serif;background:#f7f5ef;color:#1d1d1b;margin:0;display:flex;min-height:100vh;align-items:center;justify-content:center;padding:16px}main{max-width:440px;background:#fff;border-radius:12px;padding:28px;box-shadow:0 2px 12px rgba(0,0,0,.06)}h1{font-size:20px;margin:0 0 12px}p{line-height:1.5;margin:0 0 16px}button{font:inherit;font-weight:600;border:0;border-radius:8px;padding:12px 20px;background:#1d1d1b;color:#fff;cursor:pointer}</style>
</head><body><main><h1>${title}</h1>${body}</main></body></html>`;
}

const HTML_HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
};

export async function GET() {
  return new NextResponse(
    page(
      '¿Dejar de recibir estos correos?',
      // Sin `action`: el formulario vuelve a esta misma URL, y así el testigo no
      // se escribe en el HTML.
      '<p>Este negocio no volverá a pedirte una reseña por correo.</p><form method="post"><button type="submit">Sí, darme de baja</button></form>',
    ),
    { status: 200, headers: HTML_HEADERS },
  );
}

export async function POST(req: NextRequest, props: { params: Promise<{ token: string }> }) {
  const { token } = await props.params;
  if (!ipRateLimiter.check(`ip:${clientIpFromHeaders(req.headers)}`, 60)) {
    return new NextResponse(
      page('Demasiados intentos', '<p>Espera unos minutos y vuelve a probar.</p>'),
      { status: 429, headers: HTML_HEADERS },
    );
  }
  if (isDatabaseConfigured) {
    try {
      await optOutByReviewToken(prisma, token);
    } catch (err) {
      logError('review_request.opt_out_failed', err, { route: 'api/public/baja-resenas' }, 'error');
      // Aquí sí se dice: decir «hecho» sin haberlo apuntado es seguir
      // escribiendo a quien pidió que no.
      return new NextResponse(
        page('No se ha podido completar', '<p>Vuelve a intentarlo en unos minutos.</p>'),
        { status: 503, headers: HTML_HEADERS },
      );
    }
  }
  return new NextResponse(
    page('Hecho', '<p>Este negocio no volverá a pedirte una reseña por correo.</p>'),
    { status: 200, headers: HTML_HEADERS },
  );
}
