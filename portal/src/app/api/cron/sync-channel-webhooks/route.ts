import { retryPendingChannelWebhooks } from '@/lib/channel-webhook';
import { cronRoute } from '@/lib/cron-route';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

/**
 * WP: conexión de canales — GET /api/cron/sync-channel-webhooks
 *
 * Invoked by Vercel Cron (see vercel.json). Same auth convention as
 * /api/cron/sync-google-reviews: CRON_SECRET, sent back by Vercel as
 * `Authorization: Bearer <CRON_SECRET>` on every invocation.
 *
 * Retries every ChannelWebhookDelivery row stuck `failed` whose backoff
 * window has elapsed (see retryPendingChannelWebhooks in
 * channel-webhook.ts) — a delivery past MAX_ATTEMPTS sits `failed` for
 * an operator to retry manually from /admin/portal/[clientId] instead.
 */

export const GET = cronRoute('sync-channel-webhooks', async () => {
  const result = await retryPendingChannelWebhooks();
  return result;
});
