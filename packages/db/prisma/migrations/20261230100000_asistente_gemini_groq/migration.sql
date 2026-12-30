-- Dos motores más para el asistente: Gemini (Google AI Studio) y Groq, con nivel gratuito.
ALTER TABLE "configuracion_asistente" DROP CONSTRAINT "configuracion_asistente_proveedor";
ALTER TABLE "configuracion_asistente" ADD CONSTRAINT "configuracion_asistente_proveedor" CHECK ("proveedor" IN ('local', 'gemini', 'groq', 'claude', 'sandbox'));
