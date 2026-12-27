import 'server-only';
import type { Prisma, PrismaClient } from '@prisma/client';
import { CHATBOT_PRODUCT_CODE } from './wizard-catalog';
import { ensurePrimaryClientSite } from './client-site';
import { ensureConversationDigestSchedule } from './product-onboarding';

// =============================================================================
// 03/12/2026 — la configuración de un chatbot sigue al chatbot cuando cambia
// de escalón.
//
// Un cambio de escalón no es una modificación de la contratación: es una
// contratación NUEVA (otro Product, otro precio) y la baja de la anterior.
// Desde la fase 4 multi-instancia todo lo que el bot sabe hacer cuelga del
// client_product_id —sus pasos aprobados, su base de conocimiento, su widget,
// sus canales—, y el motor (resolveChatbotForChannel → resolveContractedInstance)
// solo resuelve contrataciones ACTIVAS. Así que, sin esto, pasar de Pro a
// Premium dejaba toda la configuración colgando de la contratación cancelada
// y el chatbot nuevo contestaba sin pasos ni conocimiento.
//
// Pasó de verdad el 03/12/2026 con la cuenta interna (contacto@kairikos.com):
// Messenger, anclado ya a Premium, contestaba en vacío. Se arregló a mano con
// una transacción SQL que movió 84 pasos, 13 documentos, 92 fragmentos y un
// widget. Esto es esa transacción, convertida en código.
//
// DE DÓNDE SE TRAE. El chatbot es multi-instancia: un cliente puede tener uno
// por negocio. "Otro chatbot cancelado del mismo cliente" NO basta, porque un
// segundo chatbot para otro negocio no debe heredar la configuración del
// primero (el bot de una clínica citaría los precios de la otra). La pareja
// se decide por el SITIO (ClientSite, el negocio): solo se trae de una
// contratación CANCELADA del MISMO sitio. Una contratación sin sitio cuenta
// como del sitio primario, que es como la resuelve el resto del portal.
// Nunca se trae de una contratación viva — eso sería robarle a un chatbot que
// está funcionando.
//
// QUÉ SE TRAE, y cada pieza solo si el destino no tiene la suya. Eso es lo que
// lo hace idempotente (la segunda llamada encuentra el origen vacío) y lo que
// impide pisar algo que el cliente ya empezó en la contratación nueva:
//   - ChatbotConfigStep, todas las versiones (no solo las activas: el
//     historial de revisiones del asistente es de ESTE bot).
//   - ChatbotKnowledgeDocument y sus ChatbotKnowledgeChunk (el fragmento lleva
//     client_product_id desnormalizado para la búsqueda: se mueve con él).
//   - ChatWebEmbed — el mismo publicToken, así que el código pegado en la web
//     del cliente sigue funcionando sin tocarlo.
//   - TelegramConnection (única por contratación) y MetaChannelConnection
//     (una por superficie): son ANCLAS, y un canal anclado a una contratación
//     cancelada no contesta. Ver resolveChatbotForChannel.
//   - ConversationDigestSchedule — el horario del resumen que eligió el
//     cliente; si no, ensureConversationDigestSchedule crearía uno por defecto.
//   - onboardingState/goLiveAt — si se traen los pasos y la nueva sigue en
//     'in-progress', hereda el estado de la vieja: un bot que estaba en
//     producción no vuelve a "configurando" por cambiar de escalón.
//
// QUÉ NO SE TRAE, a propósito: lo que es historia de la contratación vieja.
// ChatbotConversation y ConversationDigest (lo que pasó con aquel escalón),
// ChatbotActivity (sus hitos de alta), ChatbotUsage (el consumo del periodo,
// que va con la cuota de su escalón) y todas las tablas de auditoría.
// El saldo de packs de mensajes comprados (UsagePackPurchase) tampoco: no se
// ha decidido si un saldo pagado sobrevive a un cambio de escalón.
//
// Va dentro de la transacción del que llama: la activación y el traspaso
// quedan juntos o no queda ninguno.
// =============================================================================

type Tx = Prisma.TransactionClient;

export interface ChatbotCarryOverCounts {
  steps: number;
  documents: number;
  chunks: number;
  webEmbeds: number;
  telegramConnections: number;
  metaConnections: number;
  digestSchedules: number;
  /** Citas, fase 0 — el enlace de reservas (0 o 1). */
  bookingLinks: number;
  /** Citas, fase A — la agenda conectada (0 o 1) y las solicitudes vivas. */
  calendarConnections: number;
  bookings: number;
  onboardingStateCopied: boolean;
}

