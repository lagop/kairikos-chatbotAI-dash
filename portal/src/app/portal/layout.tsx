import type { ReactNode } from 'react';
import { PortalFooter } from '@/components/portal/PortalFooter';
import { PortalHeader } from '@/components/portal/PortalHeader';
import { PortalSidebarMount } from '@/components/portal/PortalSidebarMount';
import { PageViewTracker } from '@/components/portal/PageViewTracker';
import { ServiceWorkerMount } from '@/components/portal/ServiceWorkerMount';
import { auth } from '../../../auth';
import { prisma, isDatabaseConfigured } from '@/lib/prisma';
import { getSession } from '@/lib/session';
import { resolveClientFromSession } from '@/lib/portal-session';
import { MOCK_CLIENT, DEV_MOCK_CLIENT_BY_EMAIL } from '@/lib/portal-data';
import { findRentalForOwner } from '@/lib/villas/rental';
import { findSiteForOwner } from '@/lib/cartera/site';
import { SkipLink } from '@/components/portal/SkipLink';
import { hasBookingsSection, loadPortalNavProducts } from '@/lib/portal-nav-access';
import type { PortalNavOptions, PortalNavProduct } from '@/lib/portal-nav';

export const dynamic = 'force-dynamic';

// KAIA-2808 / KAIA-2854 — previous versions of this layout called
// `headers()` and `getSession()` to gate child rendering. That caused
// every `/portal/*` and `/admin/portal/*` route to return HTTP 500
// during SSR on Vercel. The fix was to drop session/headers logic
// from the layout and let each page call `requirePortalSession()`
// directly.
//
// KAIA-3921 — we now call `getSession()` (the safe variant that
// returns `{ hasClientAccess: false }` on any throw) to enrich the
// chrome with the user's email. We catch every error and fall back to
// an anonymous chrome so a misconfigured Supabase env cannot 500 the
// layout. Public auth pages still render without a session — the
// page-level guard handles the redirect. The `auth()` fallback below
// covers a signed-in NextAuth session that isn't linked to a
// ChatbotClientUser row (e.g. an operator) — getSession() reports
// hasClientAccess: false for that case, but the chrome should still
// show who's signed in.
//
// WP-04 — businessName used to come from `prisma.portalContext`, a
// model that doesn't exist in schema.prisma (any lookup always threw
// and was silently swallowed, so the company name never rendered for
// anyone). Resolved through the same `resolveClientFromSession()` path
// the client-facing dashboard pages already use instead.
export default async function PortalLayout({ children }: { children: ReactNode }) {
  let email: string | null = null;
  let businessName: string | undefined;
  // La entrada «Reservas de villas» del menú solo sale a quien tiene la
  // contratación (ver portal-nav.ts). Se decide aquí porque el layout es el
  // único sitio que pinta los tres menús.
  let navClientId: string | null = null;
  let showVillas = false;
  // «Cartera», con la misma regla: la entrada sigue en el plazo de baja.
  let showCartera = false;
  let showCitas = false;
  // null = no se sabe, y entonces el menú sale entero (ver portal-nav.ts).
  let navProducts: PortalNavProduct[] | null = null;

  try {
    const session = await getSession();
    if (session.hasClientAccess && session.email) {
      email = session.email;
    } else {
      const nextAuthSession = await auth();
      if (nextAuthSession?.user?.email) {
        email = nextAuthSession.user.email;
      }
    }

    if (email) {
      const resolved = await resolveClientFromSession();
      if (resolved) {
        if (isDatabaseConfigured && resolved.source !== 'mock_dev') {
          const client = await prisma.chatbotClient.findUnique({
            where: { id: resolved.clientId },
            select: { companyName: true },
          });
          businessName = client?.companyName ?? undefined;
          navClientId = resolved.clientId;
        } else {
          const mock = DEV_MOCK_CLIENT_BY_EMAIL.get(resolved.email.toLowerCase()) ?? MOCK_CLIENT;
          businessName = mock.companyName ?? undefined;
        }
      }
    }
  } catch (err) {
    console.error('[portal] layout session lookup crashed:', err);
  }

  // Aparte de lo de arriba: si una lectura falla, el menú sale sin esa entrada y el
  // resto de la cabecera (correo, nombre del negocio) no se pierde con ella.
  // La regla es la misma del panel —findRentalForOwner—, así que la entrada
  // sigue durante el plazo de gracia de una baja, que es cuando el dueño
  // tiene que poder entrar a descargar sus datos, y desaparece al cerrarse.
  if (navClientId) {
    const clientId = navClientId;
    // A la vez y cada una por su cuenta: esto corre en todas las páginas, y que
    // falle una no puede llevarse las demás.
    const [villas, cartera, citas, products] = await Promise.allSettled([
      findRentalForOwner(prisma, clientId),
      findSiteForOwner(prisma, clientId),
      hasBookingsSection(prisma, clientId),
      loadPortalNavProducts(prisma, clientId),
    ]);
    for (const [name, result] of Object.entries({ villas, cartera, citas, products })) {
      if (result.status === 'rejected') console.error(`[portal] layout ${name} lookup crashed:`, result.reason);
    }
    showVillas = villas.status === 'fulfilled' && villas.value !== null;
    showCartera = cartera.status === 'fulfilled' && cartera.value !== null;
    navProducts = products.status === 'fulfilled' ? products.value : null;
    // La pantalla de citas pide el chatbot contratado; sin él, la entrada
    // llevaría a un aviso.
    showCitas = citas.status === 'fulfilled' && citas.value && (navProducts?.includes('chatbot') ?? true);
  }

  const nav: PortalNavOptions = { villas: showVillas, cartera: showCartera, citas: showCitas, products: navProducts };

  return (
    <div className="flex min-h-screen flex-col">
      <SkipLink />
      <PortalHeader email={email} businessName={businessName} nav={nav} />
      <div className="mx-auto flex w-full max-w-page flex-1">
        <PortalSidebarMount nav={nav} />
        {/* min-w-0: un hijo flex no baja de lo que mide su contenido, y una línea
            larga (el código del chat, en Canales) ensanchaba la página entera. */}
        <main id="contenido" tabIndex={-1} className="w-full min-w-0 focus:outline-none flex-1 px-4 py-6 sm:px-6 sm:py-8">
          {children}
        </main>
      </div>
      <PortalFooter />
      <PageViewTracker />
      {/* Fase 5a — registra el service worker con ámbito /portal. No pinta
          nada; la invitación a instalar vive en InstallPrompt.tsx, que solo
          se monta donde hay uso diario. */}
      <ServiceWorkerMount />
    </div>
  );
}
