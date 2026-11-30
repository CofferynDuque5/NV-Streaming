-- Lo que el robot de Disney+/Prime aprendió de una persona (solo se agrega una tabla).
CREATE TABLE "aprendizajes_robot" (
    "id" UUID NOT NULL,
    "plataforma" VARCHAR(20) NOT NULL,
    "paso" VARCHAR(80) NOT NULL,
    "texto" VARCHAR(80) NOT NULL,
    "veces" INTEGER NOT NULL DEFAULT 1,
    "creado_por_id" UUID,
    "creado_en" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actualizado_en" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "aprendizajes_robot_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "aprendizajes_robot_plataforma_paso_texto_key" ON "aprendizajes_robot"("plataforma", "paso", "texto");
