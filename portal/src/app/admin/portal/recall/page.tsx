import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { EmptyState } from '@/components/portal/EmptyState';
import { PageHeading } from '@/components/portal/PageHeading';
import { prisma, isDatabaseConfigured } from '@/lib/prisma';
import { getSession } from '@/lib/session';
import { listRecallQueue, isStuck, stuckThresholdDays, type RecallQueueRow } from '@/lib/recall';
import { templateApprovalByConnection, type TemplateApprovalSummary } from '@/lib/recall-templates';
import { listNumbersOfCancelledClients, type CancelledClientNumber } from '@/lib/recall-numbers';
import { RecallReleaseNumberButton } from '@/components/admin/RecallReleaseNumberButton';
import { RecallBuyNumberButton } from '@/components/admin/RecallBuyNumberButton';
import { adminLoginPathFor } from '@/lib/login-return';

const TEMPLATE_STATUS_LABEL: Record<string, string> = {
  REJECTED: 'rechazada',
  PAUSED: 'pausada por Meta',
  DISABLED: 'desactivada por Meta',
  SUBMIT_FAILED: 'no se pudo enviar',
};

/** Cuántas plantillas tiene aprobadas, cuál falta y por qué. Solo lectura:
 *  el dato lo sincroniza el cron cada ~5 minutos desde Meta. */
