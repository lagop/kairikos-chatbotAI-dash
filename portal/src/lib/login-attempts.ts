// =============================================================================
// Intentos de entrada: frenar la fuerza bruta sin regalar un botón para dejar
// fuera a otra persona (auditoría previa al lanzamiento, 26/12/2026).
//
// Hasta entonces el límite iba SOLO por email (5 cada 15 min el operador, 10 el
// cliente): cualquiera que supiera el correo de alguien, sin contraseña ninguna,
// podía mandar cinco peticiones cada cuarto de hora y esa persona no entraba
// nunca. Y las entradas correctas también gastaban intentos.
//
// Ahora son tres topes, y en este orden:
//   1. por IP: el barrido de muchas cuentas desde un sitio;
//   2. por email + IP: el que de verdad salta. Bloquea a quien prueba, no al
//      dueño de la cuenta, que entra desde otra IP;
//   3. por email, global y más alto: lo que frena a quien reparte los intentos
//      entre muchas IP. Está puesto para que al día quepan más o menos los
//      mismos intentos que antes (unos cientos): sigue siendo inviable.
//
// El tercero todavía se puede llenar con bastantes IP a la vez, así que una IP
// desde la que esa persona YA ha entrado no lo mira. Vive en memoria: se pierde
// al reiniciar, y entonces solo se vuelve a depender del tope alto.
//
// Una entrada correcta devuelve lo que gastó.
// =============================================================================

import { InMemoryRateLimiter } from './operator-crypto';
import { rateLimitIpKey } from './client-ip';

const QUARTER_HOUR = 15 * 60_000;
const HOUR = 60 * 60_000;
const KNOWN_IP_TTL = 30 * 24 * HOUR;
// Tope de memoria: solo se llena con entradas correctas, así que sobra.
const MAX_KNOWN = 5000;

export interface LoginAttemptLimits {
  perIp: number;
  perEmailAndIp: number;
  perEmailHourly: number;
}

export class LoginAttemptGuard {
  private readonly ip = new InMemoryRateLimiter(QUARTER_HOUR);
  private readonly pair = new InMemoryRateLimiter(QUARTER_HOUR);
  private readonly email = new InMemoryRateLimiter(HOUR);
  private readonly known = new Map<string, number>();

  constructor(private readonly limits: LoginAttemptLimits) {}

  /** Gasta un intento. false = no hay que comprobar ni la contraseña. */
  take(email: string, rawIp: string): boolean {
    const ip = rateLimitIpKey(rawIp);
    const pair = `${email}|${ip}`;
    if (!this.ip.check(ip, this.limits.perIp)) return false;
    // Antes que el global: así una sola IP no puede gastar el de todos.
    if (!this.pair.check(pair, this.limits.perEmailAndIp)) return false;
    if (this.isKnown(pair)) return true;
    return this.email.check(email, this.limits.perEmailHourly);
  }

  /** La contraseña era buena: se devuelve el intento y se recuerda la IP. */
  succeed(email: string, rawIp: string): void {
    const ip = rateLimitIpKey(rawIp);
    const pair = `${email}|${ip}`;
    this.ip.refund(ip);
    this.pair.refund(pair);
    if (!this.isKnown(pair)) this.email.refund(email);
    // Sin IP no se sabe quién es: «unknown» valdría para cualquiera.
    if (rawIp === 'unknown') return;
    this.known.delete(pair);
    this.known.set(pair, Date.now());
    if (this.known.size > MAX_KNOWN) this.known.delete(this.known.keys().next().value as string);
  }

  private isKnown(pair: string): boolean {
    const at = this.known.get(pair);
    return at !== undefined && Date.now() - at < KNOWN_IP_TTL;
  }
}
