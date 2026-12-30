-- Avisos automáticos por el número propio (vinculado con QR): cola de salida con
-- horario, pausas y topes. Nace apagada: no sale nada hasta que se encienda en el panel.
CREATE TYPE "EstadoSalidaWhatsApp" AS ENUM ('pendiente', 'enviando', 'enviada', 'fallida', 'cancelada');

CREATE TABLE "salidas_whatsapp" (
    "id" UUID NOT NULL,
    "notificacion_id" UUID NOT NULL,
    "cliente_id" UUID,
    "suscripcion_id" UUID,
    "telefono" VARCHAR(20) NOT NULL,
    "plantilla" VARCHAR(60) NOT NULL,
    "cuerpo_cifrado" TEXT,
    "texto_bandeja" VARCHAR(4096),
    "prioridad" SMALLINT NOT NULL DEFAULT 5,
    "estado" "EstadoSalidaWhatsApp" NOT NULL DEFAULT 'pendiente',
    "programada_para" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "caduca_en" TIMESTAMPTZ(3) NOT NULL,
    "intentos" SMALLINT NOT NULL DEFAULT 0,
    "tomada_en" TIMESTAMPTZ(3),
    "wa_id" VARCHAR(160),
    "error" VARCHAR(300),
    "enviada_en" TIMESTAMPTZ(3),
    "creada_en" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "salidas_whatsapp_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "salidas_whatsapp_notificacion_id_key" ON "salidas_whatsapp"("notificacion_id");
CREATE INDEX "salidas_whatsapp_estado_programada_para_idx" ON "salidas_whatsapp"("estado", "programada_para");
CREATE INDEX "salidas_whatsapp_enviada_en_idx" ON "salidas_whatsapp"("enviada_en");
CREATE INDEX "salidas_whatsapp_suscripcion_id_idx" ON "salidas_whatsapp"("suscripcion_id");
CREATE INDEX "salidas_whatsapp_cliente_id_idx" ON "salidas_whatsapp"("cliente_id");
ALTER TABLE "salidas_whatsapp" ADD CONSTRAINT "salidas_whatsapp_notificacion_id_fkey" FOREIGN KEY ("notificacion_id") REFERENCES "notificaciones"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "salidas_whatsapp" ADD CONSTRAINT "salidas_whatsapp_cliente_id_fkey" FOREIGN KEY ("cliente_id") REFERENCES "clientes"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "salidas_whatsapp" ADD CONSTRAINT "salidas_whatsapp_suscripcion_id_fkey" FOREIGN KEY ("suscripcion_id") REFERENCES "suscripciones"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- El texto se borra en cuanto el mensaje sale o se descarta: puede llevar una clave.
ALTER TABLE "salidas_whatsapp" ADD CONSTRAINT "salidas_whatsapp_cuerpo" CHECK (("estado" IN ('pendiente', 'enviando')) = ("cuerpo_cifrado" IS NOT NULL));

CREATE TABLE "ajustes_whatsapp" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "activo" BOOLEAN NOT NULL DEFAULT false,
    "desde_minuto" SMALLINT NOT NULL DEFAULT 540,
    "hasta_minuto" SMALLINT NOT NULL DEFAULT 1410,
    "pausa_min_segundos" SMALLINT NOT NULL DEFAULT 20,
    "pausa_max_segundos" SMALLINT NOT NULL DEFAULT 60,
    "max_por_hora" SMALLINT NOT NULL DEFAULT 30,
    "max_por_dia" SMALLINT NOT NULL DEFAULT 150,
    "actualizado_por_id" UUID,
    "actualizado_en" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ajustes_whatsapp_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ajustes_whatsapp_unico" CHECK ("id" = 1),
    CONSTRAINT "ajustes_whatsapp_horario" CHECK ("desde_minuto" >= 0 AND "hasta_minuto" <= 1440 AND "desde_minuto" < "hasta_minuto"),
    CONSTRAINT "ajustes_whatsapp_pausa" CHECK ("pausa_min_segundos" >= 5 AND "pausa_max_segundos" >= "pausa_min_segundos"),
    CONSTRAINT "ajustes_whatsapp_topes" CHECK ("max_por_hora" > 0 AND "max_por_dia" >= "max_por_hora")
);
ALTER TABLE "ajustes_whatsapp" ADD CONSTRAINT "ajustes_whatsapp_actualizado_por_id_fkey" FOREIGN KEY ("actualizado_por_id") REFERENCES "usuarios"("id") ON DELETE SET NULL ON UPDATE CASCADE;
