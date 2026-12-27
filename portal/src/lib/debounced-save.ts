// =============================================================================
// Guardado con retardo que no pierde lo último.
//
// El asistente guarda el borrador 800 ms después de la última tecla. Quien
// escribía y pulsaba «siguiente» enseguida perdía ese último cambio: al
// desmontarse la página, el temporizador se quedaba sin nadie que guardara.
// `flush` adelanta lo pendiente; se llama al desmontar y al cerrar la pestaña.
//
// Aparte del componente para poder probarlo sin DOM.
// =============================================================================

export interface DebouncedSave<T> {
  schedule(value: T): void;
  /** Guarda ya lo que estuviera esperando, si había algo. */
  flush(): void;
  /** Olvida lo pendiente: otro guardado va a llevar ya ese valor. */
  cancel(): void;
}

export function createDebouncedSave<T>(save: (value: T, reason: 'timer' | 'flush') => void, delayMs: number): DebouncedSave<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pending: { value: T } | null = null;

  function take(): { value: T } | null {
    if (timer) clearTimeout(timer);
    timer = null;
    const current = pending;
    pending = null;
    return current;
  }

  return {
    schedule(value) {
      take();
      pending = { value };
      timer = setTimeout(() => {
        const current = take();
        if (current) save(current.value, 'timer');
      }, delayMs);
    },
    flush() {
      const current = take();
      if (current) save(current.value, 'flush');
    },
    cancel() {
      take();
    },
  };
}
