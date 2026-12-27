import { prisma } from '@/lib/prisma';
import { syncPackDiscounts } from '@/lib/pack-discounts';
import { cronRoute } from '@/lib/cron-route';
import { isStripeConfigured } from '@/lib/stripe';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

/**
 * Plan de precios del 01/10/2026 — GET /api/cron/sync-pack-discounts
 *
 * Deja en Stripe el descuento del pack (Oficio, Presencia) que corresponde a
 * cada cliente según lo que tiene contratado ahora, o ninguno
 * (lib/pack-discounts.ts). Idempotente: solo llama a Stripe cuando cambia.
 * Añadida a scripts/scheduler.sh en el mismo commit.
 */
export const GET = cronRoute('sync-pack-discounts', async () => {
  const result = await syncPackDiscounts(prisma);
  return result;
}, { ready: isStripeConfigured });
