-- Citas, fase B (04/12/2026): reserva directa y Outlook / Microsoft 365.
-- Va DESPUÉS de 20261204130000_citas_calendario (fase A) y ANTES de desplegar
-- el código de la fase B. No toca Product.features: Outlook y la reserva
-- directa van detrás del mismo permiso `calendarBooking` (solo Premium).
--
-- 1. El correo de la cuenta deja de ser «de Google»: ahora puede ser de Microsoft.
ALTER TABLE "chatbot_calendar_connection" RENAME COLUMN "google_account_email" TO "account_email";

-- 2. Modo de reserva por agenda. Todas las existentes siguen como estaban.
ALTER TABLE "chatbot_calendar_connection" ADD COLUMN "booking_mode" TEXT NOT NULL DEFAULT 'solicitud';

-- 3. En qué proveedor está el evento de cada cita (las de la fase A, en Google).
ALTER TABLE "chatbot_booking" ADD COLUMN "calendar_provider" TEXT NOT NULL DEFAULT 'google';
