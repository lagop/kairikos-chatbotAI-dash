import 'server-only';
import { createHmac } from 'node:crypto';
import { rateLimitIpKey } from './client-ip';
import { logError } from './observability';

// =============================================================================
// La IP que se guarda para contar, nunca para identificar.
//
// Una IPv4 tiene 4.300 millones de valores: un sha256 sin clave se deshace
// probándolos todos en minutos, así que lo que lo hace anónimo es la clave.
// Hasta el 26/12/2026 no la había de verdad:
//   - PUBLIC_DRAFT_IP_SALT está declarada y VACÍA en producción, y `??` no salta
//     con una cadena vacía (trampa 4 de CLAUDE.md): la sal era ''.
//   - api/public/intake guardaba el sha256 a secas.
//
// Ahora es un HMAC. La clave es la variable si tiene algo y, si no, una derivada
// del secreto de sesión, que producción sí tiene. Derivada y no el secreto tal
// cual: lo que se calcule aquí no vale para firmar nada más.
//
// El cambio de clave hace que las filas anteriores no casen con las nuevas. Los
// topes que las cuentan son de un día: quien ya hubiera gastado el suyo tiene
// uno más el día del despliegue, y el tope global sigue contando igual.
// =============================================================================

let warned = false;

function ipHashKey(): Buffer | string {
  const own = process.env.PUBLIC_DRAFT_IP_SALT?.trim();
  if (own) return own;
  const secret = process.env.AUTH_SECRET || process.env.NEXTAUTH_SECRET;
  if (secret) return createHmac('sha256', secret).update('kairikos:ip-hash:v1').digest();
  // Solo en local y en los tests: sin secreto de sesión no hay ni login.
  if (!warned && process.env.NODE_ENV === 'production') {
    warned = true;
    logError('ip_hash.no_key', new Error('sin PUBLIC_DRAFT_IP_SALT ni AUTH_SECRET'), {}, 'error');
  }
  return 'kairikos-solo-desarrollo';
}

/** En IPv6 cuenta la línea (/64), no cada dirección: ver rateLimitIpKey. */
export function hashIp(ip: string): string {
  return createHmac('sha256', ipHashKey()).update(rateLimitIpKey(ip)).digest('hex');
}
