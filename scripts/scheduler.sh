#!/bin/sh
# =============================================================================
# Kairikos — scheduler loop, run inside the `scheduler` service defined in
# docker-compose.yml. Same "loop + sleep, trap TERM to exit cleanly" shape
# as the backup and certbot services.
#
# WHY THIS EXISTS: the portal's /api/cron/* routes have been live for a
# while, and vercel.json declares schedules for them — but this stack runs
# on Docker, where vercel.json is inert. Nothing was calling them. Every
# scheduled behaviour the portal believes it has was silently never
# running. This container is the missing caller.
#
# It deliberately knows NOTHING about what is due. It hits a list of endpoints
# on a fixed cadence and the application decides what work that tick implies
# — so scheduling logic lives in TypeScript where it is unit-tested,
# instead of in a crontab nobody can test and everybody forgets to update.
# That is also why the tick can be coarse: each job re-checks its own
# due-ness (the isDigestDue pattern), so a missed tick delays work rather
# than skipping it.
# =============================================================================

set -eu

BASE_URL="${SCHEDULER_TARGET_URL:-http://app:3000}"
INTERVAL_SECONDS="${SCHEDULER_INTERVAL_SECONDS:-300}"
# La pausa del bucle rápido (ver FAST_ENDPOINTS más abajo).
FAST_INTERVAL_SECONDS="${SCHEDULER_FAST_INTERVAL_SECONDS:-60}"
# Long enough for a sweep that transcribes a backlog, short enough that a
# wedged request cannot stall the loop indefinitely.
TIMEOUT_SECONDS="${SCHEDULER_TIMEOUT_SECONDS:-120}"

if [ -z "${CRON_SECRET:-}" ]; then
  echo "[scheduler] CRON_SECRET is not set — refusing to start."
  echo "[scheduler] Without it every request would 401 and the loop would"
  echo "[scheduler] spin quietly forever, which looks exactly like working."
  exit 1
fi

# Endpoints to hit each tick. Add new ones here; each must be idempotent
# and safe to call more often than its work actually needs, because that
# is exactly what will happen.
ENDPOINTS="/api/cron/daily-call-list /api/cron/public-drafts /api/cron/inbound-follow-up /api/cron/sync-pack-discounts /api/cron/gbp-managed-posts /api/cron/recovery-tick /api/cron/prospecting-tick /api/cron/sync-seo-search-console /api/cron/generate-seo-content /api/cron/sync-seo-analytics /api/cron/sync-google-reviews /api/cron/sync-channel-webhooks /api/cron/generate-conversation-digests /api/cron/classify-leads /api/cron/crawl-knowledge /api/cron/wizard-auto-approve /api/cron/audit-seo-sites /api/cron/seo-draft-auto-approve /api/cron/seo-draft-auto-publish /api/cron/client-health-tick /api/cron/retention-purge /api/cron/places-retention /api/cron/villas-tick /api/cron/cartera-tick"

# 26/12/2026 — los que tienen a una persona esperando van en su propio bucle.
# Con los 26 en serie y hasta 120 s cada uno, un generador de contenido lento
# retrasaba el «hemos visto tu llamada» de recall mucho más que los cinco
# minutos que promete la pausa. Aquí el aviso solo espera a su propio bucle.
#
# Solo lo urgente: cada ruta que entre aquí se llama cinco veces más.
FAST_ENDPOINTS="/api/cron/recall-tick /api/cron/chatbot-bookings-tick"

hit() {
  now="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  # -f so a non-2xx is a failure; -sS to stay quiet unless something
  # goes wrong. Never `set -e`-fatal: one bad tick must not kill the
  # loop and take every future tick with it.
  if body="$(curl -fsS --max-time "$TIMEOUT_SECONDS" \
      -H "Authorization: Bearer ${CRON_SECRET}" \
      "${BASE_URL}$1" 2>&1)"; then
    echo "[scheduler] ${now} $1 OK ${body}"
  else
    echo "[scheduler] ${now} $1 FAILED: ${body}"
  fi
}

# run_loop <pausa> <ruta>... — las rutas en serie, la pausa, y otra vez. Un
# bucle nunca se solapa consigo mismo: la vuelta siguiente no empieza hasta que
# curl ha terminado o se ha rendido. (Si curl se rinde, el servidor puede
# seguir trabajando; de ese solape se ocupa la aplicación, en lib/cron-route.ts
# y reclamando cada envío antes de mandarlo.)
run_loop() {
  pause="$1"
  shift
  while :; do
    for path in "$@"; do
      hit "$path"
    done
    sleep "$pause"
  done
}

# Cada bucle corre en segundo plano y este proceso (el PID 1 del contenedor)
# solo espera. Así TERM se atiende al momento: con curl en primer plano, sh no
# ejecuta el trap hasta que curl vuelve, y Docker mata a los 10 segundos.
#
# Si un bucle muere por su cuenta, el contenedor sale con error para que Docker
# lo reinicie entero: medio scheduler vivo parecería uno que funciona.
stop_loops() {
  trap - TERM INT
  kill "$FAST_PID" "$SLOW_PID" 2>/dev/null || :
}

echo "[scheduler] starting — target=${BASE_URL} interval=${INTERVAL_SECONDS}s fast=${FAST_INTERVAL_SECONDS}s"

# shellcheck disable=SC2086 # una ruta por palabra
run_loop "$FAST_INTERVAL_SECONDS" $FAST_ENDPOINTS &
FAST_PID=$!
# shellcheck disable=SC2086
run_loop "$INTERVAL_SECONDS" $ENDPOINTS &
SLOW_PID=$!

trap 'echo "[scheduler] received TERM, exiting"; stop_loops; exit 0' TERM INT

while kill -0 "$FAST_PID" 2>/dev/null && kill -0 "$SLOW_PID" 2>/dev/null; do
  sleep 5 &
  wait $! || :
done

echo "[scheduler] a loop died, exiting so Docker restarts us"
stop_loops
exit 1
