// =============================================================================
// 03/12/2026 — qué hay que poner en la app de Meta para que los avisos de
// WhatsApp, Messenger e Instagram lleguen al portal sin pasar por n8n
// (/api/webhooks/meta). Solo lectura: el token se deriva del App Secret (ver
// lib/meta-webhook.ts), así que no hay nada que guardar.
//
// Los campos de cada objeto se listan aquí porque hacen falta los dos pasos:
// el 03/12 la página de Kairikos estaba bien conectada y suscrita a la app, y
// aun así no llegaba ningún mensaje porque los objetos `page` e `instagram`
// de la app no tenían ningún campo marcado.
// =============================================================================

export interface MetaWebhookSetupProps {
  callbackUrl: string;
  /** null = sin App Secret guardado: todavía no hay token que enseñar. */
  verifyToken: string | null;
}

const OBJECTS: Array<{ object: string; fields: string }> = [
  { object: 'Whatsapp Business Account', fields: 'messages' },
  { object: 'Page', fields: 'messages, messaging_postbacks' },
  { object: 'Instagram', fields: 'messages' },
];

export function MetaWebhookSetup({ callbackUrl, verifyToken }: MetaWebhookSetupProps) {
  return (
    <section className="card space-y-4" aria-label="Webhooks de Meta" data-testid="meta-webhook-setup">
      <h2 className="text-lg font-semibold">Webhooks de Meta</h2>
      <p className="text-sm text-kairikos-muted">
        Los mensajes entrantes llegan directamente al portal. En tu app de Meta, en{' '}
        <strong>Webhooks</strong>, pon esta URL y este token en cada uno de los tres objetos de abajo y marca sus
        campos. Sin los campos marcados Meta no envía nada, aunque la página o el número estén conectados.
      </p>
      <dl className="grid gap-3 text-sm sm:grid-cols-[max-content_1fr]">
        <dt className="font-medium">URL de devolución de llamada</dt>
        <dd>
          <code className="break-all" data-testid="meta-webhook-callback-url">
            {callbackUrl}
          </code>
        </dd>
        <dt className="font-medium">Token de verificación</dt>
        <dd>
          {verifyToken ? (
            <code className="break-all" data-testid="meta-webhook-verify-token">
              {verifyToken}
            </code>
          ) : (
            <span className="text-kairikos-muted">Guarda antes las credenciales de la app.</span>
          )}
        </dd>
      </dl>
      <ul className="list-disc space-y-1 pl-5 text-sm">
        {OBJECTS.map(({ object, fields }) => (
          <li key={object}>
            <strong>{object}</strong>: <code>{fields}</code>
          </li>
        ))}
      </ul>
      <p className="text-sm text-kairikos-muted">
        El token se calcula a partir del App Secret: si lo cambias arriba, cambia también este y hay que volver a
        verificar la URL en Meta.
      </p>
    </section>
  );
}