export type ChatbotCarryOverResult =
  | { moved: false; reason: 'not_chatbot' | 'not_active' | 'not_found' | 'no_predecessor' }
  | { moved: true; fromClientProductId: string; counts: ChatbotCarryOverCounts };

const EMPTY_COUNTS: ChatbotCarryOverCounts = {
  steps: 0,
  documents: 0,
  chunks: 0,
  webEmbeds: 0,
  telegramConnections: 0,
  metaConnections: 0,
  digestSchedules: 0,
  bookingLinks: 0,
  calendarConnections: 0,
  bookings: 0,
  onboardingStateCopied: false,
};

function hasAnything(c: ChatbotCarryOverCounts): boolean {
  return (
    c.steps + c.documents + c.chunks + c.webEmbeds + c.telegramConnections + c.metaConnections + c.digestSchedules + c.bookingLinks + c.calendarConnections + c.bookings > 0 ||
    c.onboardingStateCopied
  );
}

/**
 * Mueve la configuración de un chatbot de una contratación a otra. No decide
 * si debe hacerlo —eso es de quien llama (carryOverChatbotConfigOnActivation,
 * o el cambio de escalón explícito del operador)—, solo lo hace sin pisar:
 * cada pieza se mueve únicamente si el destino no tiene la suya.
 *
 * Escribe una fila de ClientProductAudit en cada una de las dos
 * contrataciones cuando algo se movió (ClientProductAudit no tiene columna de
 * detalle: el par de filas con la misma marca de tiempo es el rastro).
 */
