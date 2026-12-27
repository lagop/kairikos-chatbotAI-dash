// KAIA-12714 — Request a password reset for an operator (support/soporte) account.
//
// Mirrors the customer `/api/portal/forgot-password` route's contract
// (single-use token, sha256-hashed at rest, fail-closed on Resend rejection,
// silent `{ok:true}` on unknown email to prevent enumeration), but wired
// to the `Operator` Prisma model instead of `ChatbotClientUser` → `User`.
//
// The customer route is intentionally untouched — KAIA-12714 only adds the
// operator path. The `/admin/forgot-password` UI now posts to this route
// for operator emails (the operator session is gated by `kairikos_operator_session`,
// see `src/lib/operator-session.ts`).
//
// Failure semantics:
//   * Body validation fails       → 400 { error: 'invalid_body' }
//   * DB not configured           → 503 { error: 'service_unavailable' }
//   * Everything else             → 200 { ok: true }, always and at once.
//
// 2026-12-26 (pre-launch audit): the lookup, the token and the send happen
// AFTER answering. Until then a failed send returned 500 only when the
// operator existed, and a successful one took as long as Resend did — both
// told anyone which addresses are operators. A failed send is logged and its
// token burned; the operator sees no email and asks again.
//
// The plaintext token never leaves this function. Only the Resend email
// URL sees it, and only via the URL inside the email body.

import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import * as crypto from 'node:crypto';
import { prisma, isDatabaseConfigured } from '@/lib/prisma';
import { sendEmail, buildPasswordResetHtml } from '@/lib/auth-email';
import { InMemoryRateLimiter } from '@/lib/operator-crypto';
import { clientIpFromHeaders } from '@/lib/client-ip';
import { logError } from '@/lib/observability';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const ForgotPasswordSchema = z.object({
  email: z.string().email(),
});

const TOKEN_EXPIRY_HOURS = 2;
// `||` y no `??`: declarada y vacía dejaría el enlace sin dominio (trampa 4 de
// CLAUDE.md).
const PORTAL_BASE_URL = process.env.NEXT_PUBLIC_PORTAL_URL || 'https://portal.kairikos.cloud';

const ipRateLimiter = new InMemoryRateLimiter(15 * 60 * 1000);
const emailRateLimiter = new InMemoryRateLimiter(15 * 60 * 1000);

function generateToken(): { raw: string; hash: string } {
  const raw = crypto.randomBytes(32).toString('hex');
  const hash = crypto.createHash('sha256').update(raw).digest('hex');
  return { raw, hash };
}

export async function POST(req: NextRequest) {
  if (!isDatabaseConfigured) {
    return NextResponse.json({ error: 'service_unavailable' }, { status: 503 });
  }

  // La IP que pone el proxy, no la primera de X-Forwarded-For (ver client-ip.ts).
  const ip = clientIpFromHeaders(req.headers);

  if (!ipRateLimiter.check(`ip:${ip}`, 20)) {
    return NextResponse.json({ error: 'too_many_requests' }, { status: 429 });
  }

  let body: unknown = null;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'invalid_body' }, { status: 400 });
  }

  const parsed = ForgotPasswordSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: 'invalid_body', details: parsed.error.flatten() }, { status: 400 });
  }

  const normalizedEmail = parsed.data.email.toLowerCase().trim();

  if (!emailRateLimiter.check(`email:${normalizedEmail}`, 5)) {
    return NextResponse.json({ error: 'too_many_requests' }, { status: 429 });
  }

  // Sin await a propósito: ver la cabecera. El servidor es un proceso de Node
  // que sigue vivo (no una función que se congela al responder).
  void sendReset(normalizedEmail).catch((err) =>
    logError('operator_forgot_password.failed', err, { route: 'api/operator/forgot-password' }, 'error'),
  );
  return NextResponse.json({ ok: true });
}

async function sendReset(normalizedEmail: string): Promise<void> {
  const operator = await prisma.operator.findUnique({
    where: { email: normalizedEmail },
    select: { id: true, email: true, isActive: true },
  });
  if (!operator || !operator.isActive) return;

  // Invalidate any existing unused tokens for this email.
  await prisma.passwordResetToken.updateMany({
    where: { email: normalizedEmail, usedAt: null },
    data: { usedAt: new Date() },
  });

  const { raw, hash } = generateToken();
  const expiresAt = new Date(Date.now() + TOKEN_EXPIRY_HOURS * 60 * 60 * 1000);

  await prisma.passwordResetToken.create({
    data: { email: normalizedEmail, tokenHash: hash, expiresAt },
  });

  const resetUrl = `${PORTAL_BASE_URL}/admin/reset-password?token=${raw}&email=${encodeURIComponent(normalizedEmail)}`;

  try {
    await sendEmail({
      to: normalizedEmail,
      subject: 'Restablece tu contraseña — Kairikos',
      text: [
        'Hola,',
        '',
        'Hemos recibido una solicitud para restablecer la contraseña de tu cuenta en la vista de soporte de Kairikos.',
        '',
        'Haz clic en el siguiente enlace para crear una nueva contraseña:',
        resetUrl,
        '',
        `Este enlace caduca en ${TOKEN_EXPIRY_HOURS} horas y solo puede usarse una vez.`,
        '',
        'Si no has solicitado este restablecimiento, puedes ignorar este mensaje.',
        '',
        '— Equipo Kairikos',
      ].join('\n'),
      html: buildPasswordResetHtml(resetUrl, TOKEN_EXPIRY_HOURS),
    });
  } catch (err) {
    // Burn the token so a retry does not silently succeed.
    await prisma.passwordResetToken.updateMany({
      where: { email: normalizedEmail, usedAt: null, tokenHash: hash },
      data: { usedAt: new Date() },
    });
    throw err;
  }
}