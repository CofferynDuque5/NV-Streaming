-- Telegram: el bot de la empresa, a quién pertenece cada chat y los enlaces para vincularlo.
-- Nace sin bot y con los avisos apagados: nada cambia hasta conectarlo en el panel.
CREATE TYPE "CanalChat" AS ENUM ('whatsapp', 'telegram');

ALTER TABLE "conversaciones_whatsapp" ADD COLUMN     "canal" "CanalChat" NOT NULL DEFAULT 'whatsapp';

CREATE TABLE "ajustes_telegram" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "token_cifrado" TEXT NOT NULL,
    "bot_usuario" VARCHAR(64) NOT NULL,
    "bot_nombre" VARCHAR(120) NOT NULL,
    "activo" BOOLEAN NOT NULL DEFAULT false,
    "conectado_en" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actualizado_por_id" UUID,
    "actualizado_en" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ajustes_telegram_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "vinculos_telegram" (
    "chat_id" BIGINT NOT NULL,
    "usuario" VARCHAR(64),
    "nombre" VARCHAR(120),
    "cliente_id" UUID,
    "revendedor_id" UUID,
    "vinculado_en" TIMESTAMPTZ(3),
    "bloqueado_en" TIMESTAMPTZ(3),
    "creado_en" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "vinculos_telegram_pkey" PRIMARY KEY ("chat_id")
);

CREATE TABLE "enlaces_telegram" (
    "huella" VARCHAR(64) NOT NULL,
    "cliente_id" UUID,
    "revendedor_id" UUID,
    "caduca_en" TIMESTAMPTZ(3) NOT NULL,
    "usado_en" TIMESTAMPTZ(3),
    "creado_en" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "enlaces_telegram_pkey" PRIMARY KEY ("huella")
);

CREATE UNIQUE INDEX "vinculos_telegram_cliente_id_key" ON "vinculos_telegram"("cliente_id");

CREATE UNIQUE INDEX "vinculos_telegram_revendedor_id_key" ON "vinculos_telegram"("revendedor_id");

CREATE INDEX "vinculos_telegram_usuario_idx" ON "vinculos_telegram"("usuario");

CREATE INDEX "enlaces_telegram_caduca_en_idx" ON "enlaces_telegram"("caduca_en");

CREATE INDEX "enlaces_telegram_cliente_id_idx" ON "enlaces_telegram"("cliente_id");

CREATE INDEX "enlaces_telegram_revendedor_id_idx" ON "enlaces_telegram"("revendedor_id");

ALTER TABLE "ajustes_telegram" ADD CONSTRAINT "ajustes_telegram_actualizado_por_id_fkey" FOREIGN KEY ("actualizado_por_id") REFERENCES "usuarios"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "vinculos_telegram" ADD CONSTRAINT "vinculos_telegram_cliente_id_fkey" FOREIGN KEY ("cliente_id") REFERENCES "clientes"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "vinculos_telegram" ADD CONSTRAINT "vinculos_telegram_revendedor_id_fkey" FOREIGN KEY ("revendedor_id") REFERENCES "revendedores"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "enlaces_telegram" ADD CONSTRAINT "enlaces_telegram_cliente_id_fkey" FOREIGN KEY ("cliente_id") REFERENCES "clientes"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "enlaces_telegram" ADD CONSTRAINT "enlaces_telegram_revendedor_id_fkey" FOREIGN KEY ("revendedor_id") REFERENCES "revendedores"("id") ON DELETE CASCADE ON UPDATE CASCADE;


ALTER TABLE "ajustes_telegram" ADD CONSTRAINT "ajustes_telegram_unico" CHECK ("id" = 1);
-- Un enlace vincula a un cliente o a un revendedor, no a los dos.
ALTER TABLE "enlaces_telegram" ADD CONSTRAINT "enlaces_telegram_de_uno" CHECK (("cliente_id" IS NULL) <> ("revendedor_id" IS NULL));
