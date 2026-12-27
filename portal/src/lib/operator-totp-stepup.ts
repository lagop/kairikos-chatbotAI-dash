import type { NextRequest } from 'next/server';
import { getSessionCookieId, getValidSession, isTotpStillVerified } from './operator-session';

export type StepUpResult =
  | { ok: true; operatorId: string; sessionId: string }
  | { ok: false; status: 401; error: 'unauthorized' }
  | { ok: false; status: 403; error: 'totp_step_up_required' };

/**
 * Gate for the actions sensitive enough to need a fresh TOTP confirmation
 * on top of a normal operator session: secrets, prices and invoices, and
 * since 2026-12-26 also taking over or exporting a client's data, releasing
 * numbers and publishing to a client's hosting. A stale or hijacked session
 * cookie alone isn't enough. Every admin component that calls one of these
 * routes must handle the 403 (useStepUpFetch), or its button just fails.
 *
 * Solo con una OperatorSession: la cabecera x-kaia-operator-key, que nunca
 * valió aquí, se retiró del todo el 22/09/2026.
 */
export async function requireTotpStepUp(req: NextRequest): Promise<StepUpResult> {
  const sessionId = getSessionCookieId(req);
  if (!sessionId) {
    return { ok: false, status: 401, error: 'unauthorized' };
  }
  const session = await getValidSession(sessionId);
  if (!session) {
    return { ok: false, status: 401, error: 'unauthorized' };
  }
  if (!isTotpStillVerified(session.totpVerifiedAt)) {
    return { ok: false, status: 403, error: 'totp_step_up_required' };
  }
  return { ok: true, operatorId: session.operatorId, sessionId };
}
