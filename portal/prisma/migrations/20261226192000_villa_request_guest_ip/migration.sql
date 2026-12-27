-- Reserva inmediata de villas: tope de reservas sin pagar por persona. La IP va
-- con clave (lib/ip-hash.ts), nunca en claro. NULL en todo lo anterior: esas
-- solicitudes solo se cuentan por email.
ALTER TABLE "villa_booking_request" ADD COLUMN "guest_ip_hash" TEXT;
