'use client';

import { useEffect } from 'react';
import { ErrorScreen } from '@/components/portal/ErrorScreen';

export default function AdminError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error('[admin] runtime error captured by boundary:', error);
  }, [error]);

  return (
    <ErrorScreen
      digest={error.digest}
      reset={reset}
      homeHref="/admin/portal"
      homeLabel="Ir al panel"
      help="Vuelve a intentarlo. Si sigue igual, busca la referencia de abajo en los registros del contenedor: ahí está el error completo."
    />
  );
}
