-- =============================================================================
-- Citas, fase A (04/12/2026): el chatbot mira el Google Calendar del negocio,
-- ofrece huecos libres de verdad y deja la cita como SOLICITUD que el negocio
-- confirma desde el portal. Ver docs/plan-citas-chatbot.md.
--
-- Cuatro tablas nuevas y ningún cambio en las existentes. Va DESPUÉS de
-- 20261204120000_citas_enlace_reservas (fase 0) y, como aquella, se aplica
-- ANTES de desplegar el código: el traspaso de escalón
-- (chatbot-config-carryover.ts) consulta chatbot_calendar_connection y
-- chatbot_booking dentro de su transacción.
--
-- Permiso: Product.features.calendarBooking, cerrado por defecto. Se da SOLO a
-- Premium, igual que el enlace de reservas de la fase 0 (decisión del
-- propietario del 04/12/2026). Aun con el permiso, nada cambia para nadie
-- hasta que el negocio conecta su agenda Y lo enciende en el paso 12, y para
-- conectar hace falta el cliente OAuth de Google, que hoy no existe.
--
-- Deshacer: rollback.sql en esta misma carpeta.
-- =============================================================================

-- CreateTable
CREATE TABLE "chatbot_calendar_connection" (
    "id" UUID NOT NULL,
    "client_product_id" UUID NOT NULL,
    "client_id" TEXT NOT NULL,
    "provider" TEXT NOT NULL DEFAULT 'google',
    "google_account_email" TEXT,
    "calendar_id" TEXT NOT NULL DEFAULT 'primary',
    "calendar_name" TEXT,
    "refresh_token_ciphertext" BYTEA NOT NULL,
    "refresh_token_iv" BYTEA NOT NULL,
    "refresh_token_tag" BYTEA NOT NULL,
    "scopes" TEXT[],
    "status" TEXT NOT NULL DEFAULT 'active',
    "last_error" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "default_duration_minutes" INTEGER NOT NULL DEFAULT 30,
    "lead_minutes" INTEGER NOT NULL DEFAULT 120,
    "buffer_minutes" INTEGER NOT NULL DEFAULT 0,
    "horizon_days" INTEGER NOT NULL DEFAULT 14,
    "connected_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "chatbot_calendar_connection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "chatbot_calendar_audit" (
    "id" UUID NOT NULL,
    "client_product_id" UUID NOT NULL,
    "client_id" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "before" JSONB,
    "after" JSONB,
    "actor_id" TEXT NOT NULL,
    "changed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "chatbot_calendar_audit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "chatbot_booking" (
    "id" UUID NOT NULL,
    "client_product_id" UUID NOT NULL,
    "client_id" TEXT NOT NULL,
    "conversation_id" TEXT,
    "channel" TEXT,
    "status" TEXT NOT NULL DEFAULT 'solicitada',
    "service_name" TEXT,
    "customer_name" TEXT,
    "starts_at" TIMESTAMP(3) NOT NULL,
    "ends_at" TIMESTAMP(3) NOT NULL,
    "timezone" TEXT NOT NULL,
    "calendar_id" TEXT NOT NULL,
    "external_event_id" TEXT,
    "decided_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "chatbot_booking_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "chatbot_booking_audit" (
    "id" UUID NOT NULL,
    "booking_id" UUID NOT NULL,
    "client_id" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "from_status" TEXT,
    "to_status" TEXT NOT NULL,
    "actor_id" TEXT NOT NULL,
    "changed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "chatbot_booking_audit_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "chatbot_calendar_connection_client_product_id_key" ON "chatbot_calendar_connection"("client_product_id");

-- CreateIndex
CREATE INDEX "chatbot_calendar_connection_client_id_idx" ON "chatbot_calendar_connection"("client_id");

-- CreateIndex
CREATE INDEX "chatbot_calendar_audit_client_product_id_changed_at_idx" ON "chatbot_calendar_audit"("client_product_id", "changed_at");

-- CreateIndex
CREATE INDEX "chatbot_booking_client_product_id_status_starts_at_idx" ON "chatbot_booking"("client_product_id", "status", "starts_at");

-- CreateIndex
CREATE INDEX "chatbot_booking_client_id_idx" ON "chatbot_booking"("client_id");

-- CreateIndex
CREATE INDEX "chatbot_booking_audit_booking_id_changed_at_idx" ON "chatbot_booking_audit"("booking_id", "changed_at");

-- AddForeignKey
ALTER TABLE "chatbot_calendar_connection" ADD CONSTRAINT "chatbot_calendar_connection_client_product_id_fkey" FOREIGN KEY ("client_product_id") REFERENCES "ClientProduct"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "chatbot_calendar_connection" ADD CONSTRAINT "chatbot_calendar_connection_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "ChatbotClient"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "chatbot_calendar_audit" ADD CONSTRAINT "chatbot_calendar_audit_client_product_id_fkey" FOREIGN KEY ("client_product_id") REFERENCES "ClientProduct"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "chatbot_booking" ADD CONSTRAINT "chatbot_booking_client_product_id_fkey" FOREIGN KEY ("client_product_id") REFERENCES "ClientProduct"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "chatbot_booking" ADD CONSTRAINT "chatbot_booking_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "ChatbotClient"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "chatbot_booking" ADD CONSTRAINT "chatbot_booking_conversation_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "ChatbotConversation"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "chatbot_booking_audit" ADD CONSTRAINT "chatbot_booking_audit_booking_id_fkey" FOREIGN KEY ("booking_id") REFERENCES "chatbot_booking"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Permiso: solo Premium. Sin la clave (o con otro valor que no sea true), no hay
-- agenda aunque haya una conectada: lib/chatbot-calendar.ts cierra por defecto.
UPDATE "Product"
SET "features" = COALESCE("features", '{}'::jsonb) || '{"calendarBooking": true}'::jsonb
WHERE "code" = 'chatbot' AND "tier" = 'premium';
