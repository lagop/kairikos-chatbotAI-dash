-- Deshace 20261204230000_citas_cambiar_dia. Solo hace falta si se vuelve al
-- código anterior: ese no lee ni escribe esta columna.
ALTER TABLE "chatbot_booking" DROP CONSTRAINT IF EXISTS "chatbot_booking_replaces_booking_id_fkey";
DROP INDEX IF EXISTS "chatbot_booking_replaces_booking_id_idx";
ALTER TABLE "chatbot_booking" DROP COLUMN IF EXISTS "replaces_booking_id";
