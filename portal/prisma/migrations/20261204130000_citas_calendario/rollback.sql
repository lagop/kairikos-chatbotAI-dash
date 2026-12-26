-- Deshace 20261204130000_citas_calendario. Borra las solicitudes de cita y
-- las agendas conectadas: los eventos que ya estén en los Google Calendar de
-- los negocios NO se borran (son suyos). Antes de ejecutarlo en producción,
-- exporta chatbot_booking si tiene filas.
UPDATE "Product" SET "features" = "features" - 'calendarBooking' WHERE "code" = 'chatbot';

DROP TABLE "chatbot_booking_audit";
DROP TABLE "chatbot_booking";
DROP TABLE "chatbot_calendar_audit";
DROP TABLE "chatbot_calendar_connection";
