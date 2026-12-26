import 'server-only';
import type { PrismaClient } from '@prisma/client';
import { classifyConversationForLead, type ClassifiedExample } from './lead-classification-ai';
import { ingestClassifiedLead, LEADS_CLASSIFICATION_MONTHLY_CAP } from './leads';
import { findLeadsEntitlement, LEADS_ENTITLEMENT_WHERE } from './lead-entitlement';
import { logError } from './observability';
import { openJson, readText } from './personal-text-crypto';

// =============================================================================
// "Sistema IA de captación" — the classify-leads cron sweep. Same shape as
// conversation-digest.ts's generateDueDigests: one query for "what's due",
// then a per-item try/catch loop so one bad conversation never blocks the
// rest, called from GET /api/cron/classify-leads (wired into
// scripts/scheduler.sh's ENDPOINTS).
//
// "Due" = leadsClassifiedAt IS NULL (nunca clasificada), el cliente tiene
// 'leads' contratado, y la conversación está terminada. Terminada significa
// una de dos:
//
//   • outcome IS NOT NULL — alguien la cerró (el motor marca 'escalated' al
//     derivar a una persona), o
//   • empezó hace más de CONVERSATION_STALE_HOURS horas.
//
// Lo segundo se añadió el 20/09/2026 y cierra un agujero de producto: la
// mayoría de las conversaciones NUNCA reciben outcome —el motor solo lo pone
// al escalar—, así que con la regla anterior una conversación con intención
// de compra clarísima no se clasificaba jamás y su lead se perdía sin rastro.
//
// Es el momento de INICIO y no el de última actividad porque
// ChatbotConversation no tiene columna de actualización, y `duration` no se
// puede sumar dentro de un where de Prisma. Por eso el margen es generoso:
// una conversación que empezó hace dos horas no va a continuar, y si
// continuara, el turno nuevo llega después de haberla clasificado — el lead
// ya existe y ingestClassifiedLead no lo duplica.
// =============================================================================

const SWEEP_BATCH_SIZE = 200;

/** Desde que empieza una conversación, cuánto se espera antes de darla por
 *  terminada aunque nadie la haya cerrado. Ver la cabecera. */
export const CONVERSATION_STALE_HOURS = 2;

export interface ClassificationSweepResult {
  /** Conversations that matched the "due" query this tick. */
  swept: number;
  /** Conversations actually sent to the classifier (excludes capped/no-key skips). */
  classified: number;
  /** Leads created from a classifier isLead:true verdict. */
  leadsCreated: number;
  /** Conversations skipped because the client's monthly cap was already hit. */
  capped: number;
}

/** UTC calendar month, not per-client local time — a cost quota, not a
 *  client-facing report boundary. Same convention as prospecting.ts's own
 *  isNewCalendarMonth. */
function isNewCalendarMonth(usageResetAt: Date, now: Date): boolean {
  return usageResetAt.getUTCFullYear() !== now.getUTCFullYear() || usageResetAt.getUTCMonth() !== now.getUTCMonth();
}

/**
 * Resolve (and reset if a new calendar month has started) the client's
 * classification-cap state, lazily creating LeadQualificationProfile if
 * the client has never touched their qualification card — same "first
 * real need creates the row" posture as every other client profile in
 * this schema. Returns null only when the client's 'leads' ClientProduct
 * has vanished mid-sweep (raced away between the due-query and here) —
 * the caller skips that conversation quietly, the next sweep's due-query
 * won't select it again since it no longer matches the join.
 */
async function resolveCapState(
  prisma: PrismaClient,
  clientId: string,
  now: Date,
): Promise<{ classificationsThisMonth: number } | null> {
  const existing = await prisma.leadQualificationProfile.findUnique({
    where: { clientId },
    select: { classificationsThisMonth: true, usageResetAt: true },
  });

  if (existing) {
    if (isNewCalendarMonth(existing.usageResetAt, now)) {
      const reset = await prisma.leadQualificationProfile.update({
        where: { clientId },
        data: { classificationsThisMonth: 0, usageResetAt: now },
        select: { classificationsThisMonth: true },
      });
      return { classificationsThisMonth: reset.classificationsThisMonth };
    }
    return { classificationsThisMonth: existing.classificationsThisMonth };
  }

  const clientProduct = await findLeadsEntitlement(prisma, clientId);
  if (!clientProduct) return null;

  const created = await prisma.leadQualificationProfile.create({
    data: { clientId, clientProductId: clientProduct.id, tenantId: clientProduct.tenantId, usageResetAt: now },
    select: { classificationsThisMonth: true },
  });
  return { classificationsThisMonth: created.classificationsThisMonth };
}

/** Fase 2.3 — cuántos leads ya cerrados se le enseñan al clasificador.
 *  Suficientes para calibrar, pocos para que el prompt no se vaya de
 *  tamaño ni el histórico antiguo pese más que el reciente. */
const MAX_EXAMPLES_PER_SIDE = 5;

/**
 * Los últimos leads que este cliente marcó como convertidos y como
 * descartados. Es el bucle de aprendizaje: no reentrena nada, le enseña al
 * modelo qué acabó sirviendo de verdad en ESTE negocio.
 *
 * Solo cuentan los que tienen `summary` — sin él no hay nada que aprender,
 * y meterlos vacíos solo gastaría prompt.
 */
