'use client';

import { usePathname } from 'next/navigation';
import { isPortalPageWithoutNav, type PortalNavOptions } from '@/lib/portal-nav';
import { PortalSidebar } from '@/components/portal/PortalSidebar';

export function PortalSidebarMount({ nav }: { nav?: PortalNavOptions }) {
  const pathname = usePathname() ?? '/portal';
  if (isPortalPageWithoutNav(pathname)) return null;
  // The sidebar is portal-scoped; if the user is on an unrelated path we
  // still want to render the chrome so the layout does not flash.
  return <PortalSidebar pathname={pathname} nav={nav} />;
}
