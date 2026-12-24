import 'server-only';

import type { PrismaClient } from '@prisma/client';
import { PRODUCT_CATALOGS, type ProductCode } from '@/lib/catalogs';
import { tierLabel } from './public-catalog';

// =============================================================================
// 24/12/2026 — la columna «Productos» de /admin/portal/clients.
//
// Solo cuenta lo `active`, igual que isProductContracted: es lo que el cliente
// tiene de verdad hoy. Lo pausado, impagado o cancelado se ve en su ficha. A
// diferencia del bloque «Productos contratados» de la ficha, aquí SÍ salen las
// webs: allí se excluyen porque se gestionan por presupuesto, y esto solo se lee.
//
// Va en su propia consulta y no dentro de listAdminClients: aquella devuelve []
// ante cualquier error, y un fallo aquí no debe dejar la lista sin clientes.
// =============================================================================

export interface ActiveProductSummary {
  /** `code:tier`, para usarlo de key. */
  key: string;
  label: string;
  /** Más de una en los productos multi-instancia (dos webs, dos líneas). */
  count: number;
}

interface ActiveProductRow {
  clientId: string;
  product: { code: string; tier: string; name: string };
}

export function groupActiveProducts(rows: readonly ActiveProductRow[]): Map<string, ActiveProductSummary[]> {
  const byClient = new Map<string, ActiveProductSummary[]>();
  for (const { clientId, product } of rows) {
    const list = byClient.get(clientId) ?? [];
    byClient.set(clientId, list);
    const key = `${product.code}:${product.tier}`;
    const existing = list.find((p) => p.key === key);
    if (existing) {
      existing.count += 1;
      continue;
    }
    // Los addons (mantenimiento, villas…) no están en PRODUCT_CATALOGS.
    const name = PRODUCT_CATALOGS[product.code as ProductCode]?.label ?? product.name;
    const label = product.tier === 'standard' ? name : `${name} (${tierLabel(product.tier)})`;
    list.push({ key, label, count: 1 });
  }
  return byClient;
}

/** Null si la consulta falla: la pantalla no debe decir «ninguno» sin saberlo. */
export async function loadActiveProductsByClient(
  prisma: PrismaClient,
  clientIds: string[],
): Promise<Map<string, ActiveProductSummary[]> | null> {
  if (clientIds.length === 0) return new Map();
  try {
    const rows = await prisma.clientProduct.findMany({
      where: { clientId: { in: clientIds }, status: 'active' },
      select: { clientId: true, product: { select: { code: true, tier: true, name: true } } },
      orderBy: { subscribedAt: 'asc' },
    });
    return groupActiveProducts(rows);
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error('[loadActiveProductsByClient]', err instanceof Error ? err.message : String(err));
    return null;
  }
}
