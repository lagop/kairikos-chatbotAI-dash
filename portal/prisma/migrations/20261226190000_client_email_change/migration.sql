-- 26/12/2026 — el email de contacto que cambia el cliente solo se aplica cuando
-- lo confirma desde el buzón nuevo. Ver ClientEmailChange en schema.prisma.
--
-- Aditiva: tabla nueva, no toca filas existentes.
-- Rollback: DROP TABLE "client_email_changes";
CREATE TABLE "client_email_changes" (
    "id" UUID NOT NULL,
    "client_id" TEXT NOT NULL,
    "previous_email" TEXT NOT NULL,
    "new_email" TEXT NOT NULL,
    "token_hash" TEXT NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "used_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "client_email_changes_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "client_email_changes_token_hash_key" ON "client_email_changes"("token_hash");
CREATE INDEX "client_email_changes_client_id_created_at_idx" ON "client_email_changes"("client_id", "created_at");

ALTER TABLE "client_email_changes" ADD CONSTRAINT "client_email_changes_client_id_fkey"
    FOREIGN KEY ("client_id") REFERENCES "ChatbotClient"("id") ON DELETE CASCADE ON UPDATE CASCADE;
