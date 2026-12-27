import { prisma } from '@/lib/prisma';
import { sweepDueProfiles } from '@/lib/seo-content-generation';
import { cronRoute } from '@/lib/cron-route';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

/**
 * SEO con IA, Fase C — GET /api/cron/generate-seo-content
 *
 * Same auth convention as every other /api/cron/* route (CRON_SECRET
 * bearer token) and the same VPS-wiring requirement as every route
 * added this session: it must be in scripts/scheduler.sh's ENDPOINTS
 * list to actually run on the real deploy — it is, in the same commit.
 */

export const GET = cronRoute('generate-seo-content', async () => {
  const result = await sweepDueProfiles(prisma);
  return result;
});
