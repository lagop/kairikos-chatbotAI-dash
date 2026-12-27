import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { prisma, isDatabaseConfigured } from '@/lib/prisma';
import { resolveChatbotForChannel } from '@/lib/client-product-access';
import { authenticateInternalRequest, internalAuthFailureResponse } from '@/lib/internal-auth';
import { replyToIncomingMessage } from '@/lib/chatbot-conversation';
import { isReservedSessionId } from '@/lib/conversation-session-id';
import { isWidgetOriginAllowed } from '@/lib/web-widget-origin';
import { takeWebChatVisitor, takeWebChatWidget } from '@/lib/web-chat-limits';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

// =============================================================================
// Fase 1.2 — POST /api/internal/channels/web/reply
//
// Hermana de .../whatsapp/reply: genera la respuesta del bot para un
// mensaje entrante y guarda ambos turnos. Ver el comentario de aquella
// ruta y lib/chatbot-conversation.ts para el diseño completo.
//
// El widget genera su propio sessionId por pageview, así que la conversación se identifica por él y no por inactividad.
//
// 26/12/2026 — auditoría previa al lanzamiento. Quien llama de verdad es el
// flujo antiguo webchat-multi-tenant, cuyo webhook es público: con el token de
// un widget (que está en el HTML de la web) se saltaba la lista de webs
// permitidas y los límites de /api/public/channels/web/message, y gastaba el
// cupo del cliente. Ahora pasa por lo mismo. El flujo desplegado no manda
// `origin`, así que un widget con lista de webs deja de contestar por aquí: es
// lo que se quiere (el widget real no pasa por n8n desde la fase 2b). Si alguna
// vez se vuelve a usar, el flujo tiene que reenviar `origin` y `clientIp`.
// =============================================================================

const BodySchema = z.object({
  publicToken: z.string().trim().min(1),
  // Llega desde el navegador vía n8n: ver conversation-session-id.ts.
  sessionId: z.string().trim().min(1).max(200).refine((id) => !isReservedSessionId(id)),
  text: z.string().trim().min(1).max(4000),
  // La web y la IP del visitante, que n8n ve y el portal aquí no.
  origin: z.string().trim().max(300).optional(),
  clientIp: z.string().trim().max(64).optional(),
});

export async function POST(req: NextRequest) {
  const auth = authenticateInternalRequest(req);
  const authError = internalAuthFailureResponse(auth);
  if (authError) return authError;

  if (!isDatabaseConfigured) {
    return NextResponse.json({ error: 'service_unavailable' }, { status: 503 });
  }

  const body = BodySchema.safeParse(await req.json().catch(() => null));
  if (!body.success) {
    return NextResponse.json({ error: 'bad_request', details: body.error.flatten() }, { status: 400 });
  }

  // Sin IP, todos los que lleguen sin ella comparten el cupo de un visitante.
  if (!takeWebChatVisitor(body.data.publicToken, body.data.clientIp || 'unknown')) {
    return NextResponse.json({ error: 'too_many_requests' }, { status: 429 });
  }

  const embed = await prisma.chatWebEmbed.findUnique({ where: { publicToken: body.data.publicToken } });
  if (!embed) {
    return NextResponse.json({ error: 'not_found' }, { status: 404 });
  }
  if (embed.status !== 'active') {
    return NextResponse.json({ error: 'disabled' }, { status: 403 });
  }
  const visitorHeaders = new Headers();
  // Con caracteres raros Headers lanza; eso es «sin origen», no un 500.
  try {
    if (body.data.origin) visitorHeaders.set('origin', body.data.origin);
  } catch {
    // Sigue sin origen: con lista de webs, no pasa.
  }
  if (!isWidgetOriginAllowed(embed.allowedOrigins, visitorHeaders)) {
    return NextResponse.json({ error: 'origin_not_allowed' }, { status: 403 });
  }
  if (!takeWebChatWidget(body.data.publicToken)) {
    return NextResponse.json({ error: 'too_many_requests' }, { status: 429 });
  }

  // Fase 4 multi-instancia — contesta el chatbot al que sirve ESTE canal (el
  // ancla de la fase 1). Ver resolveChatbotForChannel y
  // ReplyToIncomingMessageInput.instance.
  const instance = await resolveChatbotForChannel(prisma, embed.clientId, embed.clientProductId);
  const result = await replyToIncomingMessage(prisma, {
    clientId: embed.clientId,
    instance,
    tenantId: embed.tenantId,
    channel: 'web',
    key: { kind: 'exact', externalSessionId: body.data.sessionId },
    message: body.data.text,
  });

  if ('skipped' in result) {
    // Fase 3 — un traspaso a humano NO es un fallo: una persona tiene la
    // conversación y va a contestar ella desde el portal. Se responde 200
    // con reply nulo para que quien llama no envíe nada y, sobre todo, para
    // que no lo reintente: un reintento contra un 503 volvería a mandar el
    // mismo mensaje del cliente.
    if (result.reason === 'human_handoff') {
      return NextResponse.json({
        ok: true,
        conversationId: result.conversationId,
        reply: null,
        handledBy: 'human',
      });
    }
    // El tope del mes, igual que el traspaso: 200 con reply nulo. NO 503,
    // porque un 503 invita a reintentar y el tope seguirá agotado; el turno
    // del cliente ya quedó guardado. Ver lib/chatbot-usage.ts.
    if (result.reason === 'monthly_cap_reached') {
      return NextResponse.json({
        ok: true,
        conversationId: result.conversationId,
        reply: null,
        reason: 'monthly_cap_reached',
      });
    }
    // El turno del cliente sí quedó guardado; lo que falta es la clave de IA.
    return NextResponse.json(
      { error: 'service_unavailable', detail: 'ai_not_configured', conversationId: result.conversationId },
      { status: 503 },
    );
  }
  if (!result.ok) {
    return NextResponse.json(
      { error: 'reply_failed', detail: result.error, conversationId: result.conversationId },
      { status: 502 },
    );
  }

  return NextResponse.json({
    ok: true,
    conversationId: result.conversationId,
    reply: result.reply,
    escalate: result.escalate,
    escalateReason: result.escalateReason,
  });
}

export function GET() {
  return NextResponse.json({ error: 'method_not_allowed' }, { status: 405 });
}
