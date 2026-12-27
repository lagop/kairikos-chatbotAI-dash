import type { Metadata } from 'next';
import { Suspense } from 'react';
import ConfirmEmailChange from './_client';

export const metadata: Metadata = {
  title: 'Confirma tu nuevo email',
  description: 'Confirma el nuevo email de contacto de tu cuenta de Kairikos.',
  alternates: { canonical: '/portal/confirmar-email' },
  // El token va en la URL: que no salga en el Referer de ningún enlace.
  referrer: 'no-referrer',
  robots: { index: false, follow: false },
};

export default function ConfirmEmailChangePage() {
  return (
    <Suspense>
      <ConfirmEmailChange />
    </Suspense>
  );
}
