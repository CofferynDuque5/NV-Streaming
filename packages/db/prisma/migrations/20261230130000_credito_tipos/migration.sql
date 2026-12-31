-- Los valores nuevos de un enum no se pueden usar en la misma transacción que los crea:
-- van en su propia migración, antes de las restricciones que los nombran.
ALTER TYPE "TipoMovimientoSaldo" ADD VALUE 'credito';
ALTER TYPE "TipoMovimientoSaldo" ADD VALUE 'pago_credito';
