'use client';

import { useId, useState } from 'react';
import { errorText, NETWORK_ERROR_TEXT } from '@/lib/error-text';

// «Avísame cuando se pueda contratar» — lo que enseña /empezar en vez del alta
// cuando el producto está en lanzamiento (lib/launch.ts). No crea cuenta ni
// pide contraseña: solo hace falta saber a quién escribir.

export function LaunchInterestForm({
  productId,
  productLabel,
  price,
}: {
  productId: string;
  productLabel: string;
  price: string;
}) {
  const id = useId();
  const [name, setName] = useState('');
  const [businessName, setBusinessName] = useState('');
  const [email, setEmail] = useState('');
  const [website, setWebsite] = useState(''); // trampa: vacío en una persona
  const [step, setStep] = useState<'idle' | 'sending' | 'done'>('idle');
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    if (!name.trim()) return setError('Dinos tu nombre.');
    if (!email.includes('@')) return setError('Introduce un email válido.');

    setStep('sending');
    try {
      const res = await fetch('/api/public/launch-interest', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ productId, name, businessName: businessName.trim() || undefined, email, website }),
      });
      if (res.ok) {
        setStep('done');
        return;
      }
      const detail = await res.json().catch(() => null);
      setError(
        detail?.error === 'already_on_sale'
          ? 'Ya se puede contratar. Recarga la página para verlo.'
          : `No te hemos podido apuntar. ${errorText(detail?.error)}`,
      );
    } catch {
      setError(NETWORK_ERROR_TEXT);
    }
    setStep('idle');
  }

  if (step === 'done') {
    return (
      <div className="card space-y-2 text-center" role="status" data-testid="launch-interest-done">
        <h2 className="text-lg font-semibold">Apuntado</h2>
        <p className="text-sm text-kairikos-muted">
          Te escribiremos a <strong className="text-kairikos-text">{email}</strong> en cuanto se pueda contratar{' '}
          {productLabel}. No tienes que hacer nada más, ni pagar nada.
        </p>
      </div>
    );
  }

  return (
    <form onSubmit={onSubmit} className="card space-y-4" noValidate data-testid="launch-interest-form">
      <div>
        <span className="pill-warning">En lanzamiento</span>
        <h2 className="mt-2 text-lg font-semibold">{productLabel}</h2>
        <p className="text-sm text-kairikos-muted">{price}</p>
      </div>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor={`${id}-name`} className="label">
            Tu nombre
          </label>
          <input id={`${id}-name`} className="input" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} autoComplete="name" />
        </div>
        <div>
          <label htmlFor={`${id}-business`} className="label">
            Empresa <span className="text-kairikos-muted">(opcional)</span>
          </label>
          <input
            id={`${id}-business`}
            className="input"
            value={businessName}
            maxLength={200}
            onChange={(e) => setBusinessName(e.target.value)}
            autoComplete="organization"
          />
        </div>
      </div>
      <div>
        <label htmlFor={`${id}-email`} className="label">
          Email
        </label>
        <input
          id={`${id}-email`}
          type="email"
          className="input"
          value={email}
          maxLength={200}
          onChange={(e) => setEmail(e.target.value)}
          autoComplete="email"
          inputMode="email"
        />
      </div>

      {/* Campo trampa — ver SelfServeSignupForm */}
      <div aria-hidden="true" style={{ position: 'absolute', left: '-9999px', width: 1, height: 1, overflow: 'hidden' }}>
        <label htmlFor={`${id}-website`}>Website</label>
        <input id={`${id}-website`} tabIndex={-1} autoComplete="off" value={website} onChange={(e) => setWebsite(e.target.value)} />
      </div>

      <p className="text-xs text-kairikos-muted">
        Usaremos tus datos solo para avisarte de este lanzamiento, y puedes pedir que los borremos cuando quieras. Más en la{' '}
        <a className="underline" href="https://www.kairikos.com/privacidad" target="_blank" rel="noreferrer">
          política de privacidad
        </a>
        .
      </p>

      {error ? (
        <p role="alert" className="text-sm text-kairikos-danger" data-testid="launch-interest-error">
          {error}
        </p>
      ) : null}

      <button type="submit" className="btn-primary w-full" disabled={step === 'sending'} data-testid="launch-interest-submit">
        {step === 'sending' ? 'Enviando…' : 'Avisadme cuando se pueda contratar'}
      </button>
    </form>
  );
}
