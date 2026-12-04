-- Deshace 20261204170000_citas_reserva_directa_outlook. Ojo: las agendas de
-- Microsoft que haya conectadas quedan con provider = 'microsoft' y el código
-- de la fase A las trataría como de Google; bórralas antes (o desconéctalas
-- desde el paso 12) si vuelves a la fase A.
ALTER TABLE "chatbot_booking" DROP COLUMN "calendar_provider";
ALTER TABLE "chatbot_calendar_connection" DROP COLUMN "booking_mode";
ALTER TABLE "chatbot_calendar_connection" RENAME COLUMN "account_email" TO "google_account_email";
