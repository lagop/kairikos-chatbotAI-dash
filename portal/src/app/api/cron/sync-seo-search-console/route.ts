import { syncAllDueConnections } from '@/lib/seo-search-console-sync';
import { cronRoute } from '@/lib/cron-route';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

/**
 * SEO con IA, Fase B — GET /api/cron/sync-seo-search-console
 *
 * Auth follows the same convention as every other /api/cron/* route in
 * this repo: CRON_SECRET sent back as `Authorization: Bearer
 * <CRON_SECRET>`. On the real deploy (VPS + Docker Compose, NOT
 * Vercel — see scripts/scheduler.sh), this path must be added to
 * scheduler.sh's ENDPOINTS list to actually run; it is, in the same
 * commit that adds this route.
 */

export const GET = cronRoute('sync-seo-search-console', async () => {
  const result = await syncAllDueConnections();
  return result;
});
