import { NextResponse } from 'next/server';
import { prisma, isDatabaseConfigured } from '@/lib/prisma';
import { logError } from '@/lib/observability';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const DB_TIMEOUT_MS = 2_000;

/**
 * 26/12/2026 — GET /api/health/ready
 *
 * ¿Puede el portal hacer su trabajo? 200 si Postgres contesta en dos segundos,
 * 503 si no. Es la URL para un vigilante externo; NO para el healthcheck de
 * Docker (el porqué, en ../route.ts).
 *
 * Es pública, así que no dice qué ha fallado: el detalle va al log.
 */
export async function GET() {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    if (!isDatabaseConfigured) throw new Error('database_not_configured');
    await Promise.race([
      prisma.$queryRaw`SELECT 1`,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('database_timeout')), DB_TIMEOUT_MS);
      }),
    ]);
    return NextResponse.json({ status: 'ok' }, { headers: { 'cache-control': 'no-store' } });
  } catch (err) {
    logError('health.not_ready', err, { route: '/api/health/ready' });
    return NextResponse.json({ status: 'unavailable' }, { status: 503, headers: { 'cache-control': 'no-store' } });
  } finally {
    clearTimeout(timer);
  }
}
