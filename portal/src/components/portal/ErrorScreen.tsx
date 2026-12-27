'use client';

/**
 * Lo que se ve cuando una página falla, dentro de su cabecera y su menú.
 *
 * Sin el mensaje del error: en producción Next lo sustituye por un texto en
 * inglés, y en desarrollo ya está la consola. Y sin prometer que «el equipo ha
 * sido notificado», que no era verdad: nada avisa a nadie. La referencia
 * (digest) sí sirve: es la que aparece en los registros del servidor.
 */
export function ErrorScreen({
  digest,
  reset,
  homeHref,
  homeLabel,
  help,
}: {
  digest?: string;
  reset: () => void;
  homeHref: string;
  homeLabel: string;
  help: React.ReactNode;
}) {
  return (
    <section className="card mx-auto max-w-xl space-y-4" role="alert" data-testid="error-screen">
      <h1 className="text-xl font-semibold">No hemos podido cargar esta página</h1>
      <p className="text-sm text-kairikos-muted">{help}</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn-primary" onClick={() => reset()}>
          Reintentar
        </button>
        {/* <a> y no <Link>: una carga completa sale también de un fallo del
            propio cliente, que una navegación interna arrastraría. */}
        <a href={homeHref} className="btn-ghost">
          {homeLabel}
        </a>
      </div>
      {digest ? <p className="text-xs text-kairikos-muted">Referencia: {digest}</p> : null}
    </section>
  );
}
