'use client';

import { useEffect } from 'react';
import { ErrorScreen } from '@/components/portal/ErrorScreen';

// Sin <html> ni <body>: este límite se pinta DENTRO del layout del portal, y
// anidar otro documento rompía la cabecera y los estilos. Solo global-error.tsx,
// que sustituye al layout raíz, los lleva.
export default function PortalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error('[portal] runtime error captured by boundary:', error);
  }, [error]);

  return (
    <ErrorScreen
      digest={error.digest}
      reset={reset}
      homeHref="/portal"
      homeLabel="Ir al inicio"
      help="Vuelve a intentarlo. Si sigue igual, escríbenos a contacto@kairikos.com y cuéntanos qué estabas haciendo."
    />
  );
}
