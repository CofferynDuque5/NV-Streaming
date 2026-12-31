-- Telegram como canal de los avisos. Va sola: PostgreSQL no deja usar un valor nuevo
-- de un enum en la misma transacción que lo añade.
ALTER TYPE "CanalAviso" ADD VALUE 'telegram';
