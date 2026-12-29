'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useStepUpFetch } from '@/components/portal/useStepUpFetch';
import { errorText, NETWORK_ERROR_TEXT } from '@/lib/error-text';

// =============================================================================
// /admin/portal/settings/launch — ver lib/launch.ts.
//
// Un botón para el día del lanzamiento (abre todo de una vez) y uno por fila
// para lo demás: abrir solo una parte, o volver a cerrar algo que ha fallado.
// Abrir pide confirmación porque a partir de ahí se cobra dinero de verdad.
// =============================================================================

interface ProductRow {
  id: string;
  name: string;
  launchPending: boolean;
  interested: number;
}

interface InterestRow {
  id: string;
  name: string;
  businessName: string | null;
  email: string;
  productName: string;
  createdAt: string;
}

const DATE_FORMAT = new Intl.DateTimeFormat('es-ES', { day: '2-digit', month: 'short', year: 'numeric' });

export function LaunchPanel({ products, interests }: { products: ProductRow[]; interests: InterestRow[] }) {
  const router = useRouter();
  const { stepUpFetch, stepUpModal } = useStepUpFetch();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  const waiting = products.filter((p) => p.launchPending);

  async function run(request: () => Promise<Response>, done: string) {
    setBusy(true);
    setNotice(null);
    try {
      const res = await request();
      if (res.ok) {
        setNotice({ ok: true, text: done });
        router.refresh();
      } else {
        const body = await res.json().catch(() => null);
        setNotice({ ok: false, text: errorText(body?.error) });
      }
    } catch {
      setNotice({ ok: false, text: NETWORK_ERROR_TEXT });
    } finally {
      setBusy(false);
    }
  }

  function setPending(rows: ProductRow[], pending: boolean) {
    const names = rows.map((r) => r.name).join('\n');
    if (!pending && !window.confirm(`A partir de ahora se podrá contratar y pagar:\n\n${names}\n\n¿Lo abrimos?`)) return;
    void run(
      () =>
        stepUpFetch('/api/admin/portal/settings/launch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ productIds: rows.map((r) => r.id), pending }),
        }),
      pending ? 'Cerrado: vuelve a estar en lanzamiento.' : 'Abierto. Avisa a quienes estaban esperando.',
    );
  }

  function remove(row: InterestRow) {
    if (!window.confirm(`¿Borrar a ${row.name} (${row.email}) de la lista? No se puede deshacer.`)) return;
    void run(() => fetch(`/api/admin/portal/settings/launch/interest/${row.id}`, { method: 'DELETE' }), 'Borrado de la lista.');
  }

  async function copyEmails() {
    const emails = Array.from(new Set(interests.map((i) => i.email)));
    try {
      await navigator.clipboard.writeText(emails.join(', '));
      setNotice({ ok: true, text: `${emails.length} correos copiados. Pégalos en copia oculta (CCO).` });
    } catch {
      setNotice({ ok: false, text: 'El navegador no ha dejado copiar.' });
    }
  }

  return (
    <div className="space-y-6">
      {stepUpModal}
      {notice ? (
        <p role="status" className={notice.ok ? 'text-sm text-kairikos-success' : 'text-sm text-kairikos-danger'} data-testid="launch-notice">
          {notice.text}
        </p>
      ) : null}

      <section className="card space-y-4" aria-labelledby="launch-products">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id="launch-products" className="font-semibold">
            Qué se puede contratar
          </h2>
          {waiting.length > 0 ? (
            <button type="button" className="btn-primary" disabled={busy} onClick={() => setPending(waiting, false)} data-testid="launch-open-all">
              Abrir todo ({waiting.length})
            </button>
          ) : null}
        </div>
        <ul className="divide-y divide-kairikos-border">
          {products.map((p) => (
            <li key={p.id} className="flex flex-wrap items-center justify-between gap-3 py-2 text-sm" data-testid="launch-row">
              <span className="font-medium">{p.name}</span>
              <span className="flex items-center gap-3">
                {p.interested > 0 ? <span className="text-xs text-kairikos-muted">{p.interested} esperando</span> : null}
                <span className={p.launchPending ? 'pill-warning' : 'pill-success'}>{p.launchPending ? 'En lanzamiento' : 'Abierto'}</span>
                <button type="button" className="btn-ghost" disabled={busy} onClick={() => setPending([p], !p.launchPending)}>
                  {p.launchPending ? 'Abrir' : 'Cerrar'}
                  <span className="sr-only"> {p.name}</span>
                </button>
              </span>
            </li>
          ))}
        </ul>
        <p className="text-xs text-kairikos-muted">
          Los botones de kairikos.com obedecen al momento. El cartel «En lanzamiento» de la web cambia al publicar su catálogo;
          si se queda atrás, llega un aviso al día siguiente. Las altas que haces tú desde la ficha de un cliente no se bloquean.
        </p>
      </section>

      <section className="card space-y-4" aria-labelledby="launch-interests">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id="launch-interests" className="font-semibold">
            Quién espera el aviso
          </h2>
          {interests.length > 0 ? (
            <button type="button" className="btn-ghost" onClick={copyEmails}>
              Copiar correos
            </button>
          ) : null}
        </div>
        {interests.length === 0 ? (
          <p className="text-sm text-kairikos-muted">Todavía nadie. Cada persona que se apunte te llegará también por correo.</p>
        ) : (
          <ul className="divide-y divide-kairikos-border">
            {interests.map((i) => (
              <li key={i.id} className="flex flex-wrap items-center justify-between gap-3 py-2 text-sm" data-testid="launch-interest-row">
                <span className="min-w-0">
                  <span className="font-medium">{i.name}</span>
                  {i.businessName ? <span className="text-kairikos-muted"> · {i.businessName}</span> : null}
                  <span className="block break-all text-xs text-kairikos-muted">
                    {i.email} · {i.productName} · {DATE_FORMAT.format(new Date(i.createdAt))}
                  </span>
                </span>
                <button type="button" className="btn-ghost" disabled={busy} onClick={() => remove(i)}>
                  Borrar<span className="sr-only"> a {i.name}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
