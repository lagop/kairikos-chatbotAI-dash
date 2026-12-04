import 'server-only';
import { prisma } from './prisma';
import { getSession } from './session';
import { resolveClientFromSession } from './portal-session';
import { isProductContracted, resolveContractedInstance } from './client-product-access';

// =============================================================================
// El chatbot de la sesión, para las rutas /api/portal/chatbot/* que actúan
// sobre UNO (multi-instancia). Sacado de la ruta del enlace de reservas
// (citas, fase 0) cuando la fase A necesitó lo mismo en cuatro rutas más.
//
// El id llega por `clientProductId` (query) y SIEMPRE se vuelve a resolver
// contra la sesión: sin él vale el único chatbot que haya, y con dos se niega
// en vez de actuar sobre el equivocado. null = 403 para quien llama.
// =============================================================================

export interface PortalChatbotInstance {
  clientId: string;
  clientProductId: string;
}

export async function requirePortalChatbotInstance(clientProductId: string | null): Promise<PortalChatbotInstance | null> {
  const session = await getSession();
  if (!session.hasClientAccess) return null;
  const resolved = await resolveClientFromSession();
  if (!resolved || resolved.source !== 'database') return null;
  if (!(await isProductContracted(prisma, resolved.clientId, 'chatbot'))) return null;
  const instance = await resolveContractedInstance(prisma, {
    clientId: resolved.clientId,
    productCode: 'chatbot',
    clientProductId,
  });
  if (!instance) return null;
  return { clientId: resolved.clientId, clientProductId: instance.clientProductId };
}

/** Solo el cliente de la sesión, sin chatbot concreto (la pantalla de citas
 *  lista las de todos sus chatbots). */
export async function requirePortalChatbotClient(): Promise<{ clientId: string } | null> {
  const session = await getSession();
  if (!session.hasClientAccess) return null;
  const resolved = await resolveClientFromSession();
  if (!resolved || resolved.source !== 'database') return null;
  if (!(await isProductContracted(prisma, resolved.clientId, 'chatbot'))) return null;
  return { clientId: resolved.clientId };
}