export async function transferChatbotConfig(
  tx: Tx,
  input: { fromClientProductId: string; toClientProductId: string; actorId: string },
): Promise<ChatbotCarryOverCounts> {
  const { fromClientProductId: from, toClientProductId: to } = input;
  if (from === to) return { ...EMPTY_COUNTS };
  const counts: ChatbotCarryOverCounts = { ...EMPTY_COUNTS };

  // Pasos del asistente. Todas las versiones o ninguna: mezclar pasos de las
  // dos contrataciones chocaría con el índice único parcial de "una versión
  // activa por paso" y con (client_product_id, stepKey, version).
  const destSteps = await tx.chatbotConfigStep.count({ where: { clientProductId: to } });
  if (destSteps === 0) {
    const moved = await tx.chatbotConfigStep.updateMany({
      where: { clientProductId: from },
      data: { clientProductId: to },
    });
    counts.steps = moved.count;
  }

  // Base de conocimiento. Los fragmentos se eligen por documento y no por su
  // propio client_product_id: es una columna desnormalizada, y un fragmento
  // que la tuviera mal (o a NULL) no debe quedarse atrás separado de su texto.
  const destDocs = await tx.chatbotKnowledgeDocument.count({ where: { clientProductId: to } });
  if (destDocs === 0) {
    const docs = await tx.chatbotKnowledgeDocument.findMany({
      where: { clientProductId: from },
      select: { id: true },
    });
    if (docs.length > 0) {
      const docIds = docs.map((d) => d.id);
      const movedChunks = await tx.chatbotKnowledgeChunk.updateMany({
        where: { documentId: { in: docIds } },
        data: { clientProductId: to },
      });
      const movedDocs = await tx.chatbotKnowledgeDocument.updateMany({
        where: { id: { in: docIds } },
        data: { clientProductId: to },
      });
      counts.chunks = movedChunks.count;
      counts.documents = movedDocs.count;
    }
  }

  // El widget: el mismo token público, para que el <script> pegado en la web
  // del cliente siga apuntando a su chatbot.
  const destEmbeds = await tx.chatWebEmbed.count({ where: { clientProductId: to } });
  if (destEmbeds === 0) {
    const moved = await tx.chatWebEmbed.updateMany({
      where: { clientProductId: from },
      data: { clientProductId: to },
    });
    counts.webEmbeds = moved.count;
  }

  // Telegram: único por contratación (@@unique([clientProductId])).
  const destTelegram = await tx.telegramConnection.count({ where: { clientProductId: to } });
  if (destTelegram === 0) {
    const moved = await tx.telegramConnection.updateMany({
      where: { clientProductId: from },
      data: { clientProductId: to },
    });
    counts.telegramConnections = moved.count;
  }

  // Meta: una fila por superficie (un número, una Página, una cuenta de
  // Instagram), y su unicidad es (client_id, channel, external_id), que este
  // cambio no toca. Se mueven todas las ancladas al origen aunque el destino
  // ya tenga alguna: anclada a una contratación cancelada, una superficie no
  // contesta, así que dejarla atrás nunca es lo que se quiere.
  const movedMeta = await tx.metaChannelConnection.updateMany({
    where: { clientProductId: from },
    data: { clientProductId: to },
  });
  counts.metaConnections = movedMeta.count;

  // El horario del resumen: único por contratación.
  const destSchedule = await tx.conversationDigestSchedule.count({ where: { clientProductId: to } });
  if (destSchedule === 0) {
    const moved = await tx.conversationDigestSchedule.updateMany({
      where: { clientProductId: from },
      data: { clientProductId: to },
    });
    counts.digestSchedules = moved.count;
  }

  // Citas, fase 0 (04/12/2026) — el enlace de reservas, igual que el resto: se
  // mueve solo si el destino no tiene el suyo (client_product_id es único). Su
  // auditoría cuelga de la fila, así que viaja con ella.
  const destBookingLink = await tx.chatbotBookingLink.count({ where: { clientProductId: to } });
  if (destBookingLink === 0) {
    const moved = await tx.chatbotBookingLink.updateMany({
      where: { clientProductId: from },
      data: { clientProductId: to },
    });
    counts.bookingLinks = moved.count;
  }

  // Citas, fase A — la agenda, con la misma regla: solo si el destino no
  // tiene la suya. Su historial (chatbot_calendar_audit) se queda en la vieja:
  // es append-only y cuenta lo que pasó allí. Las solicitudes vivas
  // (pendientes o confirmadas) sí viajan: la pantalla de citas y la
  // comprobación de huecos ocupados las buscan por la contratación activa.
  // Las ya rechazadas o canceladas se quedan donde nacieron.
  const destCalendar = await tx.chatbotCalendarConnection.count({ where: { clientProductId: to } });
  if (destCalendar === 0) {
    const moved = await tx.chatbotCalendarConnection.updateMany({
      where: { clientProductId: from },
      data: { clientProductId: to },
    });
    counts.calendarConnections = moved.count;
  }
  const movedBookings = await tx.chatbotBooking.updateMany({
    where: { clientProductId: from, status: { in: ['solicitada', 'confirmada'] } },
    data: { clientProductId: to },
  });
  counts.bookings = movedBookings.count;

  // El estado de alta, solo si llegaron los pasos y la nueva no ha avanzado
  // por su cuenta. updateMany con la condición en el WHERE: si otra
  // aprobación la movió entre medias, esto no la pisa.
  if (counts.steps > 0) {
    const source = await tx.clientProduct.findUnique({
      where: { id: from },
      select: { onboardingState: true, goLiveAt: true },
    });
    if (source && source.onboardingState !== 'in-progress') {
      const copied = await tx.clientProduct.updateMany({
        where: { id: to, onboardingState: 'in-progress' },
        data: { onboardingState: source.onboardingState, goLiveAt: source.goLiveAt },
      });
      counts.onboardingStateCopied = copied.count > 0;
    }
  }

  if (hasAnything(counts)) {
    const pair = await tx.clientProduct.findMany({
      where: { id: { in: [from, to] } },
      select: { id: true, clientId: true, productId: true, tenantId: true, status: true },
    });
    for (const cp of pair) {
      await tx.clientProductAudit.create({
        data: {
          clientProductId: cp.id,
          clientId: cp.clientId,
          productId: cp.productId,
          tenantId: cp.tenantId,
          action: cp.id === to ? 'chatbot_config_received' : 'chatbot_config_handed_over',
          statusBefore: cp.status,
          statusAfter: cp.status,
          actorId: input.actorId,
        },
      });
    }
  }

  return counts;
}

/**
 * La contratación de chatbot de la que debería heredar `clientProductId`: la
 * CANCELADA más reciente del mismo cliente y del mismo sitio que todavía tenga
 * algo que traspasar. null si no hay ninguna.
 */
