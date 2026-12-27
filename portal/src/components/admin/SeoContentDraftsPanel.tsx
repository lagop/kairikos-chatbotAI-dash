'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';

// =============================================================================
// SEO con IA, Fase C — the operator's approve/reject queue for
// AI-drafted articles. The client never sees this — same pattern as
// SeoAuditPanel/SeoTechnicalSetupPanel, operator-only tooling on the
// admin client page.
// =============================================================================

export interface SeoContentDraftData {
  id: string;
  title: string | null;
  bodyHtml: string | null;
  targetKeyword: string | null;
  status: string;
  requestedAt: string;
  generatedAt: string | null;
  reviewedBy: string | null;
  reviewedAt: string | null;
  clientReviewedBy: string | null;
  rejectionReason: string | null;
  wordpressPostUrl: string | null;
  publishError: string | null;
  /** Fase 5 — null salvo que siga 'drafted' con generatedAt. Calculado
   *  en el servidor (seo-draft-auto-approve.ts's computeAutoApproveDeadline)
   *  para que esta cuenta atrás nunca pueda desincronizarse de la que de
   *  verdad usa el barrido. */
  autoApproveDeadline: string | null;
  /** Fase 6 — el mismo cálculo, para la segunda ventana (la del
   *  cliente): null salvo que siga 'pending_client_review' con
   *  clientReviewRequestedAt. */
  autoPublishDeadline: string | null;
  /** 15/12/2026 — la foto destacada (lib/seo-draft-image.ts). */
  imageQuery: string | null;
  imageCandidates: DraftImageCandidate[];
  /** `version` cambia con cada foto nueva: va en la URL para saltarse la caché. */
  image: { pixabayId: number | null; author: string; pageUrl: string; version: number } | null;
}

// Repetido de lib/pixabay.ts (PixabayCandidate) a propósito: un componente
// de cliente no importa un lib de servidor (ver CLAUDE.md, «Rutas y libs»).
export interface DraftImageCandidate {
  pixabayId: number;
  previewUrl: string;
  pageUrl: string;
  author: string;
  tags: string;
}

const IMAGE_EDITABLE_STATUSES = ['drafted', 'pending_client_review', 'publish_failed'];

const IMAGE_ERROR_LABEL: Record<string, string> = {
  no_pixabay_key: 'Falta la clave de Pixabay en Ajustes → Integraciones.',
  image_not_editable: 'El artículo ya no está en un estado en el que se pueda cambiar la foto.',
  image_failed: 'Pixabay no respondió o la foto ya no está disponible. Prueba otra.',
};

