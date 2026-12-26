-- Rollback de 20261204120000_citas_enlace_reservas.
--
-- Borra los enlaces guardados y su historial. Si algún negocio ya lo había
-- configurado, apúntalo antes: no hay otra copia.

UPDATE "Product"
SET "features" = "features" - 'bookingLink'
WHERE "code" = 'chatbot';

DROP TABLE "chatbot_booking_link_audit";
DROP TABLE "chatbot_booking_link";
