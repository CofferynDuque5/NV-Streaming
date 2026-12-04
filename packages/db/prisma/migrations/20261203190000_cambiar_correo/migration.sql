-- Cambio de correo de acceso: el correo nuevo espera confirmación por enlace.
ALTER TYPE "TipoToken" ADD VALUE IF NOT EXISTS 'cambiar_correo';
ALTER TABLE "usuarios" ADD COLUMN "correo_nuevo" VARCHAR(254);
