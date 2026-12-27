import type { Metadata } from 'next';
import { PackCouponsPanel } from '@/components/portal/PackCouponsPanel';
import { listPackCoupons } from '@/lib/pack-discounts';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { prisma } from '@/lib/prisma';
import { getSession } from '@/lib/session';
import { PageHeading } from '@/components/portal/PageHeading';
import { getStripeCredentialStatus } from '@/lib/stripe-credentials';
import { StripeCatalogSettingsPanel } from '@/components/portal/StripeCatalogSettingsPanel';
import { PromotionCodesPanel } from '@/components/admin/PromotionCodesPanel';
import { adminLoginPathFor } from '@/lib/login-return';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Stripe · Admin',
  description: 'Credenciales de Stripe y precios del catálogo de productos.',
  alternates: { canonical: '/admin/portal/settings/billing' },
  robots: { index: false, follow: false },
};

export default async function AdminBillingSettingsPage() {
  const session = await getSession();
  if (!session.isOperator) {
    redirect(adminLoginPathFor('/admin/portal/settings/billing'));
  }

  const [credentials, productRows] = await Promise.all([
    getStripeCredentialStatus(),
    prisma.product.findMany({
      // Inactive products are listed too. Bootstrapping a product on
      // Stripe has to be possible BEFORE it goes on sale — filtering
      // them out here forced the operator to expose a product to
      // clients in order to be allowed to give it prices, leaving a
      // window where the checkout returns 502.
      orderBy: [{ isActive: 'desc' }, { code: 'asc' }, { priceCents: 'asc' }],
      select: {
        id: true,
        code: true,
        tier: true,
        name: true,
        isActive: true,
        priceCents: true,
        setupFeeCents: true,
        currency: true,
        stripeProductId: true,
        stripeRecurringPriceId: true,
        stripeSetupPriceId: true,
        stripeAnnualPriceId: true,
        kind: true,
        stripePriceMode: true,
        selfServeEligible: true,
      },
    }),
  ]);
  // stripePriceMode is a free-form column ('test' | 'live' | NULL by
  // convention, enforced by stripe-catalog.ts on write) — narrow it here
  // for the client component's stricter StripeMode type.
  function narrowMode(value: string | null): 'test' | 'live' | null {
    return value === 'test' || value === 'live' ? value : null;
  }
  // Plan de precios del 01/10/2026 — los cupones de los packs de productos.
  const packCoupons = await listPackCoupons(prisma);
  const products = productRows.map((p) => ({ ...p, stripePriceMode: narrowMode(p.stripePriceMode) }));
  // Solo los tiers con alta real en Stripe: los demás no tienen nada que
  // un código pueda anular (ver stripe-promotions.ts).
  const waivableProducts = productRows
    // Solo planes: un código que anulara la «alta» de un pack lo regalaría.
    .filter((p) => p.isActive && p.kind === 'plan' && p.stripeProductId && p.stripeSetupPriceId && p.setupFeeCents > 0)
    .map((p) => ({ id: p.id, name: p.name, setupFeeCents: p.setupFeeCents, currency: p.currency }));

  return (
    <div className="space-y-6">
      <PageHeading
        eyebrow="Operador"
        title="Stripe"
        description="Guarda tu clave de Stripe y crea o cambia los precios del catálogo directamente desde aquí, sin tocar el Dashboard de Stripe."
        actions={
          <Link href="/admin/portal/clients" className="btn-ghost">
            ← Volver a clientes
          </Link>
        }
      />
      <StripeCatalogSettingsPanel initialCredentials={credentials} initialProducts={products} />
      {credentials.activeMode ? <PromotionCodesPanel products={waivableProducts} /> : null}
      {credentials.activeMode ? <PackCouponsPanel coupons={packCoupons} /> : null}
    </div>
  );
}
