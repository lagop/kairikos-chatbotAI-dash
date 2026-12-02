import 'server-only';
import type { PrismaClient } from '@prisma/client';
import { resolveContractedInstance } from './client-product-access';
import { getAllowedChannelsForClient } from './channel-access';
import { inspectAccessToken, encryptMetaToken } from './meta-business';
import { resolveTokenExpiry, isUnusableToken } from './meta-token-expiry';
import { subscribeWaba, getPhoneNumbersForWaba, getPhoneNumberInfo } from './whatsapp-api';
import { REQUIRED_WHATSAPP_SCOPES } from './recall-meta';
import { deliverChannelEvent } from './channel-webhook';
import { logError } from './observability';

// =============================================================================
// 02/12/2026 — conexión MANUAL del WhatsApp de un chatbot, desde la ficha del
// cliente en el admin. Mismo molde que connectRecallWhatsappManually
// (recall-meta.ts), para el otro producto que usa WhatsApp.
//
// POR QUÉ EXISTE: el registro insertado de Meta no deja elegir un número que
// ya está registrado en la Cloud API dentro de otra cuenta de WhatsApp del
// portfolio (error #3441090). Caso real: el número del propio Kairikos, en
// una cuenta de WhatsApp del portfolio dueño de la app, para su chatbot
// Premium. El operador pega el id de la cuenta (WABA), el id del número y un
// token de usuario del sistema de Business Manager, y aquí se comprueba todo
// contra Meta antes de guardar nada.
//
// LO QUE NO HACE, a propósito:
//   - NUNCA llama a POST /{phone_number_id}/register. El número ya está en la
//     Cloud API; registrarlo otra vez pide su PIN de dos pasos y, mal hecho,
//     lo deja sin servicio. El aviso a n8n lleva `manual: true` por lo mismo.
//   - No toma el cliente del cuerpo de la petición para decidir a quién
//     escribe: el cliente viene de la URL del admin (el operador puede actuar
//     sobre cualquiera) y el chatbot se resuelve con resolveContractedInstance,
//     que exige que sea suyo y esté activo.
//
// Mismas reglas que el alta normal (complete-signup):
//   - la tarifa de ESE chatbot tiene que incluir WhatsApp (multi-instancia);
//   - un número, un cliente (whatsapp_number_in_use);
//   - misma tabla, mismo aviso `connected` por channel-webhook.ts.
// Y una más: si el número ya está atado a la línea de recall de este cliente,
// no se reutiliza para el chatbot — las rutas internas no sabrían a cuál de
// los dos productos va cada mensaje.
// =============================================================================

export type ConnectChatbotWhatsappManualResult =
  | { ok: true; connectionId: string; displayPhoneNumber: string | null; clientProductId: string }
  | {
      ok: false;
      error:
        | 'chatbot_not_found'
        | 'channel_not_in_plan'
        | 'token_not_verifiable'
        | 'token_invalid'
        | 'short_lived_token'
        | 'missing_permissions'
        | 'waba_not_accessible'
        | 'phone_not_in_waba'
        | 'whatsapp_number_in_use'
        | 'number_used_by_recall'
        | 'persist_failed';
      detail?: string;
    };

