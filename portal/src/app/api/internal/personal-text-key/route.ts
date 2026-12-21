import { NextResponse, type NextRequest } from 'next/server';
import { authenticateInternalRequest, internalAuthFailureResponse } from '@/lib/internal-auth';
import { logError } from '@/lib/observability';
import { checkPersonalTextKey } from '@/lib/personal-text-key-check';
import { prisma } from '@/lib/prisma';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

// =============================================================================
// GET /api/internal/personal-text-key — ¿está la clave que cifra los textos de
// las personas, y es la misma con la que se cifró lo guardado?
//
// Lo llama deploy.yml. Aparte de health-probe/ping a propósito: aquella no toca
// la base de datos y la sonda la llama cada cinco minutos.
//
// Devuelve la huella de la clave y recuentos. Nunca la clave ni un texto.
// =============================================================================

export async function GET(req: NextRequest) {
  const authError = internalAuthFailureResponse(authenticateInternalRequest(req));
  if (authError) return authError;

  try {
    const check = await checkPersonalTextKey(prisma);
    return NextResponse.json({
      verdict: check.verdict,
      status: check.key.status,
      keyId: check.key.keyId,
      previousKeyStatus: check.key.previous.status,
      previousKeyId: check.key.previous.keyId,
      writes: check.writes ? 'sealed' : 'plain',
      sealedRows: check.sealedRows,
      sealedRowsByField: check.sealedRowsByField,
    });
  } catch (err) {
    logError('personal_text_key.check_failed', err, { route: 'GET /api/internal/personal-text-key' });
    return NextResponse.json({ error: 'check_failed' }, { status: 500 });
  }
}
