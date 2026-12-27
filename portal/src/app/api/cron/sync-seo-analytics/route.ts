import { syncAllDueConnections } from '@/lib/seo-analytics-sync';
import { cronRoute } from '@/lib/cron-route';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

/**
 * SEO con IA — GET /api/cron/sync-seo-analytics
 *
 * Same CRON_SECRET bearer-token convention as every other /api/cron/*
 * route. On the real deploy (VPS + Docker Compose, not Vercel — see
 * scripts/scheduler.sh) this path must be in scheduler.sh's ENDPOINTS
 * list to actually run; it is, in the same commit that adds this route.
 */

export const GET = cronRoute('sync-seo-analytics', async () => {
  const result = await syncAllDueConnections();
  return result;
});
