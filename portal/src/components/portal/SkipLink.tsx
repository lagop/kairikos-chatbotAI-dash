/** Salta el menú con el teclado: es lo primero que recibe el foco y solo se ve
 *  entonces. Cada layout pone `id="contenido"` en su <main>. */
export function SkipLink() {
  return (
    <a
      href="#contenido"
      className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-lg focus:bg-kairikos-surface focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-kairikos-text focus:shadow-xl focus:ring-2 focus:ring-kairikos-accent"
    >
      Saltar al contenido
    </a>
  );
}
