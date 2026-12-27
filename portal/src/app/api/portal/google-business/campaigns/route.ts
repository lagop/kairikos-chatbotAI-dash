import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { prisma, isDatabaseConfigured } from '@/lib/prisma';
import { resolveReviewConnection } from '@/lib/review-locations';
import { resolveClientFromSession } from '@/lib/portal-session';
import { getSession } from '@/lib/session';
import { hasGoogleBusinessConnectAccess } from '@/lib/google-business';
import {
  containsUrl,
  createCampaignWithRequests,
  isConsentBasis,
  MAX_RECIPIENT_NAME_LENGTH,
  MAX_RECIPIENTS_PER_CAMPAIGN,
  RECIPIENT_REPEAT_DAYS,
  type CreateCampaignResult,
} from '@/lib/review-request-campaign';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

// El nombre sale tal cual en un correo nuestro («Hola X,»): corto y sin
// enlaces, o el formulario sirve para mandar publicidad de otro.
const RecipientSchema = z.object({
  email: z.string().trim().max(254).email('hay un email que no es válido'),
  name: z
    .string()
    .trim()
    .max(MAX_RECIPIENT_NAME_LENGTH, `hay un nombre de más de ${MAX_RECIPIENT_NAME_LENGTH} caracteres`)
    .refine((v) => !containsUrl(v), 'los nombres no pueden llevar enlaces')
    .optional(),
});

const BodySchema = z.object({
  // Fase 3 — a qué local pide reseñas esta campaña. Opcional: con un solo
  // local se resuelve el suyo.
  connectionId: z.string().uuid().optional(),
  name: z.string().trim().min(1, 'falta el nombre de la campaña').max(120, 'el nombre de la campaña es demasiado largo'),
  consentBasis: z.string().refine(isConsentBasis, { message: 'elige la base de consentimiento' }),
  recipients: z
    .array(RecipientSchema)
    .min(1, 'falta al menos un destinatario')
    .max(MAX_RECIPIENTS_PER_CAMPAIGN, `son como mucho ${MAX_RECIPIENTS_PER_CAMPAIGN} destinatarios por campaña`),
});

/** «Línea 3 (ana@…): …»: con 200 líneas pegadas, sin decir cuál no se
 *  encuentra la que falla. */
function invalidDetail(error: z.ZodError): string {
  const issue = error.issues[0];
  if (!issue) return 'Revisa los datos de la campaña.';
  const where = issue.path[0] === 'recipients' && typeof issue.path[1] === 'number' ? `Línea ${issue.path[1] + 1}: ` : '';
  return `${where}${issue.message}.`;
}

function failureDetail(result: Extract<CreateCampaignResult, { ok: false }>): string {
  switch (result.error) {
    case 'daily_limit':
      return `Puedes enviar ${result.limit} invitaciones al día y hoy te quedan ${result.remaining}. Quita destinatarios o sigue mañana.`;
    case 'monthly_limit':
      return `Puedes enviar ${result.limit} invitaciones cada 30 días y te quedan ${result.remaining}.`;
    case 'all_recipients_skipped':
      return `No se ha enviado nada: a todos los de la lista ya les escribiste en los últimos ${RECIPIENT_REPEAT_DAYS} días o han pedido no recibir más correos.`;
    case 'no_review_url':
      return 'Google todavía no nos da el enlace de reseñas de tu ficha. Inténtalo más tarde.';
    case 'no_recipients':
      return 'Falta al menos un destinatario.';
  }
}

const FAILURE_STATUS: Record<Extract<CreateCampaignResult, { ok: false }>['error'], number> = {
  daily_limit: 429,
  monthly_limit: 429,
  all_recipients_skipped: 409,
  no_review_url: 503,
  no_recipients: 400,
};

/**
 * WP-22b — GET/POST /api/portal/google-business/campaigns
 *
 * POST creates a campaign and sends the same invitation to every
 * recipient in the request — there is no per-recipient branching
 * anywhere in this route (the AC's "misma invitación a todos por
 * igual"). Capped at MAX_RECIPIENTS_PER_CAMPAIGN because sending happens
 * synchronously within the request; los topes por día y mes, los 90 días sin
 * repetir y las bajas los aplica el lib, que es común a las tres fuentes.
 */
export async function POST(req: NextRequest) {
  const session = await getSession();
  if (!session.hasClientAccess) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  const resolved = await resolveClientFromSession();
  if (!resolved) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  if (!isDatabaseConfigured || resolved.source !== 'database') {
    return NextResponse.json({ error: 'service_unavailable', detail: 'not_available_in_dev_mode' }, { status: 503 });
  }

  const hasAccess = await hasGoogleBusinessConnectAccess(resolved.clientId);
  if (!hasAccess) return NextResponse.json({ error: 'forbidden' }, { status: 403 });

  const body = BodySchema.safeParse(await req.json().catch(() => null));
  if (!body.success) {
    return NextResponse.json(
      { error: 'invalid_body', detail: invalidDetail(body.error), details: body.error.flatten() },
      { status: 400 },
    );
  }

  // Fase 3 — una campaña pide reseñas PARA UN LOCAL: su enlace de reseña
  // (reviewUrl) es el de esa ubicación concreta, así que mandar el del
  // local equivocado manda a los clientes a valorar otra tienda.
  const connection = await resolveReviewConnection(prisma, resolved.clientId, body.data.connectionId);
  if (!connection) {
    return NextResponse.json({ error: body.data.connectionId ? 'not_connected' : 'location_required' }, { status: 404 });
  }

  const client = await prisma.chatbotClient.findUnique({
    where: { id: resolved.clientId },
    select: { companyName: true, name: true },
  });
  const businessName = client?.companyName ?? client?.name ?? 'Nuestro negocio';

  const result = await createCampaignWithRequests({
    connection,
    businessName,
    campaignName: body.data.name,
    consentBasis: body.data.consentBasis,
    recipients: body.data.recipients.map((r) => ({ recipient: r.email, name: r.name ?? null })),
  });

  if (!result.ok) {
    return NextResponse.json({ ...result, detail: failureDetail(result) }, { status: FAILURE_STATUS[result.error] });
  }
  return NextResponse.json(result, { status: 201 });
}

export async function GET() {
  const session = await getSession();
  if (!session.hasClientAccess) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  const resolved = await resolveClientFromSession();
  if (!resolved) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  if (!isDatabaseConfigured || resolved.source !== 'database') return NextResponse.json([]);

  const hasAccess = await hasGoogleBusinessConnectAccess(resolved.clientId);
  if (!hasAccess) return NextResponse.json({ error: 'forbidden' }, { status: 403 });

  const campaigns = await prisma.reviewRequestCampaign.findMany({
    where: { clientId: resolved.clientId },
    orderBy: { createdAt: 'desc' },
    include: { requests: { select: { status: true, clickedAt: true } } },
  });

  return NextResponse.json(
    campaigns.map((c) => ({
      id: c.id,
      name: c.name,
      status: c.status,
      createdAt: c.createdAt,
      totalRequests: c.requests.length,
      sent: c.requests.filter((r) => r.status === 'sent').length,
      failed: c.requests.filter((r) => r.status === 'failed').length,
      clicked: c.requests.filter((r) => r.clickedAt !== null).length,
    })),
  );
}
