-- Por dónde sale a internet el robot de Gestión automática (solo agrega una columna).
ALTER TABLE "config_robot" ADD COLUMN "salida" VARCHAR(10) NOT NULL DEFAULT 'proxy';
