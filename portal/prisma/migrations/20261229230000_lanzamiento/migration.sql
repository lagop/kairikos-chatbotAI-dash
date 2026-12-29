-- 29/12/2026 — «en lanzamiento» (lib/launch.ts): se anuncia con su precio, pero
-- el cliente no lo puede pagar todavía; deja un contacto y se le avisa.
ALTER TABLE "Product" ADD COLUMN "launch_pending" BOOLEAN NOT NULL DEFAULT false;

-- Lo que hoy depende de Meta o de Google. El Chatbot Web sigue a la venta: no
-- necesita a ninguno de los dos. Se abre desde /admin/portal/settings/launch.
UPDATE "Product" SET "launch_pending" = true
WHERE "code" IN ('reviews', 'recall', 'gbp_managed')
   OR ("code" = 'chatbot' AND "tier" IN ('pro', 'premium'));

CREATE TABLE "launch_interest" (
    "id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "email" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "business_name" TEXT,
    "ip_hash" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "launch_interest_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "launch_interest_product_id_email_key" ON "launch_interest"("product_id", "email");
CREATE INDEX "launch_interest_created_at_idx" ON "launch_interest"("created_at");
ALTER TABLE "launch_interest" ADD CONSTRAINT "launch_interest_product_id_fkey"
    FOREIGN KEY ("product_id") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;