async function loadClassifiedExamples(
  prisma: PrismaClient,
  clientId: string,
): Promise<ClassifiedExample[]> {
  const [converted, discarded] = await Promise.all([
    prisma.lead.findMany({
      where: { clientId, status: 'convertido', summary: { not: null } },
      orderBy: { updatedAt: 'desc' },
      take: MAX_EXAMPLES_PER_SIDE,
      select: { summary: true },
    }),
    prisma.lead.findMany({
      where: { clientId, status: 'descartado', summary: { not: null } },
      orderBy: { updatedAt: 'desc' },
      take: MAX_EXAMPLES_PER_SIDE,
      select: { summary: true },
    }),
  ]);

  // Uno que no se puede leer se salta: no enseña nada.
  const examples = (rows: typeof converted, didConvert: boolean) =>
    rows.flatMap((l) => {
      const summary = readText(l.summary, 'Lead.summary', null);
      return summary ? [{ summary, converted: didConvert }] : [];
    });
  return [...examples(converted, true), ...examples(discarded, false)];
}

async function incrementClassificationCount(prisma: PrismaClient, clientId: string): Promise<void> {
  await prisma.leadQualificationProfile.update({
    where: { clientId },
    data: { classificationsThisMonth: { increment: 1 } },
  });
}

export async function sweepDueConversationsForClassification(
  prisma: PrismaClient,
): Promise<ClassificationSweepResult> {
  const conversations = await prisma.chatbotConversation.findMany({
    where: {
      leadsClassifiedAt: null,
      // El complemento o un Chatbot Premium (plan de precios del 01/10/2026).
      client: { clientProducts: { some: LEADS_ENTITLEMENT_WHERE } },
      OR: [
        { outcome: { not: null } },
        { startedAt: { lt: new Date(Date.now() - CONVERSATION_STALE_HOURS * 60 * 60 * 1000) } },
      ],
    },
    select: { id: true, clientId: true, tenantId: true, outcome: true, transcript: true, channel: true },
    orderBy: { startedAt: 'asc' },
    take: SWEEP_BATCH_SIZE,
  });

  const now = new Date();
  let classified = 0;
  let leadsCreated = 0;
  let capped = 0;

  for (const conversation of conversations) {
    try {
      const capState = await resolveCapState(prisma, conversation.clientId, now);
      if (!capState) continue;
      if (capState.classificationsThisMonth >= LEADS_CLASSIFICATION_MONTHLY_CAP) {
        // Deliberately does NOT stamp leadsClassifiedAt — this
        // conversation is picked up again by the next sweep once the
        // cap resets, delayed rather than lost (see the schema comment).
        capped += 1;
        continue;
      }

      const [client, qualification, examples] = await Promise.all([
        prisma.chatbotClient.findUnique({
          where: { id: conversation.clientId },
          select: { name: true, companyName: true },
        }),
        prisma.leadQualificationProfile.findUnique({
          where: { clientId: conversation.clientId },
          select: { perfilClienteIdeal: true, senalesDescarte: true },
        }),
        loadClassifiedExamples(prisma, conversation.clientId),
      ]);
      if (!client) continue;

      const result = await classifyConversationForLead({
        businessName: client.companyName ?? client.name,
        qualification: qualification ?? null,
        outcome: conversation.outcome,
        // Lanza si no se puede leer, antes de gastar la llamada a la IA.
        transcript: openJson(conversation.transcript),
        examples,
      });

      if ('skipped' in result) {
        // No ANTHROPIC_API_KEY configured — nothing to charge, nothing
        // to mark done. The next sweep retries once a key is set.
        continue;
      }

      // Counts against the cap regardless of ok/isLead — the Anthropic
      // call is what costs money, whether or not it found a lead.
      await incrementClassificationCount(prisma, conversation.clientId);
      classified += 1;

      if (!result.ok) {
        logError('lead_classification_sweep.classify_failed', new Error(result.error), {
          conversationId: conversation.id,
        });
        continue; // leave leadsClassifiedAt null, retry next sweep
      }

      if (result.isLead) {
        // Fase 1.5 — antes esto era siempre null porque la conversación no
        // guardaba su canal, y el cliente veía "sin canal" en sus leads.
        // NULL solo en conversaciones anteriores a ese campo.
        const channel = conversation.channel;
        await ingestClassifiedLead(prisma, {
          conversation: { id: conversation.id, clientId: conversation.clientId, tenantId: conversation.tenantId },
          contactName: result.contactName,
          contactPhone: result.contactPhone,
          contactEmail: result.contactEmail,
          summary: result.summary,
          score: result.score,
          scoreReason: result.scoreReason,
          channel,
          actorId: 'system:classifier',
        });
        leadsCreated += 1;
      }

      await prisma.chatbotConversation.update({
        where: { id: conversation.id },
        data: { leadsClassifiedAt: now },
      });
    } catch (err) {
      logError('lead_classification_sweep.conversation_failed', err, { conversationId: conversation.id });
    }
  }

  return { swept: conversations.length, classified, leadsCreated, capped };
}
