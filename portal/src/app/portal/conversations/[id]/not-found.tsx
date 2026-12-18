import { headers } from 'next/headers';
import Link from 'next/link';
import { loginPathFor } from '@/lib/login-return';
import { getSession } from '@/lib/session';

// 18/12/2026 — casi siempre se llega aquí desde el enlace de un correo con la
// sesión de otra cuenta. No se dice si la conversación existe en otra: solo
// con qué cuenta se ha entrado y cómo cambiar.
export default async function ConversationNotFound() {
  const { email } = await getSession();
  const returnTo = loginPathFor((await headers()).get('x-pathname'));
  return (
    <div className="card mx-auto max-w-md text-center" data-testid="conversation-not-found">
      <h1 className="text-2xl font-semibold tracking-tight">No encontramos esa conversación</h1>
      <p className="mt-3 text-sm text-kairikos-muted">
        No está en la cuenta con la que has entrado{email ? <> (<strong className="break-all">{email}</strong>)</> : null}, o ya se ha
        borrado. Si el enlace te llegó a otra dirección, entra con esa cuenta.
      </p>
      <form action="/api/portal/logout" method="post" className="mt-6">
        <input type="hidden" name="return_to" value={returnTo} />
        <button type="submit" className="btn-primary">
          Entrar con otra cuenta
        </button>
      </form>
      <Link href="/portal/conversations" className="mt-4 inline-block text-sm underline">
        Ver mis conversaciones
      </Link>
    </div>
  );
}