function TemplateApproval({ summary }: { summary: TemplateApprovalSummary }) {
  const { required, optional, requiredNotSubmitted, problems } = summary;
  const done = required.approved === required.total;
  return (
    <div className="space-y-1 border-t border-kairikos-border pt-3 text-xs" data-testid="recall-queue-templates">
      <p>
        <span className={done ? 'text-kairikos-success' : 'text-kairikos-text'} data-testid="recall-queue-templates-required">
          Plantillas obligatorias: {required.approved}/{required.total} aprobadas
        </span>
        <span className="text-kairikos-muted">
          {required.pending > 0 ? ` · ${required.pending} en revisión` : ''}
          {requiredNotSubmitted.length > 0 ? ` · ${requiredNotSubmitted.length} sin enviar` : ''}
          {` · opcionales ${optional.approved}/${optional.total}`}
        </span>
      </p>
      {problems.length > 0 ? (
        <ul className="space-y-0.5 text-kairikos-danger" data-testid="recall-queue-templates-problems">
          {problems.map((p) => (
            <li key={`${p.name}@${p.languageCode}`}>
              <span className="font-mono">{p.name}</span>
              {/* Las traducciones (15/11/2026) comparten nombre con la española. */}
              {p.languageCode !== 'es' ? <span className="font-mono"> ({p.languageCode})</span> : null}{' '}
              {TEMPLATE_STATUS_LABEL[p.status] ?? p.status}
              {p.required ? ' (obligatoria: para el alta)' : ''}
              {p.reason ? ` — ${p.reason}` : ''}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Altas de llamadas · Admin',
  description: 'Clientes de recuperación de llamadas que todavía no están activos.',
  alternates: { canonical: '/admin/portal/recall' },
  robots: { index: false, follow: false },
};

// =============================================================================
// WP-XX — the queue this whole product needs a portal for.
//
// The known failure mode of the 'recall' product is not technical: the
// client pays, gets distracted, never dials the three MMI forwarding
// codes on his handset, and cancels at three weeks saying it did nothing.
// Nothing in the pipeline detects that on its own, because from the
// system's point of view everything is fine — it is simply waiting.
//
// So this page is deliberately about WHO IS WAITING ON WHOM, and the
// stale thresholds differ per state for that reason: a client who hasn't
// signed gets chased the next day, while Meta's own template review queue
// gets four before anyone calls it late.
// =============================================================================

const STATUS_LABEL: Record<string, string> = {
  paid: 'Pagado, sin contrato',
  contract_signed: 'Contrato firmado',
  meta_connected: 'WhatsApp conectado',
  number_assigned: 'Número asignado',
  templates_approved: 'Esperando plantillas de Meta',
  forwarding_pending: 'Esperando el desvío del cliente',
  forwarding_verified: 'Desvío verificado, sin activar',
};

/** Who the next move belongs to. The operator's whole triage question. */
const WAITING_ON: Record<string, string> = {
  paid: 'cliente',
  contract_signed: 'cliente',
  meta_connected: 'cliente',
  number_assigned: 'nosotros',
  templates_approved: 'Meta',
  forwarding_pending: 'cliente',
  forwarding_verified: 'nosotros',
};

const DATE_FORMAT = new Intl.DateTimeFormat('es-ES', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });

function daysSince(date: Date): number {
  return Math.floor((Date.now() - date.getTime()) / (24 * 60 * 60 * 1000));
}

function RecallQueueCard({ row, templates }: { row: RecallQueueRow; templates: TemplateApprovalSummary | null }) {
  const stuck = isStuck(row.status, row.since);
  const threshold = stuckThresholdDays(row.status);
  return (
    <li className="card space-y-3" data-testid="recall-queue-row" data-status={row.status} data-stuck={String(stuck)}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="text-xs uppercase tracking-wider text-kairikos-muted">{row.clientEmail}</p>
          <h3 className="mt-1 text-base font-semibold">{row.clientName}</h3>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className={stuck ? 'pill-warning' : 'pill-muted'}>
            {STATUS_LABEL[row.status] ?? row.status}
          </span>
          {stuck ? (
            <span className="pill-danger" data-testid="recall-queue-stuck-badge">
              Parado hace {daysSince(row.since)} días
            </span>
          ) : null}
        </div>
      </div>

      <p className="text-sm text-kairikos-muted">
        Esperando a <span className="font-medium text-kairikos-text">{WAITING_ON[row.status] ?? '—'}</span>
        {threshold !== null ? ` · se marca como parado a los ${threshold} ${threshold === 1 ? 'día' : 'días'}` : ''}
      </p>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-kairikos-border pt-3 text-xs text-kairikos-muted">
        <span>
          {row.e164 ? `Número ${row.e164}` : 'Sin número asignado'}
          {row.hasGreeting ? ' · locución grabada' : ' · sin locución'}
          {` · desde el ${DATE_FORMAT.format(row.since)}`}
        </span>
        <Link
          href={`/admin/portal/${row.clientId}?product=recall`}
          className="underline hover:text-kairikos-text"
          data-testid="recall-queue-view-client"
        >
          Ver cliente →
        </Link>
      </div>

      {templates ? <TemplateApproval summary={templates} /> : null}
    </li>
  );
}

const DAY_FORMAT = new Intl.DateTimeFormat('es-ES', { day: 'numeric', month: 'short', year: 'numeric' });

/** 26/11/2026 — números de clientes dados de baja: Twilio los sigue cobrando y
 *  la baja de sus datos espera a que se liberen (lib/client-data-exit.ts). */
function CancelledNumbers({ rows }: { rows: CancelledClientNumber[] }) {
  return (
    <section className="space-y-3" aria-labelledby="recall-cancelled-numbers-title" data-testid="recall-cancelled-numbers">
      <div>
        <h2 id="recall-cancelled-numbers-title" className="text-lg font-semibold">
          Números de clientes dados de baja
        </h2>
        <p className="mt-1 text-sm text-kairikos-muted">
          Siguen asignados, Twilio los sigue cobrando y las llamadas de estos clientes no se borran hasta que se liberen.
        </p>
      </div>
      <ul className="space-y-3">
        {rows.map((n) => (
          <li key={n.id} className="card space-y-2" data-testid="recall-cancelled-number">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <p className="text-xs uppercase tracking-wider text-kairikos-muted">{n.clientEmail}</p>
                <h3 className="mt-1 text-base font-semibold">{n.clientName}</h3>
                <p className="mt-1 text-sm">
                  <span className="font-mono">{n.e164}</span>
                  <span className="text-kairikos-muted">
                    {n.cancelledAt ? ` · de baja desde el ${DAY_FORMAT.format(n.cancelledAt)}` : ''}
                  </span>
                </p>
              </div>
              <Link href={`/admin/portal/${n.clientId}`} className="text-xs underline hover:text-kairikos-text">
                Ver cliente →
              </Link>
            </div>
            {n.lastError ? (
              <p className="text-xs text-kairikos-danger">Último fallo de Twilio al liberarlo: {n.lastError}</p>
            ) : null}
            <RecallReleaseNumberButton numberId={n.id} e164={n.e164} />
          </li>
        ))}
      </ul>
    </section>
  );
}

interface PoolNumber {
  id: string;
  e164: string;
  status: string;
  lastError: string | null;
  clientName: string | null;
}

const POOL_STATUS_LABEL: Record<string, string> = {
  available: 'libre',
  assigned: 'asignado',
};

/** 21/12/2026 — el pool de números: comprar uno nuevo y ver los que siguen
 *  activos en Twilio, con su botón para liberarlos. Antes solo se podía
 *  comprar con un fetch a mano y solo se veían los de clientes de baja. */
function NumberPool({ rows }: { rows: PoolNumber[] }) {
  return (
    <section className="space-y-3" aria-labelledby="recall-pool-title" data-testid="recall-pool">
      <div>
        <h2 id="recall-pool-title" className="text-lg font-semibold">
          Números de Llamadas
        </h2>
        <p className="mt-1 text-sm text-kairikos-muted">
          Se compran con la credencial y el paquete regulatorio de Ajustes → Telefonía, y quedan ya conectados al
          contestador. Cada número se cobra cada mes hasta que se libere.
        </p>
      </div>
      <div className="card">
        <RecallBuyNumberButton />
      </div>
      {rows.length > 0 ? (
        <ul className="space-y-3">
          {rows.map((n) => (
            <li key={n.id} className="card space-y-2" data-testid="recall-pool-number">
              <p className="text-sm">
                <span className="font-mono">{n.e164}</span>
                <span className="text-kairikos-muted">
                  {' · '}
                  {POOL_STATUS_LABEL[n.status] ?? n.status}
                  {n.clientName ? ` · ${n.clientName}` : ''}
                </span>
              </p>
              {n.lastError ? <p className="text-xs text-kairikos-danger">Último fallo de Twilio: {n.lastError}</p> : null}
              <RecallReleaseNumberButton numberId={n.id} e164={n.e164} />
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

export default async function AdminRecallQueuePage() {
  const session = await getSession();
  if (!session.isOperator) {
    redirect(adminLoginPathFor('/admin/portal/recall'));
  }

  let rows: RecallQueueRow[] = [];
  let templates = new Map<string, TemplateApprovalSummary>();
  let cancelledNumbers: CancelledClientNumber[] = [];
  let pool: PoolNumber[] = [];
  if (isDatabaseConfigured) {
    pool = (
      await prisma.virtualNumber.findMany({
        where: { status: { not: 'released' } },
        orderBy: { provisionedAt: 'asc' },
        select: {
          id: true,
          e164: true,
          status: true,
          lastError: true,
          subscription: { select: { client: { select: { companyName: true, name: true } } } },
        },
      })
    ).map((n) => ({
      id: n.id,
      e164: n.e164,
      status: n.status,
      lastError: n.lastError,
      clientName: n.subscription?.client.companyName ?? n.subscription?.client.name ?? null,
    }));
    rows = await listRecallQueue(prisma);
    cancelledNumbers = await listNumbersOfCancelledClients(prisma);
    templates = await templateApprovalByConnection(
      prisma,
      rows.map((r) => r.metaConnectionId).filter((id): id is string => id !== null),
    );
  }

  // Sorted so the ones needing a call today come first; the query already
  // returns oldest-first within that. Done here rather than in SQL because
  // "stuck" is a per-state threshold, not a single date comparison.
  const sorted = [...rows].sort((a, b) => {
    const aStuck = isStuck(a.status, a.since);
    const bStuck = isStuck(b.status, b.since);
    if (aStuck !== bStuck) return aStuck ? -1 : 1;
    return a.since.getTime() - b.since.getTime();
  });
  const stuckCount = sorted.filter((row) => isStuck(row.status, row.since)).length;

  return (
    <div className="space-y-6">
      <div className="text-sm text-kairikos-muted">
        <Link href="/admin/portal/clients" className="hover:text-kairikos-text">← Volver al listado</Link>
      </div>
      <PageHeading
        eyebrow="Operador"
        title="Altas de recuperación de llamadas"
        description="Clientes que ya pagan pero cuyo servicio todavía no contesta llamadas."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {stuckCount > 0 ? (
              <span className="pill-danger" data-testid="recall-queue-stuck-count">
                {stuckCount} {stuckCount === 1 ? 'parado' : 'parados'}
              </span>
            ) : null}
            {/* La herramienta de venta vive aquí y no en la ficha de un
                cliente: se usa con prospectos que todavía no lo son. */}
            <Link href="/admin/portal/recall/diagnostico" className="btn-ghost" data-testid="recall-diagnostic-link">
              Diagnóstico de un fichero
            </Link>
          </div>
        }
      />

      {!isDatabaseConfigured ? (
        <EmptyState title="Modo de demostración" description="Esta vista necesita una base de datos configurada." />
      ) : sorted.length === 0 ? (
        <EmptyState
          title="Ningún alta en curso"
          description="Cuando un cliente contrate el producto, su alta aparecerá aquí hasta que el servicio esté activo."
        />
      ) : (
        <ul className="space-y-4" data-testid="recall-queue-list">
          {sorted.map((row) => (
            <RecallQueueCard
              key={row.subscriptionId}
              row={row}
              templates={row.metaConnectionId ? (templates.get(row.metaConnectionId) ?? null) : null}
            />
          ))}
        </ul>
      )}

      {cancelledNumbers.length > 0 ? <CancelledNumbers rows={cancelledNumbers} /> : null}

      {isDatabaseConfigured ? <NumberPool rows={pool} /> : null}
    </div>
  );
}