function DraftImageEditor({ draft, clientId }: { draft: SeoContentDraftData; clientId: string }) {
  const router = useRouter();
  const editable = IMAGE_EDITABLE_STATUSES.includes(draft.status);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState(draft.imageQuery ?? '');

  // Publicado o rechazado sin foto: no hay nada que enseñar ni que tocar.
  if (!editable && !draft.image) return null;

  async function send(body: { action: 'image_search'; query: string } | { action: 'image_choose'; pixabayId: number } | { action: 'image_remove' }) {
    setError(null);
    setBusy(true);
    try {
      const res = await fetch(`/api/admin/portal/seo/${clientId}/content-drafts/${draft.id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const json = (await res.json().catch(() => ({}))) as { error?: string };
        setError(IMAGE_ERROR_LABEL[json.error ?? ''] ?? 'No se pudo cambiar la foto.');
        return;
      }
      router.refresh();
    } catch (err) {
      setError(`Error de red: ${err instanceof Error ? err.message : 'desconocido'}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mb-3 space-y-2 rounded-lg border border-kairikos-border p-3" data-testid="seo-content-draft-image">
      <p className="text-xs font-semibold">Foto destacada</p>
      {draft.image ? (
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
          {/* eslint-disable-next-line @next/next/no-img-element -- bytes servidos por nuestra ruta, sin optimizador */}
          <img
            src={`/api/admin/portal/seo/${clientId}/content-drafts/${draft.id}/image?v=${draft.image.version}`}
            alt=""
            className="h-32 w-56 rounded-md object-cover"
            data-testid="seo-content-draft-image-current"
          />
          <div className="space-y-1 text-xs text-kairikos-muted">
            <p>
              Foto de{' '}
              <a href={draft.image.pageUrl} target="_blank" rel="noreferrer" className="underline">
                {draft.image.author}
              </a>{' '}
              en Pixabay. Se subirá al WordPress del cliente con este crédito al pie.
            </p>
            {editable ? (
              <button type="button" className="text-kairikos-danger underline" disabled={busy} onClick={() => send({ action: 'image_remove' })} data-testid="seo-content-draft-image-remove">
                Quitar la foto
              </button>
            ) : null}
          </div>
        </div>
      ) : (
        <p className="text-xs text-kairikos-muted">Sin foto: el artículo se publicará sin imagen.</p>
      )}

      {editable && draft.imageCandidates.length > 0 ? (
        <div>
          <p className="mb-1 text-xs text-kairikos-muted">Otras opciones (imágenes de Pixabay):</p>
          <div className="flex flex-wrap gap-2">
            {draft.imageCandidates.map((c) => {
              const chosen = draft.image?.pixabayId === c.pixabayId;
              return (
                <button
                  key={c.pixabayId}
                  type="button"
                  disabled={busy || chosen}
                  onClick={() => send({ action: 'image_choose', pixabayId: c.pixabayId })}
                  className={`overflow-hidden rounded-md border-2 ${chosen ? 'border-kairikos-accent' : 'border-transparent hover:border-kairikos-border'}`}
                  title={`${c.tags} — ${c.author}`}
                  data-testid="seo-content-draft-image-candidate"
                >
                  {/* eslint-disable-next-line @next/next/no-img-element -- miniatura de su CDN, permitida para enseñar resultados */}
                  <img src={c.previewUrl} alt={c.tags} className="h-16 w-24 object-cover" />
                </button>
              );
            })}
          </div>
        </div>
      ) : null}

      {editable ? (
        <div className="flex flex-wrap gap-2">
          <input
            className="input flex-1 text-sm"
            aria-label="Buscar otra foto"
                placeholder="Buscar otra foto (mejor en inglés: «plumber repair kitchen»)"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            data-testid="seo-content-draft-image-query"
          />
          <button
            type="button"
            className="btn-ghost"
            disabled={busy || query.trim().length < 2}
            onClick={() => send({ action: 'image_search', query: query.trim() })}
            data-testid="seo-content-draft-image-search"
          >
            {busy ? 'Buscando…' : 'Buscar'}
          </button>
        </div>
      ) : null}
      {error ? <p className="text-xs text-kairikos-danger">{error}</p> : null}
    </div>
  );
}

const STATUS_LABEL: Record<string, string> = {
  pending_generation: 'Generando…',
  drafted: 'Pendiente de revisión (operador)',
  rejected: 'Rechazado',
  pending_client_review: 'Pendiente de revisión (cliente)',
  publishing: 'Publicando…',
  published: 'Publicado',
  publish_failed: 'Fallo al publicar',
};

const DATE_FORMAT = new Intl.DateTimeFormat('es-ES', {
  day: '2-digit',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});

/** 'system:auto_approve' (lib/seo-content-review.ts) traducido a algo
 *  legible; cualquier otro valor es ya un email de operador (o, en filas
 *  anteriores al 22/09/2026, 'legacy_operator' — la clave compartida ya
 *  retirada), que se muestra tal cual. */
function reviewerLabel(reviewedBy: string | null): string | null {
  if (!reviewedBy) return null;
  if (reviewedBy === 'system:auto_approve') return 'Aprobación automática (sin veto a tiempo)';
  return reviewedBy;
}

/** Igual que reviewerLabel pero para la decisión del CLIENTE —
 *  'client:<id>' (la convención de actor de siempre en este repo) o
 *  'system:auto_publish_client_timeout' cuando el cliente no
 *  reaccionó a tiempo. */
function clientReviewerLabel(clientReviewedBy: string | null): string | null {
  if (!clientReviewedBy) return null;
  if (clientReviewedBy === 'system:auto_publish_client_timeout') return 'Publicación automática (cliente sin respuesta a tiempo)';
  if (clientReviewedBy.startsWith('client:')) return 'El propio cliente';
  return clientReviewedBy;
}

function DraftCard({ draft, clientId }: { draft: SeoContentDraftData; clientId: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showRejectForm, setShowRejectForm] = useState(false);
  const [rejectionReason, setRejectionReason] = useState('');
  const [expanded, setExpanded] = useState(false);

  async function review(body: { action: 'approve' } | { action: 'reject'; rejectionReason: string } | { action: 'retry_publish' }) {
    setError(null);
    setBusy(true);
    try {
      const res = await fetch(`/api/admin/portal/seo/${clientId}/content-drafts/${draft.id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        setError('No se pudo guardar la decisión. Inténtalo de nuevo.');
        return;
      }
      router.refresh();
    } catch (err) {
      setError(`Error de red: ${err instanceof Error ? err.message : 'desconocido'}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <li className="rounded-xl border border-kairikos-border p-4" data-testid="seo-content-draft" data-draft-id={draft.id}>
      <div className="mb-2 flex items-start justify-between gap-3">
        <div className="min-w-0 break-words">
          <p className="text-sm font-semibold">{draft.title ?? 'Sin título todavía'}</p>
          {draft.targetKeyword ? <p className="text-xs text-kairikos-muted">Palabra clave: {draft.targetKeyword}</p> : null}
        </div>
        <span className="whitespace-nowrap rounded-full bg-kairikos-surface2 px-2.5 py-1 text-xs font-medium" data-testid="seo-content-draft-status">
          {STATUS_LABEL[draft.status] ?? draft.status}
        </span>
      </div>

      {draft.status === 'drafted' && draft.bodyHtml ? (
        <div className="mb-3">
          <button type="button" className="text-xs font-medium text-kairikos-accent" onClick={() => setExpanded((v) => !v)}>
            {expanded ? 'Ocultar contenido' : 'Ver contenido'}
          </button>
          {expanded ? (
            // Shown as raw HTML source, not rendered — this content comes
            // from an LLM whose prompt includes crawled text from the
            // client's OWN website (site audit signals). A compromised or
            // adversarial page could smuggle a <script> into that crawl
            // and have it echoed back into bodyHtml; rendering it live in
            // an authenticated operator session would execute it. The
            // operator can review the markup as text just as well.
            <pre
              className="mt-2 max-h-64 overflow-y-auto whitespace-pre-wrap rounded-lg border border-kairikos-border bg-kairikos-surface2 p-3 text-sm"
              data-testid="seo-content-draft-body"
            >
              {draft.bodyHtml}
            </pre>
          ) : null}
        </div>
      ) : null}

      <DraftImageEditor draft={draft} clientId={clientId} />

      {draft.status === 'rejected' && draft.rejectionReason ? (
        <p className="mb-3 text-xs text-kairikos-danger" data-testid="seo-content-draft-rejection-reason">
          Motivo: {draft.rejectionReason}
        </p>
      ) : null}

      {reviewerLabel(draft.reviewedBy) ? (
        <p className="mb-1 text-xs text-kairikos-muted" data-testid="seo-content-draft-reviewed-by">
          Aprobado internamente por: {reviewerLabel(draft.reviewedBy)}
        </p>
      ) : null}
      {clientReviewerLabel(draft.clientReviewedBy) ? (
        <p className="mb-3 text-xs text-kairikos-muted" data-testid="seo-content-draft-client-reviewed-by">
          Revisado por el cliente: {clientReviewerLabel(draft.clientReviewedBy)}
        </p>
      ) : null}

      {draft.status === 'published' && draft.wordpressPostUrl ? (
        <p className="mb-3 text-xs" data-testid="seo-content-draft-published-link">
          <a href={draft.wordpressPostUrl} target="_blank" rel="noreferrer" className="text-kairikos-accent underline">
            Ver artículo publicado
          </a>
        </p>
      ) : null}

      {draft.status === 'publish_failed' || draft.status === 'publishing' ? (
        <div className="mb-3 space-y-2">
          {draft.status === 'publishing' ? (
            <p className="text-xs text-kairikos-muted" data-testid="seo-content-draft-publishing">
              Publicación en curso. Si sigue así pasados 10 minutos, el intento se quedó a medias y se puede
              reintentar.
            </p>
          ) : (
            <p className="text-xs text-kairikos-danger" data-testid="seo-content-draft-publish-error">
              No se pudo publicar{draft.publishError ? `: ${draft.publishError}` : '.'}
            </p>
          )}
          <button
            type="button"
            className="btn-ghost"
            disabled={busy}
            onClick={() => review({ action: 'retry_publish' })}
            data-testid="seo-content-draft-retry-publish"
          >
            Reintentar publicación
          </button>
        </div>
      ) : null}

      {error ? <p className="mb-2 text-xs text-kairikos-danger">{error}</p> : null}

      {draft.status === 'drafted' && draft.autoApproveDeadline ? (
        <div
          className="mb-3 rounded-lg border border-kairikos-border bg-kairikos-surface2/40 p-3 text-sm"
          data-testid="seo-content-draft-auto-approve"
        >
          <p>
            Sin revisión, pasará a revisión del cliente sola el{' '}
            <strong>{DATE_FORMAT.format(new Date(draft.autoApproveDeadline))}</strong>.
          </p>
          <p className="mt-1 text-xs text-kairikos-muted">Apruébalo o recházalo antes de esa fecha para decidir tú.</p>
        </div>
      ) : null}

      {draft.status === 'pending_client_review' && draft.autoPublishDeadline ? (
        <div
          className="mb-3 rounded-lg border border-kairikos-border bg-kairikos-surface2/40 p-3 text-sm"
          data-testid="seo-content-draft-auto-publish"
        >
          <p>
            Esperando al cliente en su propio portal — si no responde, se publicará sola el{' '}
            <strong>{DATE_FORMAT.format(new Date(draft.autoPublishDeadline))}</strong>.
          </p>
        </div>
      ) : null}

      {draft.status === 'drafted' ? (
        <div className="space-y-2">
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className="btn-primary"
              disabled={busy}
              onClick={() => review({ action: 'approve' })}
              data-testid="seo-content-draft-approve"
            >
              Aprobar y enviar al cliente
            </button>
            <button
              type="button"
              className="btn-ghost"
              disabled={busy}
              onClick={() => setShowRejectForm((v) => !v)}
              data-testid="seo-content-draft-reject-toggle"
            >
              Rechazar
            </button>
          </div>
          {showRejectForm ? (
            <div className="space-y-2">
              <textarea
                className="input"
                aria-label="Por qué se rechaza este borrador"
                placeholder="¿Por qué se rechaza este borrador?"
                value={rejectionReason}
                onChange={(e) => setRejectionReason(e.target.value)}
                data-testid="seo-content-draft-rejection-input"
              />
              <button
                type="button"
                className="btn-ghost"
                disabled={busy || rejectionReason.trim().length === 0}
                onClick={() => review({ action: 'reject', rejectionReason: rejectionReason.trim() })}
                data-testid="seo-content-draft-reject-confirm"
              >
                Confirmar rechazo
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

export function SeoContentDraftsPanel({ clientId, drafts }: { clientId: string; drafts: SeoContentDraftData[] }) {
  if (drafts.length === 0) {
    return (
      <div className="border-t border-kairikos-border pt-4" data-testid="seo-content-drafts-panel">
        <p className="text-sm font-semibold">Artículos generados</p>
        <p className="mt-1 text-sm text-kairikos-muted">Todavía no se ha generado ningún borrador para este cliente.</p>
      </div>
    );
  }

  return (
    <div className="border-t border-kairikos-border pt-4" data-testid="seo-content-drafts-panel">
      <p className="mb-3 text-sm font-semibold">Artículos generados</p>
      <ul className="space-y-3">
        {drafts.map((draft) => (
          <DraftCard key={draft.id} draft={draft} clientId={clientId} />
        ))}
      </ul>
    </div>
  );
}
