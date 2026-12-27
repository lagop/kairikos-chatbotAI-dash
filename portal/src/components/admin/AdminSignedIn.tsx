'use client';

import type { ReactNode } from 'react';
import { usePathname } from 'next/navigation';
import { isAdminPageWithoutNav } from '@/lib/admin-nav';

/** Lo que solo tiene sentido con la sesión de operador abierta (el menú, «Salir»).
 *  El layout de /admin envuelve también las pantallas de acceso. */
export function AdminSignedIn({ children }: { children: ReactNode }) {
  return isAdminPageWithoutNav(usePathname() ?? '/admin/portal') ? null : <>{children}</>;
}
