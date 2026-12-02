import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { prisma, isDatabaseConfigured } from '@/lib/prisma';
import { getSession } from '@/lib/session';
import { resolveClientFromSession } from '@/lib/portal-session';
import { decryptMetaToken, revokeMetaAccess } from '@/lib/meta-business';
import { unsubscribeWaba } from '@/lib/whatsapp-api';
import { deliverChannelEvent } from '@/lib/channel-webhook';
import { logError } from '@/lib/observability';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

// =============================================================================
// WP: conexión de canales — POST /api/portal/channels/meta/disconnect
//
// Same shape as Google's disconnect route: ownership check (404, not
// 403, on a mismatch — never confirms another client's row exists),
// idempotent on an already-revoked row, best-effort remote revoke
// (failure logged, never blocks the local disconnect from succeeding).
// =============================================================================

const BodySchema = z.object({ connectionId: z.string().uuid() });

export async function POST(req: NextRequest) {
  const session = await getSession();
  if (!session.hasClientAccess) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  if (!isDatabaseConfigured) {
    return NextResponse.json({ error: 'service_unavailable' }, { status: 503 });
  }

  const resolved = await resolveClientFromSession();
  if (!resolved) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }

  const body = BodySchema.safeParse(await req.json().catch(() => null));
  if (!body.success) {
    return NextResponse.json({ error: 'invalid_body', details: body.error.flatten() }, { status: 400 });
  }

  const connection = await prisma.metaChannelConnection.findUnique({ where: { id: body.data.connectionId } });
  if (!connection || connection.clientId !== resolved.clientId) {
    return NextResponse.json({ error: 'not_found' }, { status: 404 });
  }
  if (connection.status === 'revoked') {
    return NextResponse.json({ ok: true, status: 'revoked', alreadyRevoked: true });
  }

  let revokedAtMeta = false;
  // 02/12/2026 — una conexión creada a mano por un operador lleva el token de
  // un usuario del sistema que suele servir a más números (de la misma cuenta
  // de WhatsApp, o de recall). Revocarlo (DELETE /me/permissions) o
  // desuscribir la cuenta entera los dejaría mudos a todos. Solo se marca la
  // fila; el token se retira, si hace falta, desde Business Manager.
  //
  // 02/12/2026 — y en las normales, lo mismo en pequeño. Las dos llamadas a
  // Meta actúan sobre algo MÁS GRANDE que la fila que se desconecta:
  //
  //   unsubscribeWaba   desuscribe la cuenta de WhatsApp entera, no el número:
  //                     los demás números de esa cuenta (de este cliente, de
  //                     su línea de recall o de otro cliente) dejarían de
  //                     recibir mensajes.
  //   revokeMetaAccess  DELETE /me/permissions retira TODOS los permisos que
  //                     esa persona dio a la app. Con ellos caen su token y
  //                     los tokens de página que salieron de él: desconectar
  //                     un WhatsApp dejaba muda la página de Messenger, la
  //                     cuenta de Instagram y la línea de recall del cliente.
  //
  // Por eso cada una se hace solo si nadie más depende de ella: la cuenta de
  // WhatsApp, si ninguna otra conexión activa la usa; los permisos, si es la
  // última conexión activa del cliente (no se sabe qué persona dio cada token,
  // así que no se puede afinar más sin arriesgar). Si queda alguna, la fila se
  // marca y basta: las rutas internas solo atienden conexiones activas.
  if (!connection.isManual) {
    const [otherOnWaba, otherOfClient] = await Promise.all([
      connection.channel === 'whatsapp' && connection.wabaId
        ? prisma.metaChannelConnection.findFirst({
            where: { channel: 'whatsapp', wabaId: connection.wabaId, status: 'active', NOT: { id: connection.id } },
            select: { id: true },
          })
        : null,
      prisma.metaChannelConnection.findFirst({
        // Las manuales no cuentan: van con un token de usuario del sistema,
        // no con los permisos que dio la persona del cliente.
        where: { clientId: resolved.clientId, status: 'active', isManual: false, NOT: { id: connection.id } },
        select: { id: true },
      }),
    ]);
    try {
      const accessToken = decryptMetaToken({
        ciphertext: connection.accessTokenCiphertext,
        iv: connection.accessTokenIv,
        tag: connection.accessTokenTag,
      });
      if (connection.channel === 'whatsapp' && connection.wabaId && !otherOnWaba) {
        const unsubscribeResult = await unsubscribeWaba(accessToken, connection.wabaId);
        if (!unsubscribeResult.ok) {
          logError('channels.meta_disconnect.unsubscribe_waba_failed', new Error(unsubscribeResult.error), { connectionId: connection.id }, 'warn');
        }
      }
      if (!otherOfClient) {
        revokedAtMeta = await revokeMetaAccess(accessToken);
      }
    } catch (err) {
      logError('channels.meta_disconnect.revoke_failed', err, { connectionId: connection.id }, 'warn');
    }
  }

  await prisma.metaChannelConnection.update({
    where: { id: connection.id },
    data: { status: 'revoked' },
  });

  await deliverChannelEvent({
    connectionType: 'meta',
    connectionId: connection.id,
    clientId: resolved.clientId,
    payload: { event: 'disconnected', channel: connection.channel, externalId: connection.externalId },
  });

  return NextResponse.json({ ok: true, status: 'revoked', revokedAtMeta });
}
