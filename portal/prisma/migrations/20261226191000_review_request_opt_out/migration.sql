-- 26/12/2026 — baja de las peticiones de reseña. Ver ReviewRequestOptOut y
-- ReviewRequest.unsubscribeToken en schema.prisma.
--
-- Aditiva. Rollback:
--   DROP TABLE "review_request_opt_outs";
--   ALTER TABLE "ReviewRequest" DROP COLUMN "unsubscribe_token";
ALTER TABLE "ReviewRequest" ADD COLUMN "unsubscribe_token" TEXT;
CREATE UNIQUE INDEX "ReviewRequest_unsubscribe_token_key" ON "ReviewRequest"("unsubscribe_token");

CREATE TABLE "review_request_opt_outs" (
    "id" UUID NOT NULL,
    "client_id" TEXT NOT NULL,
    "recipient" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "review_request_opt_outs_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "review_request_opt_outs_client_id_recipient_key" ON "review_request_opt_outs"("client_id", "recipient");

ALTER TABLE "review_request_opt_outs" ADD CONSTRAINT "review_request_opt_outs_client_id_fkey"
    FOREIGN KEY ("client_id") REFERENCES "ChatbotClient"("id") ON DELETE CASCADE ON UPDATE CASCADE;
