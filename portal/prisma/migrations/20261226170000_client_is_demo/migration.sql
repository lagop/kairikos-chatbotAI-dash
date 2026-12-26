-- Separar las cuentas de demostración de las internas.
--
-- Aditiva y con DEFAULT: el código anterior sigue funcionando con ella puesta.
-- No se convierte ninguna cuenta: qué internas son en realidad demos lo sabe
-- el operador, no la base de datos. Se cambia en la ficha del cliente.
--
-- Rollback: ALTER TABLE "ChatbotClient" DROP COLUMN "is_demo";
ALTER TABLE "ChatbotClient" ADD COLUMN "is_demo" BOOLEAN NOT NULL DEFAULT false;
