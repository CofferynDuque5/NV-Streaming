-- Acciones del robot dentro de cuentas Spotify (cerrar sesiones, quitar apps, cambiar clave). Solo agrega una tabla.
CREATE TABLE "acciones_spotify" (
    "id" UUID NOT NULL,
    "cuenta_id" UUID NOT NULL,
    "tipo" VARCHAR(30) NOT NULL,
    "estado" VARCHAR(20) NOT NULL DEFAULT 'en_cola',
    "resultado" VARCHAR(300),
    "clave_nueva_cifrada" TEXT,
    "diagnostico" JSONB,
    "pedida_por_id" UUID,
    "creado_en" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actualizado_en" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "acciones_spotify_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "acciones_spotify_cuenta_id_creado_en_idx" ON "acciones_spotify"("cuenta_id", "creado_en");

CREATE INDEX "acciones_spotify_estado_idx" ON "acciones_spotify"("estado");

ALTER TABLE "acciones_spotify" ADD CONSTRAINT "acciones_spotify_cuenta_id_fkey" FOREIGN KEY ("cuenta_id") REFERENCES "cuentas_servicio"("id") ON DELETE CASCADE ON UPDATE CASCADE;
