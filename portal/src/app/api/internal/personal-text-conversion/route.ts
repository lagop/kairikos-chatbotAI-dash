import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { authenticateInternalRequest, internalAuthFailureResponse } from '@/lib/internal-auth';
import { logError } from '@/lib/observability';
import { ConversionRefusedError, convertPersonalTexts } from '@/lib/personal-text-conversion';
import { prisma } from '@/lib/prisma';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

// =============================================================================
// POST /api/internal/personal-text-conversion — pasa los textos de la fase A
// guardados en claro a cifrados ('seal'), al revés ('unseal'), o solo los
// cuenta ('census'). Ver lib/personal-text-conversion.ts.
//
// Sin `dryRun: false` explícito no escribe nada. Cada llamada trabaja como
// mucho `timeBudgetMs`; si contesta `done: false`, se vuelve a llamar.
// Devuelve solo recuentos, nunca un texto.
// =============================================================================

const Body = z.object({
  mode: z.enum(['seal', 'unseal', 'census']),
  dryRun: z.boolean().default(true),
  batchSize: z.number().int().min(1).max(1000).default(100),
  timeBudgetMs: z.number().int().min(1000).max(50_000).default(20_000),
  pauseMs: z.number().int().min(0).max(5_000).default(50),
});

export async function POST(req: NextRequest) {
  const authError = internalAuthFailureResponse(authenticateInternalRequest(req));
  if (authError) return authError;

  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'bad_request' }, { status: 400 });

  try {
    const result = await convertPersonalTexts(prisma, parsed.data);
    // Solo recuentos: queda en los logs de la app lo que se hizo y cuándo.
    console.info(JSON.stringify({ level: 'info', scope: 'personal_text.conversion', ...result, timestamp: new Date().toISOString() }));
    return NextResponse.json(result);
  } catch (err) {
    if (err instanceof ConversionRefusedError) {
      return NextResponse.json({ error: 'refused', reason: err.reason }, { status: 409 });
    }
    logError('personal_text.conversion_failed', err, { route: 'POST /api/internal/personal-text-conversion' });
    return NextResponse.json({ error: 'conversion_failed' }, { status: 500 });
  }
}
