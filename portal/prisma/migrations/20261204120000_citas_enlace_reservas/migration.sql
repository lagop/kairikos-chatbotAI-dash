-- Citas desde el chatbot, fase 0 (04/12/2026) — docs/plan-citas-chatbot.md.
--
-- 1. El enlace de reservas por chatbot (una fila por client_product_id, el
--    chatbot es multi-instancia) y su auditoría append-only.
-- 2. El permiso en Product.features: `bookingLink: true`. El precio no está
--    decidido; mientras tanto solo lo trae Premium. Es el valor prudente:
--    dárselo a Pro más tarde es una línea, quitárselo a quien ya lo usa es
--    una conversación. Lo que no tiene la clave, no lo tiene (el código
--    cierra por defecto, ver lib/chatbot-booking-link.ts).
--
-- Hay que aplicarla ANTES de desplegar el código: el cambio de escalón del
-- chatbot (chatbot-config-carryover.ts) consulta la tabla dentro de su
-- transacción. El turno del bot, en cambio, sobrevive sin ella: si la lectura
-- del enlace falla, responde como siempre.

-- CreateTable
CREATE TABLE "chatbot_booking_link" (
    "id" UUID NOT NULL,
    "client_product_id" UUID NOT NULL,
    "client_id" TEXT NOT NULL,
    "url" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "chatbot_booking_link_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "chatbot_booking_link_audit" (
    "id" UUID NOT NULL,
    "booking_link_id" UUID NOT NULL,
    "client_id" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "before" TEXT,
    "after" TEXT,
    "actor_id" TEXT NOT NULL,
    "changed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "chatbot_booking_link_audit_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "chatbot_booking_link_client_product_id_key" ON "chatbot_booking_link"("client_product_id");

-- CreateIndex
CREATE INDEX "chatbot_booking_link_client_id_idx" ON "chatbot_booking_link"("client_id");

-- CreateIndex
CREATE INDEX "chatbot_booking_link_audit_booking_link_id_changed_at_idx" ON "chatbot_booking_link_audit"("booking_link_id", "changed_at");

-- AddForeignKey
ALTER TABLE "chatbot_booking_link" ADD CONSTRAINT "chatbot_booking_link_client_product_id_fkey" FOREIGN KEY ("client_product_id") REFERENCES "ClientProduct"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "chatbot_booking_link" ADD CONSTRAINT "chatbot_booking_link_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "ChatbotClient"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "chatbot_booking_link_audit" ADD CONSTRAINT "chatbot_booking_link_audit_booking_link_id_fkey" FOREIGN KEY ("booking_link_id") REFERENCES "chatbot_booking_link"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Permiso (solo Premium). `||` fusiona sin tocar las demás claves (channels).
UPDATE "Product"
SET "features" = COALESCE("features", '{}'::jsonb) || '{"bookingLink": true}'::jsonb
WHERE "code" = 'chatbot' AND "tier" = 'premium';
