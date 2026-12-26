import type { Metadata } from 'next';
import { prisma, isDatabaseConfigured } from '@/lib/prisma';
import { requirePortalSession } from '@/lib/session';
import { resolveClientFromSession } from '@/lib/portal-session';
import { isProductContracted } from '@/lib/client-product-access';
import { listBookingsForClient } from '@/lib/chatbot-bookings';
import { PageHeading } from '@/components/portal/PageHeading';
import { EmptyState } from '@/components/portal/EmptyState';
import { BookingRequestsList } from '@/components/portal/BookingRequestsList';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Citas',
  robots: { index: false, follow: false },
};

// =============================================================================
// Citas, fase A (04/12/2026) — las solicitudes de cita que apuntó el chatbot,
// para confirmarlas o rechazarlas. Ver lib/chatbot-bookings.ts.
//
// De TODOS los chatbots del cliente: una solicitud pendiente es una persona
// esperando, y repartirlas por chatbot escondería las del otro negocio.
//
// A propósito NO está en el menú (portal-nav.ts): la entrada saldría a todos
// los clientes de chatbot, también a los que no tienen agenda (y a la cuenta
// que usa el revisor de Meta). Se llega desde el correo de cada solicitud y
// desde el paso 12. Una entrada condicional, como la de villas, es un paso
// siguiente.
// =============================================================================

const HEADING = {
  eyebrow: 'Chatbot',
  title: 'Citas',
  description:
    'Las citas que ha apuntado tu chatbot. Confirma o rechaza las solicitudes; cancela las que no puedas atender. El chatbot se lo dice al cliente por su chat cuando el canal lo permite.',
};

export default async function BookingRequestsPage() {
  await requirePortalSession();
  const unavailable = (
    <div className="space-y-6">
      <PageHeading {...HEADING} />
      <EmptyState title="No disponible ahora mismo" description="Vuelve a intentarlo en unos minutos." />
    </div>
  );
  if (!isDatabaseConfigured) return unavailable;
  const resolved = await resolveClientFromSession();
  if (!resolved || resolved.source !== 'database') return unavailable;

  if (!(await isProductContracted(prisma, resolved.clientId, 'chatbot'))) {
    return (
      <div className="space-y-6">
        <PageHeading {...HEADING} />
        <EmptyState title="Necesitas el chatbot" description="Las citas las apunta el chatbot en tu agenda (Google Calendar u Outlook)." />
      </div>
    );
  }

  const bookings = await listBookingsForClient(prisma, resolved.clientId);
  return (
    <div className="space-y-6">
      <PageHeading {...HEADING} />
      {bookings.length === 0 ? (
        <EmptyState
          title="Todavía no hay citas"
          description="Cuando el chatbot apunte una cita de tu agenda, aparecerá aquí y te llegará un correo."
        />
      ) : (
        <BookingRequestsList initial={bookings} />
      )}
    </div>
  );
}
