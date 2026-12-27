import 'server-only';
import { InMemoryRateLimiter } from './operator-crypto';
import { rateLimitIpKey } from './client-ip';

// =============================================================================
// Los frenos del chat web, uno solo para las dos rutas que contestan
// (26/12/2026): /api/public/channels/web/message y su hermana interna
// /api/internal/channels/web/reply, a la que llega el flujo antiguo de n8n.
// Vivían dentro de la pública, así que quien entrara por el webhook de n8n —que
// también es público— gastaba IA sin ningún límite.
// =============================================================================

// Cada llamada válida golpea el motor de IA. El de .../web/config es de solo
// lectura y aguanta 120/min; este necesita un freno más estricto, contado por
// publicToken igual que aquel (una oficina entera puede compartir IP).
const widgetLimiter = new InMemoryRateLimiter(60 * 1000);
const WIDGET_MAX_POR_MINUTO = 20;

// Y por visitante (revisión de seguridad del 30/09/2026). El de arriba cuenta
// por widget: acota lo que gastamos, pero un solo script a 20/min puede
// agotar el cupo MENSUAL de mensajes del cliente en un día y dejarle el bot
// callado el resto del mes (chatbot-usage.ts). Por IP y widget, con holgura
// para una oficina que comparte IP: 10 por minuto y 60 por hora.
const ipMinuteLimiter = new InMemoryRateLimiter(60 * 1000);
const ipHourLimiter = new InMemoryRateLimiter(60 * 60 * 1000);
const IP_MAX_POR_MINUTO = 10;
const IP_MAX_POR_HORA = 60;

/** Va delante de la base de datos: su clave es token+IP, así que una web ajena
 *  solo gasta el cupo de sus propios visitantes. */
export function takeWebChatVisitor(publicToken: string, ip: string): boolean {
  const key = `${publicToken}:${rateLimitIpKey(ip)}`;
  return ipMinuteLimiter.check(key, IP_MAX_POR_MINUTO) && ipHourLimiter.check(key, IP_MAX_POR_HORA);
}

/** Va DESPUÉS de comprobar la web (21/11/2026). Delante, una web fuera de la
 *  lista (el snippet copiado en otra parte) agotaba el cupo del widget igualmente
 *  y dejaba sin chat a las webs buenas hasta el minuto siguiente. */
export function takeWebChatWidget(publicToken: string): boolean {
  return widgetLimiter.check(`widget-chat:${publicToken}`, WIDGET_MAX_POR_MINUTO);
}
