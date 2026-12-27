'use client';

import { useSearchParams } from 'next/navigation';
import { useState } from 'react';

// 26/12/2026 — segunda mitad del cambio de email de «Mi perfil» (ver
// lib/client-email-change.ts). Con botón, y no al cargar la página: los filtros
// de correo abren los enlaces y confirmarían la dirección ellos solos.

type State = { kind: 'idle' } | { kind: 'busy' } | { kind: 'done' } | { kind: 'error'; message: string };

const MESSAGES: Record<string, string> = {
  invalid_or_expired_token:
    'El enlace ha caducado, ya se ha usado o no es válido. Vuelve a pedir el cambio desde «Mi perfil».',
  too_many_requests: 'Demasiados intentos. Espera unos minutos y vuelve a probar.',
};

export default function ConfirmEmailChange() {
  const token = useSearchParams().get('token') ?? '';
  const [state, setState] = useState<State>(
    token ? { kind: 'idle' } : { kind: 'error', message: MESSAGES.invalid_or_expired_token },
  );

  async function confirm() {
    setState({ kind: 'busy' });
    try {
      const res = await fetch('/api/public/confirm-email-change', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token }),
      });
      if (res.ok) {
        setState({ kind: 'done' });
        return;
      }
      const data = (await res.json().catch(() => null)) as { error?: string } | null;
      setState({
        kind: 'error',
        message: MESSAGES[data?.error ?? ''] ?? 'No se ha podido confirmar. Inténtalo de nuevo en unos minutos.',
      });
    } catch {
      setState({ kind: 'error', message: 'Error de conexión. Inténtalo de nuevo.' });
    }
  }

  return (
    <div className="mx-auto flex min-h-screen max-w-md flex-col justify-center px-4 py-10 sm:px-6">
      <div className="card text-center" data-testid="confirm-email-change">
        <p className="text-xs font-semibold uppercase tracking-wider text-kairikos-accent2">Portal Kairikos</p>
        {state.kind === 'done' ? (
          <>
            <h1 className="mt-2 text-2xl font-semibold tracking-tight">Email confirmado</h1>
            <p className="mt-3 text-sm text-kairikos-muted">
              Desde ahora te escribimos a esta dirección. Para entrar en el portal sigues usando el email de siempre.
            </p>
            <a href="/portal/perfil" className="btn-primary mt-6 inline-block">
              Ir a mi perfil
            </a>
          </>
        ) : (
          <>
            <h1 className="mt-2 text-2xl font-semibold tracking-tight">Confirma tu nuevo email</h1>
            <p className="mt-3 text-sm text-kairikos-muted">
              Pulsa el botón para usar esta dirección como email de contacto de tu cuenta.
            </p>
            {state.kind === 'error' ? (
              <p role="alert" className="mt-3 text-sm text-kairikos-danger" data-testid="confirm-email-change-error">
                {state.message}
              </p>
            ) : null}
            {token ? (
              <button type="button" className="btn-primary mt-6" onClick={confirm} disabled={state.kind === 'busy'}>
                {state.kind === 'busy' ? 'Confirmando…' : 'Confirmar este email'}
              </button>
            ) : (
              <a href="/portal/perfil" className="btn-primary mt-6 inline-block">
                Ir a mi perfil
              </a>
            )}
          </>
        )}
      </div>
    </div>
  );
}
