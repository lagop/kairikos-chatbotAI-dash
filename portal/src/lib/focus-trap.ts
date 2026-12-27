// =============================================================================
// Foco dentro de una ventana (diálogo, cajón del menú, editor a pantalla
// completa). Lo que decide a dónde va el foco, separado del hook para poder
// probarlo sin DOM: ver src/components/portal/useModalFocus.ts.
// =============================================================================

/** Lo que se puede alcanzar con el tabulador dentro de una ventana. */
export const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  'iframe',
  'summary',
  '[contenteditable="true"]',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

/**
 * A qué elemento hay que saltar al pulsar Tab, o `null` si el navegador ya lo
 * hace bien solo. Solo se interviene en los bordes: del último al primero, del
 * primero al último, y cuando el foco se había quedado fuera (`current` -1).
 */
export function trapTarget(count: number, current: number, shift: boolean): number | null {
  if (count === 0) return null;
  if (current < 0) return shift ? count - 1 : 0;
  if (shift && current === 0) return count - 1;
  if (!shift && current === count - 1) return 0;
  return null;
}
