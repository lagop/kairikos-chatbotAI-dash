'use client';

import { useEffect } from 'react';

// Sustituye al layout raíz cuando es él el que falla, así que lleva su propio
// <html> y sus estilos en línea: globals.css puede no haber cargado. Sin el
// mensaje del error, por lo mismo que en components/portal/ErrorScreen.tsx.
export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error('[root] runtime error captured by boundary:', error);
  }, [error]);

  return (
    <html lang="es">
      <body
        style={{
          fontFamily: 'system-ui, sans-serif',
          padding: '3rem 1.5rem',
          maxWidth: '36rem',
          margin: '0 auto',
          background: '#f3f4fa',
          color: '#12162b',
          lineHeight: 1.5,
        }}
      >
        <title>No hemos podido cargar la página · Kairikos</title>
        <h1 style={{ fontSize: '1.5rem', marginBottom: '0.75rem' }}>No hemos podido cargar la página</h1>
        <p style={{ color: '#5b6178', marginBottom: '1.5rem' }}>
          Vuelve a intentarlo. Si sigue igual, escríbenos a contacto@kairikos.com y cuéntanos qué estabas haciendo.
        </p>
        <button
          type="button"
          onClick={() => reset()}
          style={{
            background: '#6d3ff2',
            color: '#fff',
            border: 'none',
            padding: '0.7rem 1.25rem',
            borderRadius: '12px',
            cursor: 'pointer',
            fontSize: '0.875rem',
            fontWeight: 600,
          }}
        >
          Reintentar
        </button>
        {error.digest ? (
          <p style={{ color: '#5b6178', fontSize: '0.75rem', marginTop: '1.5rem' }}>Referencia: {error.digest}</p>
        ) : null}
      </body>
    </html>
  );
}
