import { safeInternalPath } from './safe-redirect';

// =============================================================================
// 18/12/2026 — volver a donde ibas después de iniciar sesión.
//
// Los avisos por correo enlazan a una conversación o a una solicitud concreta.
// Quien los abría sin sesión pasaba por el acceso y acababa en la portada:
// requirePortalSession no decía a dónde iba, y el formulario no miraba el
// `?next=` que otras páginas sí mandaban. Desde que los correos a negocios de
// salud no llevan datos (#481), ese enlace es la única forma de leer el aviso.
// =============================================================================

const LOGIN = '/portal/login';
const HOME = '/portal';

function isPortalPage(path: string): boolean {
  return /^\/portal(?:[/?#]|$)/.test(path) && !/^\/portal\/(?:login|sin-acceso)(?:[/?#]|$)/.test(path);
}

/** La página de acceso, recordando la ruta pedida si es una del portal. */
export function loginPathFor(pathname: string | null | undefined): string {
  const path = safeInternalPath(pathname, HOME);
  return isPortalPage(path) && path !== HOME ? `${LOGIN}?next=${encodeURIComponent(path)}` : LOGIN;
}

/** A dónde ir al entrar. `hash` es el de la propia página de acceso: el
 *  navegador lo conserva en la redirección, y `#solicitud-…` viaja así. */
export function afterLoginPath(next: string | null, hash = ''): string {
  const path = safeInternalPath(next, HOME);
  if (!isPortalPage(path) || path === HOME) return HOME;
  return path.includes('#') ? path : `${path}${hash}`;
}
