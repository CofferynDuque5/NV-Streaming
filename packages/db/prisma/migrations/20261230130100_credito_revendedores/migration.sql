-- Línea de crédito de los revendedores: monto por nivel, plazo de hasta 30 días y corte
-- por falta de pago. Con credito_usd = 0 (valor inicial) nadie tiene crédito.
CREATE TYPE "EstadoCredito" AS ENUM ('abierto', 'cortado', 'pagado');
CREATE TYPE "AlcanceCorteCredito" AS ENUM ('credito', 'todas');

ALTER TABLE "niveles_revendedor"
  ADD COLUMN "credito_usd" DECIMAL(14,2) NOT NULL DEFAULT 0,
  ADD COLUMN "credito_dias" INTEGER NOT NULL DEFAULT 30;
ALTER TABLE "niveles_revendedor"
  ADD CONSTRAINT "niveles_credito_no_negativo" CHECK ("credito_usd" >= 0),
  ADD CONSTRAINT "niveles_credito_plazo" CHECK ("credito_dias" BETWEEN 1 AND 30);

ALTER TABLE "revendedores"
  ADD COLUMN "credito_bloqueado" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "credito_motivo_bloqueo" VARCHAR(300);

CREATE TABLE "creditos_revendedor" (
  "id" UUID NOT NULL,
  "revendedor_id" UUID NOT NULL,
  "estado" "EstadoCredito" NOT NULL DEFAULT 'abierto',
  "limite_usd" DECIMAL(14,2) NOT NULL,
  "dias" INTEGER NOT NULL,
  "hora_corte" SMALLINT NOT NULL,
  "alcance" "AlcanceCorteCredito" NOT NULL,
  "usado_usd" DECIMAL(14,2) NOT NULL DEFAULT 0,
  "pagado_usd" DECIMAL(14,2) NOT NULL DEFAULT 0,
  "terminos_version" VARCHAR(20) NOT NULL,
  "aceptado_en" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "aceptado_por_id" UUID NOT NULL,
  "vence_en" TIMESTAMPTZ(3),
  "cortado_en" TIMESTAMPTZ(3),
  "pagado_en" TIMESTAMPTZ(3),
  "suscripciones_cortadas" UUID[] NOT NULL DEFAULT ARRAY[]::UUID[],
  "creado_en" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "actualizado_en" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "creditos_revendedor_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "creditos_montos" CHECK (
    "limite_usd" > 0 AND "usado_usd" >= 0 AND "pagado_usd" >= 0
    AND "pagado_usd" <= "usado_usd" AND "usado_usd" - "pagado_usd" <= "limite_usd"
  ),
  CONSTRAINT "creditos_plazo" CHECK ("dias" BETWEEN 1 AND 30 AND "hora_corte" BETWEEN 0 AND 23),
  -- El plazo empieza a contar con la primera compra a crédito.
  CONSTRAINT "creditos_con_fecha" CHECK ("usado_usd" = 0 OR "vence_en" IS NOT NULL)
);
CREATE INDEX "creditos_revendedor_revendedor_id_creado_en_idx" ON "creditos_revendedor"("revendedor_id", "creado_en" DESC);
CREATE INDEX "creditos_revendedor_estado_vence_en_idx" ON "creditos_revendedor"("estado", "vence_en");
-- Un revendedor tiene como mucho un crédito sin saldar.
CREATE UNIQUE INDEX "creditos_uno_sin_saldar" ON "creditos_revendedor"("revendedor_id") WHERE "estado" <> 'pagado';
ALTER TABLE "creditos_revendedor"
  ADD CONSTRAINT "creditos_revendedor_revendedor_id_fkey" FOREIGN KEY ("revendedor_id") REFERENCES "revendedores"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "creditos_revendedor_aceptado_por_id_fkey" FOREIGN KEY ("aceptado_por_id") REFERENCES "usuarios"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "compras_revendedor" ADD COLUMN "credito_id" UUID;
CREATE INDEX "compras_revendedor_credito_id_idx" ON "compras_revendedor"("credito_id");
ALTER TABLE "compras_revendedor" ADD CONSTRAINT "compras_revendedor_credito_id_fkey" FOREIGN KEY ("credito_id") REFERENCES "creditos_revendedor"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "movimientos_saldo" ADD COLUMN "credito_id" UUID;
CREATE INDEX "movimientos_saldo_credito_id_idx" ON "movimientos_saldo"("credito_id");
ALTER TABLE "movimientos_saldo" ADD CONSTRAINT "movimientos_saldo_credito_id_fkey" FOREIGN KEY ("credito_id") REFERENCES "creditos_revendedor"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Las mismas reglas de antes, más los dos movimientos del crédito. El saldo sigue sin poder
-- quedar en negativo: lo que se debe vive en creditos_revendedor.
ALTER TABLE "movimientos_saldo" DROP CONSTRAINT "movimientos_signo";
ALTER TABLE "movimientos_saldo" ADD CONSTRAINT "movimientos_signo" CHECK (
  ("tipo" IN ('recarga', 'reembolso', 'credito') AND "monto_usd" > 0)
  OR ("tipo" IN ('compra', 'pago_credito') AND "monto_usd" < 0)
  OR ("tipo" = 'ajuste' AND "monto_usd" <> 0 AND "motivo" IS NOT NULL)
);
ALTER TABLE "movimientos_saldo" DROP CONSTRAINT "movimientos_referencias";
ALTER TABLE "movimientos_saldo" ADD CONSTRAINT "movimientos_referencias" CHECK (
  ("tipo" = 'recarga' AND "recarga_id" IS NOT NULL)
  OR ("tipo" IN ('compra', 'reembolso') AND "compra_id" IS NOT NULL)
  OR ("tipo" IN ('credito', 'pago_credito') AND "credito_id" IS NOT NULL)
  OR "tipo" = 'ajuste'
);
