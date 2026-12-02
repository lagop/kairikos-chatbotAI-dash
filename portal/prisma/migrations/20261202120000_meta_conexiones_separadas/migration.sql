-- 02/12/2026 — conexión de Meta del chatbot en dos flujos.
--
-- 1. Tercer id de configuración de Facebook Login for Business: el de
--    Messenger e Instagram (variación General, token de usuario). El de
--    registro insertado (config_id) queda solo para WhatsApp.
-- 2. Marca de conexión creada a mano por un operador (número que ya está en
--    la Cloud API y que el registro insertado no deja elegir). Al
--    desconectarla no se revoca el token, que es de un usuario del sistema y
--    suele servir a más conexiones.
--
-- Las dos columnas admiten el valor por defecto sin reescribir datos.

ALTER TABLE "MetaOperatorCredential" ADD COLUMN "pages_config_id" TEXT;

ALTER TABLE "MetaChannelConnection" ADD COLUMN "is_manual" BOOLEAN NOT NULL DEFAULT false;
