// KAIA-2103 — Admin: trigger a setup-password email for a client user.
//
// KAIA-13282 — the link used to be built without a token, on the theory
// that the email itself was the auth signal (sent to a known, approved
// address). That stopped being true once /api/portal/setup-password
// started requiring a valid PasswordResetToken (KAIA-11500's security
// fix) — a token-less link here has always been rejected client-side
// as "El enlace no es válido" before it could even reach that route.
// Fixed by minting one the same way the PATCH /api/admin/portal/clients/[id]
// path (email-change branch) already did correctly.

import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { prisma, isDatabaseConfigured } from '@/lib/prisma';
import { authenticateAdminRequest } from '@/lib/operator-session';
import { sendSetupPassword } from '@/lib/auth-email';
import { mintSetupPasswordToken } from '@/lib/admin-client-onboarding';
import { portalBaseUrl } from '@/lib/portal-base-url';
import { clientAccessAuditData } from '@/lib/client-access-audit';

const SendSetupEmailSchema = z.object({
  email: z.string().email(),
});

const PORTAL_BASE_URL = portalBaseUrl('http://localhost:3001');

export async function POST(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  if (!isDatabaseConfigured) {
    return NextResponse.json({ error: 'service_unavailable' }, { status: 503 });
  }

  const auth = await authenticateAdminRequest(req);
  if (!auth.ok) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  }

  const clientId = params.id;

  let body: unknown = null;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'invalid_body' }, { status: 400 });
  }

  const parsed = SendSetupEmailSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: 'invalid_body', details: parsed.error.flatten() }, { status: 400 });
  }

  const { email } = parsed.data;
  const normalizedEmail = email.toLowerCase().trim();

  const clientUser = await prisma.chatbotClientUser.findFirst({
    where: { nextAuthEmail: normalizedEmail, clientId },
    select: { id: true, userId: true },
  });

  if (!clientUser) {
    return NextResponse.json({ error: 'user_not_found' }, { status: 404 });
  }

  const user = clientUser.userId
    ? await prisma.user.findUnique({
        where: { id: clientUser.userId },
        select: { id: true, passwordHash: true },
      })
    : null;

  if (!user || user.passwordHash !== null) {
    return NextResponse.json({ error: 'password_already_set' }, { status: 409 });
  }

  await prisma.operatorAction.create({
    data: clientAccessAuditData({ clientId, operatorId: auth.operatorId, action: 'setup_email', loginEmail: normalizedEmail }),
  });
  const token = await mintSetupPasswordToken(prisma, normalizedEmail);
  const setupUrl = `${PORTAL_BASE_URL}/portal/setup-password?email=${encodeURIComponent(normalizedEmail)}&token=${encodeURIComponent(token)}`;

  try {
    await sendSetupPassword({ to: normalizedEmail, setupUrl });
  } catch (err) {
    console.error('[send-setup-email] email send failed:', err);
    return NextResponse.json({ error: 'email_send_failed' }, { status: 500 });
  }

  return NextResponse.json({ ok: true });
}

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