export async function findChatbotPredecessor(
  tx: Tx,
  input: { clientId: string; clientProductId: string; clientSiteId: string | null },
): Promise<string | null> {
  const primary = await tx.clientSite.findFirst({
    where: { clientId: input.clientId, isPrimary: true },
    select: { id: true },
  });
  const effectiveSite = (siteId: string | null) => siteId ?? primary?.id ?? null;
  const targetSite = effectiveSite(input.clientSiteId);

  const candidates = await tx.clientProduct.findMany({
    where: {
      clientId: input.clientId,
      id: { not: input.clientProductId },
      status: 'cancelled',
      product: { code: CHATBOT_PRODUCT_CODE },
    },
    select: { id: true, clientSiteId: true },
    // La baja más reciente primero: en una cadena Básico → Pro → Premium, la
    // configuración vigente es la de Pro.
    orderBy: [{ cancelledAt: { sort: 'desc', nulls: 'last' } }, { changedAt: 'desc' }],
  });

  for (const c of candidates) {
    // Sin sitio que comparar (cliente sin sitio primario y ninguna de las dos
    // con sitio) no se puede saber si son el mismo negocio: no se adivina.
    if (targetSite === null || effectiveSite(c.clientSiteId) !== targetSite) continue;
    const [steps, docs, embeds] = await Promise.all([
      tx.chatbotConfigStep.count({ where: { clientProductId: c.id } }),
      tx.chatbotKnowledgeDocument.count({ where: { clientProductId: c.id } }),
      tx.chatWebEmbed.count({ where: { clientProductId: c.id } }),
    ]);
    if (steps + docs + embeds > 0) return c.id;
  }
  return null;
}

/**
 * Al ACTIVARSE una contratación de chatbot —alta de operador, pago por
 * Stripe—, trae la configuración de su predecesora (ver findChatbotPredecessor).
 * No hace nada para otros productos, ni si la contratación no está activa, ni
 * si no hay predecesora. Llamarla dos veces es inofensivo.
 *
 * Tiene que correr DESPUÉS de assignSiteToNewContract, en la misma
 * transacción: el sitio es lo que la empareja con su predecesora.
 */
export async function carryOverChatbotConfigOnActivation(
  tx: Tx,
  input: { clientProductId: string; actorId: string },
): Promise<ChatbotCarryOverResult> {
  const cp = await tx.clientProduct.findUnique({
    where: { id: input.clientProductId },
    select: { id: true, clientId: true, clientSiteId: true, status: true, product: { select: { code: true } } },
  });
  if (!cp) return { moved: false, reason: 'not_found' };
  if (cp.product.code !== CHATBOT_PRODUCT_CODE) return { moved: false, reason: 'not_chatbot' };
  if (cp.status !== 'active') return { moved: false, reason: 'not_active' };

  const from = await findChatbotPredecessor(tx, {
    clientId: cp.clientId,
    clientProductId: cp.id,
    clientSiteId: cp.clientSiteId,
  });
  if (!from) return { moved: false, reason: 'no_predecessor' };

  const counts = await transferChatbotConfig(tx, {
    fromClientProductId: from,
    toClientProductId: cp.id,
    actorId: input.actorId,
  });
  return hasAnything(counts) ? { moved: true, fromClientProductId: from, counts } : { moved: false, reason: 'no_predecessor' };
}

// =============================================================================
// El cambio de escalón EXPLÍCITO, desde la ficha del cliente en el admin.
//
// El traspaso automático de arriba cubre "retirar Pro y después asignar
// Premium". El orden contrario —asignar Premium con Pro todavía activo y
// retirar Pro después— no lo puede cubrir: al asignarse, Premium es el
// segundo chatbot vivo del cliente, assignSiteToNewContract le da un negocio
// NUEVO ("Kairikos (2)"), y desde ahí es indistinguible de un segundo chatbot
// para otro negocio, que es justo lo que no debe heredar nada. Adivinarlo al
// retirar Pro sería volver a la heurística que el emparejamiento por sitio
// existe para evitar.
//
// Así que el cambio de escalón tiene su propia acción, que dice lo que es: en
// UNA transacción, da de baja la contratación actual, crea la del escalón
// nuevo EN EL MISMO NEGOCIO y le traspasa la configuración. Con dos filas de
// auditoría que lo nombran ('tier_change_out' / 'tier_change_in') en vez de
// un 'retire' y un 'assign' sueltos que no dicen que van juntos.
//
// LIMITACIÓN CONOCIDA: no toca Stripe, igual que "Retirar" (PATCH
// /api/admin/portal/client-products/[id]). Si la contratación vieja tenía una
// suscripción viva, sigue cobrando hasta que alguien la cancele o la cambie
// de precio en Stripe; la respuesta lo dice (oldSubscriptionStillBilling)
// para que el panel lo avise en vez de que pase en silencio.
// =============================================================================

/** Estados de suscripción de Stripe que ya no cobran. */
const SUBSCRIPTION_NOT_BILLING = new Set(['canceled', 'incomplete_expired', 'unpaid']);

/** Estados desde los que tiene sentido cambiar de escalón: la contratación
 *  sigue siendo del cliente. Una cancelada se reactiva, no se cambia. */
const TIER_CHANGEABLE_STATUSES = ['active', 'paused', 'past_due'];

