-- Citas, fase C (04/12/2026): avisos a la persona y recordatorios.
--
-- Va DESPUÉS de 20261204130000_citas_calendario (fase A) y de
-- 20261204170000_citas_reserva_directa_outlook (fase B), y ANTES de desplegar
-- el código: el barrido de recordatorios corre cada 5 minutos desde el
-- scheduler y consulta estas columnas.
--
-- Solo añade columnas con valor por defecto o nulas: ninguna fila existente
-- cambia de significado. Las agendas que ya existan nacen recordando 24 h
-- antes, igual que las nuevas.

ALTER TABLE "chatbot_calendar_connection" ADD COLUMN "reminder_hours" INTEGER DEFAULT 24;

ALTER TABLE "chatbot_booking" ADD COLUMN "notice_outcome" TEXT;
ALTER TABLE "chatbot_booking" ADD COLUMN "reminder_at" TIMESTAMP(3);
ALTER TABLE "chatbot_booking" ADD COLUMN "reminder_outcome" TEXT;

CREATE INDEX "chatbot_booking_status_starts_at_idx" ON "chatbot_booking"("status", "starts_at");
