import { prisma } from '@/lib/prisma';
import { sweepPendingKnowledgeCrawls } from '@/lib/chatbot-knowledge-crawl';
import { cronRoute } from '@/lib/cron-route';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

/**
 * Fase 3 — GET /api/cron/crawl-knowledge
 *
 * Rastrea las páginas que el cliente encoló para la base de conocimiento
 * de su chatbot. Lo dispara scripts/scheduler.sh en la VPS; el horario de
 * vercel.json es inerte en Docker Compose (ver la cabecera de ese fichero).
 *
 * Idempotente y seguro de llamar de más, como el resto: solo mira
 * documentos en estado 'pending', y un documento que falla pasa a 'failed'
 * y deja de aparecer — nunca se reintenta solo. Con la cola vacía, que es
 * el caso normal, es una consulta y nada más.
 *
 * Misma autenticación que cualquier /api/cron/*:
 * `Authorization: Bearer <CRON_SECRET>`, cerrado si la variable no está.
 */

export const GET = cronRoute('crawl-knowledge', async () => {
  const result = await sweepPendingKnowledgeCrawls(prisma);
  return { ok: true, ...result };
});