export type ChangeChatbotTierResult =
  | {
      ok: true;
      clientProductId: string;
      fromClientProductId: string;
      counts: ChatbotCarryOverCounts;
      oldSubscriptionStillBilling: boolean;
    }
  | { ok: false; error: 'not_found' | 'unsupported_product' | 'not_changeable' | 'invalid_target' };

export async function changeChatbotTierForOperator(
  prisma: PrismaClient,
  params: { clientProductId: string; productId: string },
  actor: { operatorId: string },
): Promise<ChangeChatbotTierResult> {
  const current = await prisma.clientProduct.findUnique({
    where: { id: params.clientProductId },
    select: {
      id: true,
      clientId: true,
      productId: true,
      tenantId: true,
      clientSiteId: true,
      status: true,
      product: { select: { code: true } },
      subscription: { select: { status: true } },
      client: { select: { companyName: true, name: true } },
    },
  });
  if (!current) return { ok: false, error: 'not_found' };
  // Solo el chatbot: es el único producto cuya configuración sabe mover este
  // módulo. Otro producto con perfil propio (SeoProfile, RecallSubscription…)
  // necesitaría su propio traspaso antes de poder cambiar de escalón así.
  if (current.product.code !== CHATBOT_PRODUCT_CODE) return { ok: false, error: 'unsupported_product' };
  if (!TIER_CHANGEABLE_STATUSES.includes(current.status)) return { ok: false, error: 'not_changeable' };

  const target = await prisma.product.findUnique({
    where: { id: params.productId },
    select: { id: true, code: true, isActive: true },
  });
  if (!target || !target.isActive || target.code !== current.product.code || target.id === current.productId) {
    return { ok: false, error: 'invalid_target' };
  }

  const changedBy = actor.operatorId;
  const result = await prisma.$transaction(async (tx) => {
    // El mismo negocio que la vieja. Sin sitio declarado, el primario —que es
    // a lo que ya resolvía—, puesto explícitamente: dejarlo a
    // assignSiteToNewContract le daría uno nuevo si el cliente tiene otro
    // chatbot vivo para otro negocio.
    const siteId =
      current.clientSiteId ??
      (
        await ensurePrimaryClientSite(tx, {
          clientId: current.clientId,
          tenantId: current.tenantId,
          name: current.client.companyName?.trim() || current.client.name?.trim() || 'Mi negocio',
        })
      ).id;

    const now = new Date();
    await tx.clientProduct.update({
      where: { id: current.id },
      data: { status: 'cancelled', cancelledAt: now, changedBy, changedAt: now },
      select: { id: true },
    });
    await tx.clientProductAudit.create({
      data: {
        clientProductId: current.id,
        clientId: current.clientId,
        productId: current.productId,
        tenantId: current.tenantId,
        action: 'tier_change_out',
        statusBefore: current.status,
        statusAfter: 'cancelled',
        actorId: changedBy,
      },
    });

    const created = await tx.clientProduct.create({
      data: {
        clientId: current.clientId,
        productId: target.id,
        tenantId: current.tenantId,
        clientSiteId: siteId,
        status: 'active',
        createdBy: changedBy,
        changedBy,
      },
      select: { id: true },
    });
    await tx.clientProductAudit.create({
      data: {
        clientProductId: created.id,
        clientId: current.clientId,
        productId: target.id,
        tenantId: current.tenantId,
        action: 'tier_change_in',
        statusBefore: null,
        statusAfter: 'active',
        actorId: changedBy,
      },
    });

    // Auditoría del 26/12/2026 — la suscripción de Stripe acompaña al cliente.
    // Se quedaba en la contratación cancelada, y un impago no cortaba nunca la
    // nueva. El PRECIO no cambia solo: eso sigue siendo del operador, en Stripe.
    await tx.subscription.updateMany({
      where: { clientProductId: current.id },
      data: { clientProductId: created.id },
    });

    const counts = await transferChatbotConfig(tx, {
      fromClientProductId: current.id,
      toClientProductId: created.id,
      actorId: changedBy,
    });
    return { clientProductId: created.id, counts };
  });

  // Fuera de la transacción, igual que en el alta de operador. No-op si el
  // horario se traspasó con lo demás.
  await ensureConversationDigestSchedule(prisma, {
    clientId: current.clientId,
    clientProductId: result.clientProductId,
    tenantId: current.tenantId,
  });

  return {
    ok: true,
    clientProductId: result.clientProductId,
    fromClientProductId: current.id,
    counts: result.counts,
    oldSubscriptionStillBilling: !!current.subscription && !SUBSCRIPTION_NOT_BILLING.has(current.subscription.status),
  };
}
