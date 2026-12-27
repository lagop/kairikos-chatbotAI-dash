import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

// Esta ruta dice que el PROCESO vive, y nada más. No mira la base a propósito:
// es el healthcheck de Docker, y Traefik retira del enrutado un contenedor
// «unhealthy». Con un 503 aquí, un minuto de Postgres caído dejaría sin servir
// también lo que no la necesita, incluida la página de error, y el scheduler no
// arrancaría. Para saber si la base responde está
// /api/health/ready, que es la que hay que vigilar desde fuera.
export async function GET() {
  return NextResponse.json(
    { status: 'ok', service: 'kairikos-portal', timestamp: new Date().toISOString() },
    { status: 200 }
  );
}
