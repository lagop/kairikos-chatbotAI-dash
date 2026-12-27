import { prisma } from '@/lib/prisma';
import { sweepVillas } from '@/lib/villas/sweep';
import { cronRoute } from '@/lib/cron-route';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

/**
 * Reserva propia para villas — GET /api/cron/villas-tick
 *
 * Lee los iCal de Airbnb/Booking que tocan, caduca las solicitudes sin
 * respuesta y repasa los depósitos (lib/villas/sweep.ts).
 *
 * Idempotente: el scheduler la llama cada 5 minutos y la lógica de «¿toca
 * ya?» vive en sweepVillas, no en la cadencia. Añadida a scripts/scheduler.sh
 * en el mismo commit: sin eso no correría nunca.
 */
export const GET = cronRoute('villas-tick', async () => {
  const result = await sweepVillas(prisma);
  return result;
});
