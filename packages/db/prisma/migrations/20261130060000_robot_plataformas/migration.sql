-- Robot de Disney+ y Prime Video (Gestión automática). Solo agrega tablas.
CREATE TABLE "tareas_robot" (
    "id" UUID NOT NULL,
    "cuenta_id" UUID NOT NULL,
    "plataforma" VARCHAR(20) NOT NULL,
    "tipo" VARCHAR(30) NOT NULL,
    "datos_cifrados" TEXT,
    "detalle" VARCHAR(160),
    "perfil_id" UUID,
    "estado" VARCHAR(20) NOT NULL DEFAULT 'en_cola',
    "lectura" JSONB,
    "fecha_aplicada" BOOLEAN NOT NULL DEFAULT false,
    "fecha_anterior" DATE,
    "mensaje" VARCHAR(300),
    "diagnostico" JSONB,
    "pedida_por_id" UUID,
    "creado_en" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actualizado_en" TIMESTAMPTZ(3) NOT NULL,
    "terminada_en" TIMESTAMPTZ(3),

    CONSTRAINT "tareas_robot_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "tareas_robot_estado_creado_en_idx" ON "tareas_robot"("estado", "creado_en");
CREATE INDEX "tareas_robot_cuenta_id_creado_en_idx" ON "tareas_robot"("cuenta_id", "creado_en");

ALTER TABLE "tareas_robot" ADD CONSTRAINT "tareas_robot_cuenta_id_fkey" FOREIGN KEY ("cuenta_id") REFERENCES "cuentas_servicio"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "sesiones_robot" (
    "cuenta_id" UUID NOT NULL,
    "plataforma" VARCHAR(20) NOT NULL,
    "sesion_cifrada" TEXT NOT NULL,
    "actualizado_en" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "sesiones_robot_pkey" PRIMARY KEY ("cuenta_id")
);

ALTER TABLE "sesiones_robot" ADD CONSTRAINT "sesiones_robot_cuenta_id_fkey" FOREIGN KEY ("cuenta_id") REFERENCES "cuentas_servicio"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "config_robot" (
    "plataforma" VARCHAR(20) NOT NULL,
    "pais" VARCHAR(2),
    "actualizado_por_id" UUID,
    "actualizado_en" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "config_robot_pkey" PRIMARY KEY ("plataforma")
);
