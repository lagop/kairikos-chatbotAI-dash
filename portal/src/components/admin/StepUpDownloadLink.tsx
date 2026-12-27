'use client';

import { useState } from 'react';
import { useStepUpFetch } from '@/components/portal/useStepUpFetch';

// =============================================================================
// 26/12/2026 — descargar un fichero de una ruta del admin que pide TOTP
// reciente (las exportaciones de datos de clientes).
//
// Con un <a download> normal, un 403 `totp_step_up_required` se guardaba en el
// disco como si fuera el CSV. Aquí se pide con stepUpFetch —que abre el modal
// del código y reintenta— y se guarda el fichero ya descargado. Cabe en memoria:
// son CSV y JSON de texto.
// =============================================================================

const ERROR_LABEL: Record<string, string> = {
  totp_step_up_required: 'Hace falta el código de tu aplicación de autenticación.',
  unauthorized: 'Tu sesión ha caducado. Vuelve a entrar.',
  not_found: 'No hay nada que exportar.',
};

function fileNameFrom(header: string | null): string | null {
  return header?.match(/filename="?([^";]+)"?/i)?.[1] ?? null;
}

export function StepUpDownloadLink({ href, fileName, label }: { href: string; fileName: string; label: string }) {
  const { stepUpFetch, stepUpModal } = useStepUpFetch();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function download() {
    setBusy(true);
    setError(null);
    try {
      const res = await stepUpFetch(href);
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: string } | null;
        setError(ERROR_LABEL[body?.error ?? ''] ?? 'No se ha podido descargar. Inténtalo de nuevo.');
        return;
      }
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement('a');
      a.href = url;
      a.download = fileNameFrom(res.headers.get('content-disposition')) ?? fileName;
      a.click();
      // Un momento después: Safari cancela la descarga si se revoca al instante.
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch {
      setError('Se ha cortado la descarga. Inténtalo de nuevo.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button type="button" className="text-kairikos-accent2 hover:underline" onClick={download} disabled={busy}>
        {busy ? 'Preparando…' : label}
      </button>
      {error ? (
        <span role="alert" className="ml-2 text-kairikos-danger">
          {error}
        </span>
      ) : null}
      {stepUpModal}
    </>
  );
}
