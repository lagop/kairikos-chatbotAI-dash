// =============================================================================
// La IP del visitante, para los límites de intentos.
//
// Hasta el 22/09/2026 cada limitador leía la PRIMERA entrada de
// X-Forwarded-For. Esa entrada la escribe el propio cliente: Traefik (y el
// nginx del perfil alternativo) añaden la IP real AL FINAL de lo que llegó.
// Cambiándola en cada petición, el límite por IP no se alcanzaba nunca.
//
// Orden de confianza: X-Real-Ip, que el proxy pone con la IP que ve él; si no
// está, la ÚLTIMA entrada de X-Forwarded-For, que es la que añadió el proxy.
// Solo vale con la app detrás del proxy: si el puerto de la app se publica
// hacia fuera, cualquiera puede mandar estas cabeceras directamente (ver el
// bloque `ports` de docker-compose.yml).
// =============================================================================

/**
 * La IP como clave de un límite. En IPv6 a cada casa se le da un /64 entero:
 * contando direcciones sueltas, quien ataca cambia de IP en cada petición sin
 * salir de su línea y el límite no se alcanza nunca. En IPv4, tal cual.
 */
export function rateLimitIpKey(ip: string): string {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped) return mapped[1];
  if (!ip.includes(':')) return ip;
  const [head, tail] = ip.toLowerCase().split('%')[0].split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups =
    tail === undefined ? left : [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
  return `${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '')).join(':')}::/64`;
}

export function clientIpFromHeaders(headers: Headers): string {
  const realIp = headers.get('x-real-ip')?.trim();
  if (realIp) return realIp;
  const forwarded = headers.get('x-forwarded-for');
  if (forwarded) {
    const last = forwarded.split(',').map((part) => part.trim()).filter(Boolean).pop();
    if (last) return last;
  }
  return 'unknown';
}