export async function connectChatbotWhatsappManually(
  prisma: PrismaClient,
  params: {
    clientId: string;
    /** Null = el único chatbot del cliente; con varios hay que decir cuál. */
    clientProductId: string | null;
    wabaId: string;
    phoneNumberId: string;
    accessToken: string;
    operator: { operatorId: string; email: string | null };
    now?: Date;
  },
): Promise<ConnectChatbotWhatsappManualResult> {
  const instance = await resolveContractedInstance(prisma, {
    clientId: params.clientId,
    productCode: 'chatbot',
    clientProductId: params.clientProductId,
  });
  if (!instance) return { ok: false, error: 'chatbot_not_found' };

  // La tarifa de ESTE chatbot: con un Starter y un Premium, conectar WhatsApp
  // al Starter no debe salir bien por leer la del otro.
  const allowed = await getAllowedChannelsForClient(prisma, params.clientId, instance.clientProductId);
  if (!allowed.includes('whatsapp')) return { ok: false, error: 'channel_not_in_plan' };

  const now = params.now ?? new Date();
  const inspected = await inspectAccessToken(params.accessToken);
  // Sin poder preguntar a Meta no se guarda: es la única comprobación de que
  // el token pegado sirve (mismo criterio que recall).
  if (!inspected) return { ok: false, error: 'token_not_verifiable' };
  if (!inspected.isValid) return { ok: false, error: 'token_invalid' };
  const tokenExpiresAt = resolveTokenExpiry({ inspected, expiresIn: null, now });
  if (isUnusableToken({ inspected, expiresAt: tokenExpiresAt, now })) {
    return { ok: false, error: 'short_lived_token' };
  }
  const missing = REQUIRED_WHATSAPP_SCOPES.filter((scope) => !inspected.scopes.includes(scope));
  if (missing.length > 0) return { ok: false, error: 'missing_permissions', detail: missing.join(', ') };

  const numbers = await getPhoneNumbersForWaba(params.accessToken, params.wabaId);
  if (!numbers.ok) return { ok: false, error: 'waba_not_accessible', detail: numbers.error.slice(0, 200) };
  if (!(numbers.data.data ?? []).some((n) => n.id === params.phoneNumberId)) {
    return { ok: false, error: 'phone_not_in_waba' };
  }

  // Un número, un cliente: igual que complete-signup. Lo mueve soporte, a
  // propósito, no esta pantalla.
  const takenElsewhere = await prisma.metaChannelConnection.findFirst({
    where: {
      channel: 'whatsapp',
      externalId: params.phoneNumberId,
      status: 'active',
      NOT: { clientId: params.clientId },
    },
    select: { id: true },
  });
  if (takenElsewhere) return { ok: false, error: 'whatsapp_number_in_use' };

  const existing = await prisma.metaChannelConnection.findUnique({
    where: {
      clientId_channel_externalId: { clientId: params.clientId, channel: 'whatsapp', externalId: params.phoneNumberId },
    },
    select: { id: true, recallSubscriptions: { select: { id: true }, take: 1 } },
  });
  if (existing && existing.recallSubscriptions.length > 0) return { ok: false, error: 'number_used_by_recall' };

  const encrypted = encryptMetaToken(params.accessToken);
  let connectionId: string;
  try {
    const connection = await prisma.metaChannelConnection.upsert({
      where: {
        clientId_channel_externalId: { clientId: params.clientId, channel: 'whatsapp', externalId: params.phoneNumberId },
      },
      update: {
        clientProductId: instance.clientProductId,
        wabaId: params.wabaId,
        accessTokenCiphertext: encrypted.ciphertext,
        accessTokenIv: encrypted.iv,
        accessTokenTag: encrypted.tag,
        status: 'active',
        lastSyncError: null,
        tokenExpiresAt,
        expiryWarnedAt: null,
        isCoexistence: false,
        isManual: true,
      },
      create: {
        clientId: params.clientId,
        clientProductId: instance.clientProductId,
        tenantId: instance.tenantId,
        channel: 'whatsapp',
        externalId: params.phoneNumberId,
        label: `WhatsApp (${params.wabaId})`,
        wabaId: params.wabaId,
        accessTokenCiphertext: encrypted.ciphertext,
        accessTokenIv: encrypted.iv,
        accessTokenTag: encrypted.tag,
        status: 'active',
        tokenExpiresAt,
        isManual: true,
      },
      select: { id: true },
    });
    connectionId = connection.id;
  } catch (err) {
    logError('chatbot_meta_manual.persist_failed', err, { clientId: params.clientId }, 'warn');
    return { ok: false, error: 'persist_failed' };
  }

  // Desde aquí, todo best-effort: la conexión ya es válida. Mismo criterio que
  // upsertSurface en complete-signup. subscribed_apps es idempotente: si la
  // cuenta ya estaba suscrita a la app, Meta responde success igual.
  const subscribeResult = await subscribeWaba(params.accessToken, params.wabaId);
  if (!subscribeResult.ok) {
    await prisma.metaChannelConnection
      .update({ where: { id: connectionId }, data: { lastSyncError: subscribeResult.error.slice(0, 500) } })
      .catch(() => null);
    logError('chatbot_meta_manual.subscribe_waba_failed', new Error(subscribeResult.error), { connectionId }, 'warn');
  }

  let displayPhoneNumber: string | null = null;
  const info = await getPhoneNumberInfo(params.accessToken, params.phoneNumberId);
  if (info.ok) {
    displayPhoneNumber = info.data.display_phone_number ?? null;
    await prisma.metaChannelConnection
      .update({
        where: { id: connectionId },
        data: {
          displayPhoneNumber,
          verifiedName: info.data.verified_name ?? null,
          qualityRating: info.data.quality_rating ?? null,
          platformType: info.data.platform_type ?? null,
          ...(displayPhoneNumber ? { label: `WhatsApp ${displayPhoneNumber}` } : {}),
        },
      })
      .catch(() => null);
  }

  // Rastro de quién lo hizo. No hay tabla de auditoría de conexiones de Meta;
  // ClientProductAudit es la del chatbot concreto y guarda el operador. Nunca
  // el token: solo ids que ya están en la fila.
  await prisma.clientProduct
    .findUnique({ where: { id: instance.clientProductId }, select: { productId: true } })
    .then((cp) =>
      cp
        ? prisma.clientProductAudit.create({
            data: {
              clientProductId: instance.clientProductId,
              clientId: params.clientId,
              productId: cp.productId,
              tenantId: instance.tenantId,
              action: 'meta_whatsapp_manual_connected',
              statusBefore: null,
              statusAfter: null,
              actorId: params.operator.operatorId,
            },
          })
        : null,
    )
    .catch(() => null);

  logError(
    'chatbot_meta_manual.connected',
    new Error('conexión de WhatsApp del chatbot creada a mano por un operador'),
    {
      clientId: params.clientId,
      clientProductId: instance.clientProductId,
      connectionId,
      operatorId: params.operator.operatorId,
      tokenType: inspected.type,
    },
    'warn',
  );

  await deliverChannelEvent({
    connectionType: 'meta',
    connectionId,
    clientId: params.clientId,
    payload: {
      event: 'connected',
      channel: 'whatsapp',
      externalId: params.phoneNumberId,
      label: displayPhoneNumber ? `WhatsApp ${displayPhoneNumber}` : `WhatsApp (${params.wabaId})`,
      // El número ya está registrado en Meta: que nadie llame a /register.
      manual: true,
    },
  }).catch(() => null);

  return { ok: true, connectionId, displayPhoneNumber, clientProductId: instance.clientProductId };
}
