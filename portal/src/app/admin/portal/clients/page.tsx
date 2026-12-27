import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { EmptyState } from '@/components/portal/EmptyState';
import { PageHeading } from '@/components/portal/PageHeading';
import { loadActiveProductsByClient } from '@/lib/admin-client-products';
import { listAdminClients } from '@/lib/portal-data';
import { prisma } from '@/lib/prisma';
import { getSession } from '@/lib/session';
import { onboardingStatusLabel, onboardingStatusPillClass } from '@/lib/onboarding-status';
import { adminLoginPathFor } from '@/lib/login-return';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Clientes · Admin',
  description: 'Listado de clientes y su estado en el portal (sólo lectura).',
  alternates: { canonical: '/admin/portal/clients' },
  robots: { index: false, follow: false },
};

export default async function AdminClientsPage(
  props: {
    searchParams: Promise<{ search?: string }>;
  }
) {
  const searchParams = await props.searchParams;
  const session = await getSession();
  if (!session.isOperator) {
    redirect(adminLoginPathFor('/admin/portal/clients'));
  }
  // WP-06 — listAdminClients() has taken a search param since KAIA-13715,
  // but this page never read searchParams.search and passed it through:
  // the search form below submitted a query string the query never used.
  const search = searchParams.search ?? '';
  const clients = await listAdminClients(search);
  const productsByClient = await loadActiveProductsByClient(prisma, clients.map((c) => c.id));
  return (
    <div className="space-y-6">
      <PageHeading
        eyebrow="Operador"
        title="Clientes del portal"
        description="Vista de soporte de sólo lectura. Selecciona un cliente para ver el detalle en su portal."
        actions={
          <>
            {/* WP-XX — los demás destinos del panel (bandejas, ajustes)
                se movieron a la barra lateral persistente
                (components/admin/AdminSidebar.tsx) — este cinturón de
                botones era el único sitio donde vivían antes de eso.
                Lo que queda aquí es específico de esta página: dar de
                alta un cliente, y salir del modo operador. */}
            <Link href="/admin/portal/clients/new" className="btn-primary">+ Nuevo cliente</Link>
            <form action="/api/portal/operator" method="post">
              <input type="hidden" name="mode" value="disable" />
              <input type="hidden" name="return_to" value="/admin/portal/clients" />
              <button type="submit" className="btn-ghost">Salir del modo operador</button>
            </form>
          </>
        }
      />
      <form action="/admin/portal/clients" method="get" className="card flex items-center gap-3 p-3">
        <label htmlFor="search" className="sr-only">
          Buscar cliente
        </label>
        <input
          id="search"
          type="search"
          name="search"
          defaultValue={search}
          placeholder="Buscar por nombre…"
          className="input"
        />
        <button type="submit" className="btn-ghost">
          Buscar
        </button>
      </form>
      {clients.length === 0 ? (
        <EmptyState title="Sin clientes" description="No hay clientes dados de alta en el portal." />
      ) : (
        <section className="card overflow-hidden p-0" aria-label="Listado de clientes">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[820px] text-sm">
              <thead className="bg-kairikos-surface2 text-left text-xs uppercase tracking-wider text-kairikos-muted">
                <tr>
                  <th scope="col" className="px-4 py-3">Cliente</th>
                  <th scope="col" className="px-4 py-3">Email</th>
                  <th scope="col" className="px-4 py-3">Plan</th>
                  <th scope="col" className="px-4 py-3">Productos activos</th>
                  <th scope="col" className="px-4 py-3">Estado</th>
                  <th scope="col" className="px-4 py-3 text-right">Acción</th>
                </tr>
              </thead>
              <tbody>
                {clients.map((c) => (
                  <tr key={c.id} className="border-t border-kairikos-border/60" data-testid="client-row">
                    <td className="px-4 py-3 align-middle">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold">{c.companyName}</span>
                        {/* 26/12/2026 — «Cuenta de demo» y «Cuenta interna» de la ficha. */}
                        {c.isDemo ? (
                          <span
                            className="pill-warning"
                            title="Cuenta de demostración, no un cliente que paga. Se cambia en su ficha."
                            data-testid="client-demo-badge"
                          >
                            Demo
                          </span>
                        ) : null}
                        {c.isInternal ? (
                          <span
                            className="pill-muted"
                            title="Cuenta nuestra, no un cliente que paga. Se cambia en su ficha."
                            data-testid="client-internal-badge"
                          >
                            Interna
                          </span>
                        ) : null}
                      </div>
                      <div className="text-xs text-kairikos-muted">/{c.slug}</div>
                    </td>
                    <td className="px-4 py-3 align-middle" data-testid="client-email">
                      <a
                        href={`mailto:${c.primaryContactEmail}`}
                        className="text-kairikos-accent2 hover:underline"
                      >
                        {c.primaryContactEmail}
                      </a>
                    </td>
                    <td className="px-4 py-3 align-middle capitalize">{c.tier}</td>
                    <td className="px-4 py-3 align-middle" data-testid="client-products">
                      {productsByClient === null ? (
                        <span className="text-kairikos-muted">No disponible</span>
                      ) : productsByClient.has(c.id) ? (
                        <ul className="space-y-0.5">
                          {productsByClient.get(c.id)?.map((p) => (
                            <li key={p.key}>
                              {p.label}
                              {p.count > 1 ? ` ×${p.count}` : ''}
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <span className="text-kairikos-muted">Ninguno</span>
                      )}
                    </td>
                    <td className="px-4 py-3 align-middle">
                      <span
                        className={onboardingStatusPillClass(c.onboardingStatus)}
                        data-testid="client-status"
                        data-status={c.onboardingStatus}
                      >
                        {onboardingStatusLabel(c.onboardingStatus)}
                      </span>
                    </td>
                    <td className="px-4 py-3 align-middle text-right">
                      <Link
                        href={`/admin/portal/${c.id}`}
                        className="text-kairikos-accent2 underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-kairikos-accent2 focus-visible:rounded-sm"
                        data-testid="client-row-action"
                      >
                        Abrir →
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
