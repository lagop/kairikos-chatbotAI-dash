import { redirect } from 'next/navigation';
import { intakeRedirectPath } from '@/lib/intake-redirect';

export const dynamic = 'force-dynamic';

// El formulario se retiró: prometía un correo de acceso que no se enviaba (ver
// lib/intake-redirect.ts). La dirección sigue viva por los enlaces antiguos.
// La ruta POST /api/public/intake se queda como estaba.
export default async function IntakePage(props: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  redirect(intakeRedirectPath(await props.searchParams));
}
