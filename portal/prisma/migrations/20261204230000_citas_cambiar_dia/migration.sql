-- Citas (04/12/2026): la persona cambia su cita de día desde el chat.
--
-- Va DESPUÉS de 20261204130000_citas_calendario, 20261204170000_citas_reserva_directa_outlook
-- y 20261204200000_citas_recordatorios, y ANTES de desplegar el código: la
-- lista de /portal/citas lee esta columna.
--
-- Solo añade una columna nula: ninguna cita existente cambia de significado.
-- ON DELETE SET NULL: si se borra la cita vieja (se borra el cliente o su
-- contratación), la nueva sigue y solo pierde la referencia.

ALTER TABLE "chatbot_booking" ADD COLUMN "replaces_booking_id" UUID;

CREATE INDEX "chatbot_booking_replaces_booking_id_idx" ON "chatbot_booking"("replaces_booking_id");

ALTER TABLE "chatbot_booking" ADD CONSTRAINT "chatbot_booking_replaces_booking_id_fkey" FOREIGN KEY ("replaces_booking_id") REFERENCES "chatbot_booking"("id") ON DELETE SET NULL ON UPDATE CASCADE;
