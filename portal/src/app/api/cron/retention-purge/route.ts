import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { cronRoute } from '@/lib/cron-route';
import { runRetentionPurge } from '@/lib/retention-purge';
import { runChatRetention } from '@/lib/chat-retention';
import { runClientDataExits } from '@/lib/client-data-exit-auto';
import { runProcessorDataRetention } from '@/lib/processor-retention';
import { purgeExpiredGoogleReviews, sendReviewExpiryNotices } from '@/lib/google-review-retention';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

// =============================================================================
// El borrado por plazo de conservación (ver src/lib/retention-purge.ts) y,
// desde el 25/11/2026, el de las conversaciones del chat de los clientes
// (src/lib/chat-retention.ts; en modo de prueba hasta el PR 4b del plan, que
// lo pasó a borrar).
// Desde el 26/11/2026, también la baja de los datos del chat, las llamadas y
// las solicitudes de los clientes que se dan de baja (src/lib/client-data-exit-auto.ts),
// y los plazos de los envíos al CRM y de los números de los mensajes enviados
// (src/lib/processor-retention.ts).
// Desde el 31/12/2026, las reseñas que Google ya no renueva, con su aviso previo
// (src/lib/google-review-retention.ts).
//
// Va en scripts/scheduler.sh, que lo llama cada cinco minutos: cada pasada
// solo busca lo que aún queda por hacer, así que es idempotente. El recuento
// de cada pasada sale en el cuerpo de la respuesta, y el scheduler escribe
// ese cuerpo en su log (`docker logs kairikos-portal-scheduler`): ese es el
// registro de cuánto se borra.
//
// Un fallo NO responde 200. El resto de ticks tratan sus trabajos como
// best-effort; este no, porque si deja de borrar, la política de privacidad
// deja de ser verdad, y un 500 al menos sale como FAILED en el log del
// scheduler en vez de pasar como un OK más.
// =============================================================================

export const GET = cronRoute('retention-purge', async (cron) => {
  const now = new Date();
  // Cada uno aislado: hasta el 26/12/2026 iban en el mismo try, y un fallo en el
  // primero dejaba sin correr a los demás. Son plazos legales distintos, y
  // el del chat no tiene la culpa de que fallen los contactos del cotizador.
  const contacts = await cron.task('contacts', () => runRetentionPurge(prisma, now));
  const chat = await cron.task('chat', () => runChatRetention(prisma, now));
  const processor = await cron.task('processor', () => runProcessorDataRetention(prisma, now));
  const exits = await cron.task('exits', () => runClientDataExits(prisma, now));
  // El aviso, antes que el borrado: si el plazo ya venció, aún hay reseñas de las que hablar.
  const reviewNotices = await cron.task('googleReviewNotices', () => sendReviewExpiryNotices(prisma, now));
  const reviews = await cron.task('googleReviews', () => purgeExpiredGoogleReviews(prisma, now));

  const failed = [contacts, chat, processor, exits, reviewNotices, reviews].filter((t) => !t.ok);
  const body = {
    ok: failed.length === 0,
    ...(failed.length > 0 ? { error: failed.map((t) => (t.ok ? '' : t.error)).join('; ') } : {}),
    ...(contacts.ok ? contacts.result : {}),
    ...(chat.ok ? { chat: chat.result } : {}),
    ...(processor.ok ? { processor: processor.result } : {}),
    ...(exits.ok ? { exits: exits.result } : {}),
    ...(reviewNotices.ok ? { googleReviewNotices: reviewNotices.result } : {}),
    ...(reviews.ok ? { googleReviews: reviews.result } : {}),
  };
  return failed.length > 0 ? NextResponse.json(body, { status: 500 }) : body;
});
