import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { prisma } from '@/lib/prisma';
import { getSession } from '@/lib/session';
import { PageHeading } from '@/components/portal/PageHeading';
import { LaunchPanel } from '@/components/admin/LaunchPanel';
import { adminLoginPathFor } from '@/lib/login-return';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Lanzamiento · Admin',
  description: 'Qué se puede contratar ya y quién espera a que se abra el resto.',
  alternates: { canonical: '/admin/portal/settings/launch' },
  robots: { index: false, follow: false },
};

export default async function AdminLaunchPage() {
  const session = await getSession();
  if (!session.isOperator) redirect(adminLoginPathFor('/admin/portal/settings/launch'));

  const [products, interests] = await Promise.all([
    prisma.product.findMany({
      where: { isActive: true, kind: { in: ['plan', 'addon'] } },
      orderBy: [{ launchPending: 'desc' }, { code: 'asc' }, { priceCents: 'asc' }],
      select: { id: true, name: true, launchPending: true, _count: { select: { launchInterests: true } } },
    }),
    prisma.launchInterest.findMany({
      orderBy: { createdAt: 'desc' },
      take: 500,
      select: { id: true, name: true, businessName: true, email: true, createdAt: true, product: { select: { name: true } } },
    }),
  ]);

  return (
    <div className="space-y-6">
      <PageHeading
        eyebrow="Operador"
        title="Lanzamiento"
        description="Lo que está en lanzamiento se anuncia con su precio, pero nadie puede pagarlo: deja un correo y le avisas tú."
      />
      <LaunchPanel
        products={products.map((p) => ({
          id: p.id,
          name: p.name,
          launchPending: p.launchPending,
          interested: p._count.launchInterests,
        }))}
        interests={interests.map((i) => ({
          id: i.id,
          name: i.name,
          businessName: i.businessName,
          email: i.email,
          productName: i.product.name,
          createdAt: i.createdAt.toISOString(),
        }))}
      />
    </div>
  );
}
