-- 18/12/2026 — direcciones a las que Resend no está entregando los correos del
-- portal. Ver EmailDeliveryProblem en prisma/schema.prisma.

CREATE TABLE "email_delivery_problems" (
    "email" TEXT NOT NULL,
    "client_id" TEXT,
    "kind" TEXT NOT NULL,
    "reason" TEXT,
    "since" TIMESTAMP(3) NOT NULL,
    "last_at" TIMESTAMP(3) NOT NULL,
    "alerted_at" TIMESTAMP(3),
    "resolved_at" TIMESTAMP(3),

    CONSTRAINT "email_delivery_problems_pkey" PRIMARY KEY ("email")
);

CREATE INDEX "email_delivery_problems_client_id_idx" ON "email_delivery_problems"("client_id");

ALTER TABLE "email_delivery_problems" ADD CONSTRAINT "email_delivery_problems_client_id_fkey"
    FOREIGN KEY ("client_id") REFERENCES "ChatbotClient"("id") ON DELETE CASCADE ON UPDATE CASCADE;
