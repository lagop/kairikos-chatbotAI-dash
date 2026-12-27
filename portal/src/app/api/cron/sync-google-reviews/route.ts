import { prisma } from '@/lib/prisma';
import { syncAllDueConnections } from '@/lib/google-review-sync';
import { sweepReviewRequestsFromLeads } from '@/lib/review-requests-from-leads';
import { cronRoute } from '@/lib/cron-route';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

/**
 * WP-22a — GET /api/cron/sync-google-reviews
 *
 * El tick del producto 'reviews'. Lo invoca scripts/scheduler.sh en la
 * VPS: vercel.json declara un horario pero es inerte, este stack no está
 * en Vercel. Auth como todas las rutas de cron: CRON_SECRET en
 * `Authorization: Bearer <CRON_SECRET>`.
 *
 * `syncAllDueConnections` recomprueba `isSyncDue` por conexión
 * (GOOGLE_REVIEWS_SYNC_MIN_INTERVAL_MINUTES), así que una cadencia real
 * más gruesa nunca provoca sincronizaciones duplicadas — solo que las
 * reseñas tarden más en refrescarse.
 *
 * Fase 5 — el barrido de invitaciones a reseñar a partir de los leads
 * convertidos vive en ESTE tick y no en uno propio, por dos motivos: es
 * el mismo producto y la misma cadencia, y una entrada nueva en
 * scheduler.sh es justo lo que se olvida (un cron que no está en esa
 * lista no se ejecuta jamás, sin dar error). Aislado en su try/catch: un
 * fallo invitando no puede dejar sin sincronizar las reseñas de todos.
 */

export const GET = cronRoute('sync-google-reviews', async (cron) => {
  const result = await syncAllDueConnections();

  let reviewRequests: Awaited<ReturnType<typeof sweepReviewRequestsFromLeads>> | { error: string };
  try {
    reviewRequests = await sweepReviewRequestsFromLeads(prisma);
  } catch (err) {
    cron.fail('reviewRequests', err);
    reviewRequests = { error: err instanceof Error ? err.message : 'unknown error' };
  }

  return { ...result, reviewRequests };
});
