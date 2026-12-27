import 'server-only';
import { NextResponse } from 'next/server';
import { InMemoryRateLimiter } from '@/lib/operator-crypto';
import { rateLimitIpKey } from '@/lib/client-ip';

// =============================================================================
// Reserva propia para villas — lo común de las rutas públicas del widget.
//
// Abiertas a internet y con CORS «*»: las llama el navegador de cada visitante
// desde la web del cliente, cuyo dominio no se conoce de antemano (misma
// postura que /api/public/channels/web/*). El token vil_… es la única
// credencial y no es un secreto.
//
// La lectura se cuenta por token y no por IP: detrás de una IP puede haber una
// oficina entera, y es holgada (frena bucles).
//
// El envío, por IP y por web (26/12/2026). Solo por web, veinte formularios
// vacíos desde un ordenador dejaban a la villa una hora sin poder recibir
// ninguna solicitud. Ahora el que ataca se topa antes con el suyo, y el de la
// web es bastante más alto que lo que cabe desde una sola IP.
// =============================================================================

export const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Max-Age': '86400',
};

const readLimiter = new InMemoryRateLimiter(60 * 1000);
const writeLimiter = new InMemoryRateLimiter(60 * 60 * 1000);
export const READS_PER_MINUTE = 240;
/** Solicitudes por web y hora: acota los correos que salen si atacan desde
 *  muchas IP. Una villa no recibe sesenta solicitudes reales en una hora. */
export const REQUESTS_PER_HOUR = 60;
/** Solicitudes por IP y hora, en una web. Da para probar varias fechas. */
export const REQUESTS_PER_IP_HOUR = 8;
/** Y sumando todas las webs: los tokens son públicos, se pueden juntar. */
export const REQUESTS_PER_IP_HOUR_ALL_SITES = 20;

export function allowRead(token: string): boolean {
  return readLimiter.check(`villas-read:${token}`, READS_PER_MINUTE);
}

export function allowWrite(token: string, clientIp: string): boolean {
  const ip = rateLimitIpKey(clientIp);
  // El de la web, el último: lo que ya se ha parado por IP no lo gasta.
  return (
    writeLimiter.check(`villas-write-ip:${ip}`, REQUESTS_PER_IP_HOUR_ALL_SITES) &&
    writeLimiter.check(`villas-write-ip:${ip}:${token}`, REQUESTS_PER_IP_HOUR) &&
    writeLimiter.check(`villas-write:${token}`, REQUESTS_PER_HOUR)
  );
}

export function corsJson(body: unknown, status = 200, extra: Record<string, string> = {}) {
  return NextResponse.json(body, { status, headers: { ...CORS_HEADERS, ...extra } });
}

export function corsPreflight() {
  return new NextResponse(null, { status: 204, headers: CORS_HEADERS });
}

/** Lee un entero de la query con límites; fuera de rango o ausente, `fallback`. */
export function intParam(value: string | null, fallback: number, min: number, max: number): number {
  if (value === null || value.trim() === '') return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) return fallback;
  return n;
}
