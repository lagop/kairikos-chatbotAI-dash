import type { NextRequest } from 'next/server';
import { handleCalendarOAuthCallback } from '@/lib/calendar-oauth-callback';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

// Citas, fase A (04/12/2026) — vuelta del OAuth de Google Calendar. La URI de
// redirección registrada en Google es ESTA ruta, así que no se mueve; la
// lógica, común con Microsoft, está en lib/calendar-oauth-callback.ts.
export async function GET(req: NextRequest) {
  return handleCalendarOAuthCallback(req, 'google');
}
