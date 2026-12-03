import { NextResponse, after, type NextRequest } from 'next/server';
import { prisma, isDatabaseConfigured } from '@/lib/prisma';
import { resolveActiveMetaCredentials } from '@/lib/meta-credentials';
import {
  isValidMetaSignature,
  isValidMetaVerifyToken,
  parseMetaWebhookEvents,
  processMetaInboundEvent,
} from '@/lib/meta-webhook';
import { logError } from '@/lib/observability';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

// =============================================================================
// 03/12/2026 — GET/POST /api/webhooks/meta
//
// La URL de devolución de llamada de la app de Meta para los TRES objetos:
// `whatsapp_business_account`, `page` (Messenger) e `instagram`. Sustituye a
// los dos flujos de n8n que hacían de transporte; ver lib/meta-webhook.ts para
// el porqué y lo que se arregló al traerlo aquí.
//
// Autenticación: no es una ruta interna ni de cliente. El GET es el handshake
// de Meta (token de verificación derivado del App Secret) y el POST va firmado
// por Meta con ese mismo secreto (`X-Hub-Signature-256`). Sin firma válida no
// se hace nada.
//
// Se contesta 200 en cuanto la firma es válida y la respuesta del bot se
// genera DESPUÉS (`after`): Meta da por fallida una entrega que tarda y la
// reintenta, y la IA puede tardar varios segundos. Lo mismo hacía el flujo de
// Messenger de n8n («responder al recibir»).
// =============================================================================

async function appSecret(): Promise<string | null> {
  try {
    return (await resolveActiveMetaCredentials())?.appSecret ?? null;
  } catch (err) {
    logError('meta_webhook.credentials_unavailable', err, { route: '/api/webhooks/meta' });
    return null;
  }
}

export async function GET(req: NextRequest) {
  const params = req.nextUrl.searchParams;
  const secret = await appSecret();
  if (!secret) return new NextResponse('Service Unavailable', { status: 503 });

  if (params.get('hub.mode') !== 'subscribe' || !isValidMetaVerifyToken(params.get('hub.verify_token'), secret)) {
    return new NextResponse('Forbidden', { status: 403 });
  }
  // Meta exige el eco en texto plano (ver «Workflows de n8n» en CLAUDE.md:
  // respondToWebhook devolvía text/html y el handshake fallaba).
  return new NextResponse(params.get('hub.challenge') ?? '', {
    status: 200,
    headers: { 'Content-Type': 'text/plain' },
  });
}

export async function POST(req: NextRequest) {
  if (!isDatabaseConfigured) return new NextResponse('Service Unavailable', { status: 503 });

  const secret = await appSecret();
  // Sin secreto no se puede comprobar nada. 503 para que Meta reintente: es
  // un fallo nuestro y pasajero, no un aviso inválido.
  if (!secret) return new NextResponse('Service Unavailable', { status: 503 });

  const rawBody = await req.text();
  if (!isValidMetaSignature(rawBody, req.headers.get('x-hub-signature-256'), secret)) {
    logError('meta_webhook.bad_signature', new Error('invalid X-Hub-Signature-256'), { route: '/api/webhooks/meta' }, 'warn');
    return new NextResponse('Forbidden', { status: 403 });
  }

  let body: unknown;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return new NextResponse('Bad Request', { status: 400 });
  }

  const events = parseMetaWebhookEvents(body);
  if (events.length > 0) {
    after(async () => {
      // Uno detrás de otro: dos mensajes seguidos de la misma persona tienen
      // que llegar a la conversación en el orden en que los escribió.
      for (const event of events) {
        await processMetaInboundEvent(prisma, event);
      }
    });
  }

  return new NextResponse('EVENT_RECEIVED', { status: 200 });
}
