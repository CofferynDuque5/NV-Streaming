-- Proxy del robot de Spotify guardado desde el panel. Solo agrega una tabla.
CREATE TABLE "config_spotify" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "proxy_cifrado" VARCHAR(2000) NOT NULL,
    "pista" VARCHAR(160) NOT NULL,
    "pais" VARCHAR(2),
    "actualizado_por_id" UUID,
    "creado_en" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actualizado_en" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "config_spotify_pkey" PRIMARY KEY ("id")
);
