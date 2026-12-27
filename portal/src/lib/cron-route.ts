import 'server-only';
import { NextResponse, type NextRequest } from 'next/server';
import { isDatabaseConfigured } from './prisma';
import { isAuthorizedCronRequest } from './cron-auth';
import { alertCronFailure, describeCronError, type CronFailure } from './cron-alerts';
import { logError } from './observability';

// =============================================================================
// 26/12/2026 — lo que comparten las rutas de /api/cron/*, en un sitio.
//
//   1. CRON_SECRET delante, y 503 sin base de datos. Como antes, pero una vez.
//   2. Un cron no se solapa consigo mismo. El scheduler se rinde a los 120 s y
//      vuelve a llamar, pero aquí nadie cancela el trabajo: la segunda pasada
//      corría encima de la primera. Ahora contesta «ya está en marcha» y se va.
//      Es una guarda EN MEMORIA, buena porque hay un solo contenedor `app`; en
//      el relevo de un despliegue puede haber dos un momento, y por eso cada
//      envío además se reclama en su fila antes de salir.
//   3. Lo que falla se avisa por correo, una vez al día por cron.
//
// Un cron que lanza responde 500, para que el scheduler lo apunte como FAILED.
// =============================================================================

/** Pasado esto se deja entrar a otra pasada: una promesa que no vuelve nunca no
 *  puede apagar el cron hasta el próximo despliegue. */
const STUCK_AFTER_MS = 30 * 60_000;

const running = new Map<string, number>();

export interface CronRun {
  /** Apunta el fallo de una parte sin parar las demás. Va al log y al correo. */
  fail(task: string, error: unknown): void;
  /** Corre una parte aislada: si lanza, lo apunta y devuelve `{ok:false}`. */
  task<T>(name: string, fn: () => Promise<T>): Promise<{ ok: true; result: T } | { ok: false; error: string }>;
}

export function cronRoute(
  name: string,
  handler: (cron: CronRun) => Promise<unknown>,
  opts: { ready?: () => Promise<boolean> } = {},
) {
  return async function GET(req: NextRequest): Promise<NextResponse> {
    if (!isAuthorizedCronRequest(req)) {
      return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
    }
    if (!isDatabaseConfigured || (opts.ready && !(await opts.ready()))) {
      return NextResponse.json({ error: 'service_unavailable' }, { status: 503 });
    }

    const startedAt = Date.now();
    const previous = running.get(name);
    if (previous !== undefined && startedAt - previous < STUCK_AFTER_MS) {
      return NextResponse.json({ ok: true, skipped: 'already_running' });
    }
    running.set(name, startedAt);

    const failures: CronFailure[] = [];
    const cron: CronRun = {
      fail(task, error) {
        failures.push({ task, error });
        logError(`cron.${name}.task_failed`, error, { task });
      },
      async task(task, fn) {
        try {
          return { ok: true, result: await fn() };
        } catch (error) {
          cron.fail(task, error);
          return { ok: false, error: error instanceof Error ? error.message : 'unknown error' };
        }
      },
    };

    try {
      const body = await handler(cron);
      return body instanceof NextResponse ? body : NextResponse.json(body);
    } catch (error) {
      cron.fail('tick', error);
      return NextResponse.json({ ok: false, error: describeCronError(error) }, { status: 500 });
    } finally {
      // Solo si sigue siendo la suya: una pasada atascada que por fin acaba no
      // puede borrar la marca de la que la relevó.
      if (running.get(name) === startedAt) running.delete(name);
      if (failures.length > 0) await alertCronFailure(name, failures);
    }
  };
}
