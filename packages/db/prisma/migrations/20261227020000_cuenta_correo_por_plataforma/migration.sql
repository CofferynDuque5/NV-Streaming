-- El mismo correo puede guardarse en plataformas distintas (Netflix y YouTube),
-- pero no dos veces en la misma. No borra ni cambia datos: solo cambia el índice.
CREATE UNIQUE INDEX "cuentas_servicio_servicio_id_usuario_huella_key" ON "cuentas_servicio"("servicio_id", "usuario_huella");
CREATE INDEX "cuentas_servicio_usuario_huella_idx" ON "cuentas_servicio"("usuario_huella");
DROP INDEX "cuentas_servicio_usuario_huella_key";
