-- Deshace 20261204200000_citas_recordatorios. Solo hace falta si se vuelve al
-- código de la fase B: este no lee ni escribe estas columnas.
DROP INDEX IF EXISTS "chatbot_booking_status_starts_at_idx";
ALTER TABLE "chatbot_booking" DROP COLUMN IF EXISTS "reminder_outcome";
ALTER TABLE "chatbot_booking" DROP COLUMN IF EXISTS "reminder_at";
ALTER TABLE "chatbot_booking" DROP COLUMN IF EXISTS "notice_outcome";
ALTER TABLE "chatbot_calendar_connection" DROP COLUMN IF EXISTS "reminder_hours";
