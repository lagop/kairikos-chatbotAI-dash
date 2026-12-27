// =============================================================================
// La URL pública del portal, sin barra final.
//
// Con `||` y no con `??`: docker-compose declara NEXT_PUBLIC_PORTAL_URL aunque
// esté vacía, y una variable declarada y vacía no es lo mismo que ausente
// (trampa 4 de CLAUDE.md). Y el valor por defecto es el dominio real: hasta el
// 26/12/2026 nueve módulos caían en portal.kairikos punto com, que no existe.
// portal-base-url.test.ts impide que vuelva.
// =============================================================================

export const PORTAL_URL_POR_DEFECTO = 'https://portal.kairikos.cloud';

/**
 * `enLocal`: a dónde caer fuera de producción cuando falta la variable. Lo usan
 * las vueltas de OAuth y los enlaces de alta, que en el equipo de quien
 * desarrolla tienen que volver a su propio servidor. En producción no cuenta.
 */
export function portalBaseUrl(enLocal?: string): string {
  const porDefecto = enLocal && process.env.NODE_ENV !== 'production' ? enLocal : PORTAL_URL_POR_DEFECTO;
  return (process.env.NEXT_PUBLIC_PORTAL_URL?.trim() || porDefecto).replace(/\/+$/, '');
}
