import type { NextRequest } from 'next/server';
import { handleCalendarOAuthCallback } from '@/lib/calendar-oauth-callback';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

// Citas, fase B (04/12/2026) — vuelta del OAuth de Outlook / Microsoft 365.
// Es la URI de redirección que se registra en la app de Microsoft Entra
// (tipo «Web»). Lógica común con Google en lib/calendar-oauth-callback.ts.
export async function GET(req: NextRequest) {
  return handleCalendarOAuthCallback(req, 'microsoft');
}
