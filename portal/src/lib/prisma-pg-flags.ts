// =============================================================================
// KAIA-2872 — Prisma DATABASE_URL pooler-flags helper.
//
// The Supabase transaction-mode pooler (port 6543) and Prisma's default
// extended-query prepared-statement cache are mutually incompatible. When
// a Lambda invocation recycles through PgBouncer, the next invocation
// re-registers `s1` on the same backend connection and Postgres throws
// `42P05 prepared statement "s1" already exists`.
//
// The canonical Prisma workaround is to disable the prepared-statement
// cache at the connection-string level:
//   ?pgbouncer=true&connection_limit=1
//
// This helper appends those flags to a Postgres URL when missing. It is a
// pure function with no side effects so it is unit-tested in
// `tests/unit/prisma-pg-flags.test.ts`.
//
// Behaviour summary:
//   - undefined / empty input → returned as-is (caller treats as "no DB").
//   - non-postgres schemes (sqlite, mysql, …) → returned unchanged.
//   - postgres URL with no flags           → adds `?pgbouncer=true&connection_limit=1`.
//   - postgres URL with only one flag       → adds the missing one.
//   - postgres URL with both flags already  → returned unchanged.
//   - URL with a fragment (`#…`)             → preserved.
//   - URL with a custom port / path         → preserved.
// =============================================================================

// Auditoría del 26/12/2026 — esto se aplicaba a CUALQUIER Postgres, y producción
// ya no usa un pooler: habla directo con el contenedor `postgres:5432`. Con
// connection_limit=1 toda la aplicación (clientes, webhooks y crons) hacía cola
// en una sola conexión, y bastaba una consulta lenta para dar errores a todos.
// Los flags solo se añaden si la URL es de un pooler; en directo se pone un
// tamaño de pool explícito, porque el de Prisma depende de los núcleos y en una
// VPS pequeña se queda corto.
const DIRECT_CONNECTION_LIMIT = '10';

function isPoolerUrl(rawUrl: string): boolean {
  const authority = rawUrl.replace(/^[a-z]+:\/\//i, '').split(/[/?#]/)[0] ?? '';
  const host = authority.slice(authority.lastIndexOf('@') + 1);
  return /:6543$/.test(host) || /pooler/i.test(host);
}

export function ensurePgBouncerFlags(
  rawUrl: string | undefined | null,
): string | undefined {
  if (!rawUrl) return rawUrl ?? undefined;
  if (!/^postgres(?:ql)?:\/\//i.test(rawUrl)) return rawUrl;
  const hashIdx = rawUrl.indexOf('#');
  const pathEnd = hashIdx === -1 ? rawUrl.length : hashIdx;
  const beforeHash = rawUrl.slice(0, pathEnd);
  const fragment = hashIdx === -1 ? '' : rawUrl.slice(hashIdx);
  const qIdx = beforeHash.indexOf('?');
  const base = qIdx === -1 ? beforeHash : beforeHash.slice(0, qIdx);
  const query = qIdx === -1 ? '' : beforeHash.slice(qIdx + 1);
  const params = new URLSearchParams(query);
  let mutated = false;
  const pooled = params.get('pgbouncer') === 'true' || isPoolerUrl(rawUrl);
  if (pooled && !params.has('pgbouncer')) {
    params.set('pgbouncer', 'true');
    mutated = true;
  }
  if (!params.has('connection_limit')) {
    params.set('connection_limit', pooled ? '1' : DIRECT_CONNECTION_LIMIT);
    mutated = true;
  }
  if (!mutated) return rawUrl;
  const qs = params.toString();
  return `${base}?${qs}${fragment}`;
}
