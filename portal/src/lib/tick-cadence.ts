import 'server-only';

// =============================================================================
// 26/12/2026 — «esto, como mucho cada N minutos», para los ticks rápidos.
//
// recall-tick y chatbot-bookings-tick pasaron de llamarse cada cinco minutos a
// cada minuto (scripts/scheduler.sh), porque llevan avisos con una persona
// esperando. Lo que va con ellos —sincronizar plantillas con Meta, recontar el
// consumo— no corre prisa, y a cada minuto serían cinco veces más llamadas a
// Meta para el mismo resultado.
//
// En memoria y no en la base: si el proceso se reinicia, lo peor que pasa es
// una pasada de más, que es justo lo que cada trabajo ya aguanta. NO vale para
// decidir si se manda algo a alguien; para eso, un cursor en su fila.
// =============================================================================

const lastRunAt = new Map<string, number>();

/**
 * Lo que falló, dentro de un rato. Un correo que Resend rechaza no se arregla en
 * cinco minutos, y sin esto se reintentaría 288 veces al día.
 */
export class RetryLater {
  private readonly until = new Map<string, number>();
  constructor(private readonly minutes: number) {}
  waiting(key: string, now: Date): boolean {
    return (this.until.get(key) ?? 0) > now.getTime();
  }
  postpone(key: string, now: Date): void {
    this.until.set(key, now.getTime() + this.minutes * 60_000);
  }
}

/** true como mucho una vez cada `minutes` por clave; al decir true, lo apunta. */
export function dueEvery(key: string, minutes: number, now: Date = new Date()): boolean {
  const last = lastRunAt.get(key);
  // Diez segundos de margen: el bucle no cae siempre en el mismo segundo, y sin
  // él «cada 5» sería cada 6 la mitad de las veces.
  if (last !== undefined && now.getTime() - last < minutes * 60_000 - 10_000) return false;
  lastRunAt.set(key, now.getTime());
  return true;
}
