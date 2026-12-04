-- Robot en tu PC: PCs vinculadas y qué PC tomó cada tarea (solo agrega).
CREATE TABLE "robot_pcs" (
    "id" UUID NOT NULL,
    "nombre" VARCHAR(60) NOT NULL,
    "llave_hash" CHAR(64) NOT NULL,
    "creado_por_id" UUID,
    "creado_en" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ultima_vez_en" TIMESTAMPTZ(3),
    "revocada_en" TIMESTAMPTZ(3),

    CONSTRAINT "robot_pcs_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "robot_pcs_llave_hash_key" ON "robot_pcs"("llave_hash");

ALTER TABLE "tareas_robot" ADD COLUMN "robot_pc_id" UUID;

ALTER TABLE "tareas_robot" ADD CONSTRAINT "tareas_robot_robot_pc_id_fkey" FOREIGN KEY ("robot_pc_id") REFERENCES "robot_pcs"("id") ON DELETE SET NULL ON UPDATE CASCADE;
