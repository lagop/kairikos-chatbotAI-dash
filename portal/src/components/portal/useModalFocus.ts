'use client';

import { useEffect, useRef, type RefObject } from 'react';
import { FOCUSABLE_SELECTOR, trapTarget } from '@/lib/focus-trap';

// Las ventanas abiertas, de abajo arriba. Hace falta porque se apilan: el
// código de dos pasos se abre encima de otra ventana, y sin esto un solo Escape
// cerraba las dos y cada una se peleaba por el foco con la otra.
const openModals: symbol[] = [];

/**
 * Lo que una ventana debe al teclado: el foco entra al abrirla, no se escapa a
 * la página de detrás, Escape la cierra y, al cerrarse, vuelve a donde estaba.
 *
 * El contenedor necesita `tabIndex={-1}` para poder recibir el foco si dentro
 * no hay nada enfocable (o todo está desactivado mientras se guarda).
 */
export function useModalFocus(ref: RefObject<HTMLElement | null>, onEscape: () => void, active = true): void {
  const escapeRef = useRef(onEscape);
  useEffect(() => {
    escapeRef.current = onEscape;
  });

  useEffect(() => {
    if (!active) return;
    const id = Symbol('modal');
    openModals.push(id);
    const isTop = () => openModals[openModals.length - 1] === id;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const focusables = () =>
      Array.from(ref.current?.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR) ?? []).filter(
        // Sin caja no se ve (por ejemplo, el panel que se oculta en el móvil).
        (el) => el.getClientRects().length > 0,
      );

    // Si algo de dentro ya tiene el foco (un autoFocus), se respeta.
    if (!ref.current?.contains(document.activeElement)) (focusables()[0] ?? ref.current)?.focus();

    const onKeyDown = (e: KeyboardEvent) => {
      // defaultPrevented: quien lo atendió dentro (deshacer una edición con
      // Escape) manda; no se cierra la ventana además.
      if (!isTop() || e.defaultPrevented) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        escapeRef.current();
        return;
      }
      if (e.key !== 'Tab') return;
      const items = focusables();
      const target = trapTarget(items.length, items.indexOf(document.activeElement as HTMLElement), e.shiftKey);
      if (items.length === 0) {
        e.preventDefault();
        ref.current?.focus();
      } else if (target !== null) {
        e.preventDefault();
        items[target].focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);

    return () => {
      document.removeEventListener('keydown', onKeyDown);
      openModals.splice(openModals.indexOf(id), 1);
      // El que la abrió puede haber desaparecido (se borró la fila): entonces
      // no hay a dónde volver y se deja como esté.
      if (previous?.isConnected) previous.focus();
    };
  }, [active, ref]);
}
