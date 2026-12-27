import 'server-only';
import type { PrismaClient } from '@prisma/client';
import { canAccessWebProduct, isProductContracted } from './client-product-access';
import { hasGoogleBusinessConnectAccess } from './google-business';
import { hasLeadsInboxAccess } from './leads';
import type { PortalNavProduct } from './portal-nav';

// =============================================================================
// Qué secciones del menú tiene contratadas este cliente.
//
// Cada una se decide con el mismo helper que abre su pantalla, para que el menú
// y la pantalla no puedan discrepar. Más una cosa que esos helpers no miran: un
// producto en pausa. Exigen 'active', y un cliente con el pago atrasado dejaría
// de ver en el menú algo que sigue siendo suyo, justo cuando busca qué pasa.
//
// Lanza si la consulta falla. Quien llama lo recoge y enseña todo.
// =============================================================================

const SECTION_BY_CODE: Readonly<Partial<Record<string, PortalNavProduct>>> = Object.freeze({
  chatbot: 'chatbot',
  web: 'web',
  recall: 'recall',
  leads: 'leads',
  prospecting: 'leads',
  seo: 'seo',
  reviews: 'reviews',
  gbp_managed: 'reviews',
});

export async function loadPortalNavProducts(prisma: PrismaClient, clientId: string): Promise<PortalNavProduct[]> {
  const [chatbot, web, recall, leads, seo, reviews, paused] = await Promise.all([
    isProductContracted(prisma, clientId, 'chatbot'),
    canAccessWebProduct(prisma, clientId),
    isProductContracted(prisma, clientId, 'recall'),
    hasLeadsInboxAccess(prisma, clientId),
    isProductContracted(prisma, clientId, 'seo'),
    hasGoogleBusinessConnectAccess(clientId),
    prisma.clientProduct.findMany({
      where: { clientId, status: 'paused' },
      select: { product: { select: { code: true } } },
    }),
  ]);
  const sections = new Set<PortalNavProduct>();
  if (chatbot) sections.add('chatbot');
  if (web) sections.add('web');
  if (recall) sections.add('recall');
  if (leads) sections.add('leads');
  if (seo) sections.add('seo');
  if (reviews) sections.add('reviews');
  for (const row of paused) {
    const section = SECTION_BY_CODE[row.product.code];
    if (section) sections.add(section);
  }
  return [...sections];
}

/** Si «Citas» sale en el menú: agenda encendida, o alguna cita ya apuntada
 *  (quien apaga la agenda sigue teniendo que atender las que quedaron). */
export async function hasBookingsSection(prisma: PrismaClient, clientId: string): Promise<boolean> {
  const calendar = await prisma.chatbotCalendarConnection.findFirst({
    where: { clientId, enabled: true, status: 'active' },
    select: { id: true },
  });
  if (calendar) return true;
  const booking = await prisma.chatbotBooking.findFirst({ where: { clientId }, select: { id: true } });
  return booking !== null;
}
