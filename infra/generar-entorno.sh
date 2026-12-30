#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# Genera .env.produccion con claves aleatorias fuertes (openssl). Lo usa instalar.sh;
# también sirve sin preguntas (CI o pruebas) con variables NV_*:
#
#   NV_DOMINIO=tienda.com NV_CORREO_ADMIN=yo@correo.com infra/generar-entorno.sh [archivo]
#
# Opcionales: NV_WEB_ORIGEN (por defecto https://NV_DOMINIO), NV_CADDY_TLS (acme),
#   NV_SMTP_HOST, NV_SMTP_PUERTO (587), NV_SMTP_SEGURO (false), NV_SMTP_USUARIO,
#   NV_SMTP_CONTRASENA, NV_CORREO_REMITENTE, NV_RESPALDO_DIR (/var/backups/nv-streaming).
# Base externa (p. ej. Neon) en vez del contenedor «postgres»: NV_BASE_HOST (el host de la
#   conexión DIRECTA, sin «-pooler»), NV_BASE_CLAVE, NV_BASE_USUARIO (nv), NV_BASE_NOMBRE (nv).
#   Activa además BASE_AHORRO para que la base pueda apagarse cuando nadie la usa.
# NUNCA sobrescribe un archivo existente: las claves de la base de datos y de cifrado
# no se pueden cambiar a mano sin perder datos (la de cifrado se cambia con rotar-clave.sh).
# ─────────────────────────────────────────────────────────────────────────────
set -euo pipefail
# shellcheck source=infra/comun.sh
source "$(dirname "${BASH_SOURCE[0]}")/comun.sh"

destino="${1:-$ENTORNO}"
[[ -e "$destino" ]] && fallo "$destino ya existe; no se sobrescribe (guarda sus claves)."
command -v openssl >/dev/null || fallo "Falta openssl."

dominio="${NV_DOMINIO:?Falta NV_DOMINIO}"
correo_admin="${NV_CORREO_ADMIN:?Falta NV_CORREO_ADMIN}"
[[ "$dominio" =~ ^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$ ]] || fallo "Dominio no válido: $dominio"
[[ "$correo_admin" =~ ^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$ ]] || fallo "Correo no válido: $correo_admin"
web_origen="${NV_WEB_ORIGEN:-https://$dominio}"
smtp_host="${NV_SMTP_HOST:-}"
remitente="${NV_CORREO_REMITENTE:-NV Streaming <no-responder@$dominio>}"

# Valores escritos por la persona: entre comillas simples (Docker los toma literales).
literal() {
  [[ "$1" != *"'"* ]] || fallo "Los valores no pueden contener comillas simples (')."
  printf "'%s'" "$1"
}

base_host="${NV_BASE_HOST:-}"
if [[ -n "$base_host" ]]; then
  [[ "$base_host" =~ ^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$ ]] || fallo "Host de la base no válido: $base_host"
  [[ "$base_host" != *-pooler.* ]] || fallo "Usa el host de la conexión directa (sin «-pooler»): las migraciones y las copias lo necesitan."
  pg_usuario="${NV_BASE_USUARIO:-nv}"
  pg_base="${NV_BASE_NOMBRE:-nv}"
  pg_clave="${NV_BASE_CLAVE:?Falta NV_BASE_CLAVE (la contraseña de la base externa)}"
  # Van dentro de una URL: solo caracteres que no necesitan codificarse.
  for v in "$pg_usuario" "$pg_base" "$pg_clave"; do
    [[ "$v" =~ ^[A-Za-z0-9._~-]+$ ]] || fallo "El usuario, la base y la contraseña solo pueden tener letras, números y . _ ~ -"
  done
  url_base="postgresql://$pg_usuario:$pg_clave@$base_host/$pg_base?sslmode=require"
  perfiles=""
  base_ahorro=true
  base_ssl=require
else
  pg_usuario=nv
  pg_base=nv
  pg_clave="$(openssl rand -hex 24)"
  url_base="postgresql://nv:$pg_clave@postgres:5432/nv"
  perfiles="base-local"
  base_ahorro=false
  base_ssl=prefer
fi
umask 077
cat >"$destino" <<EOF
# ─────────────────────────────────────────────────────────────────────────────
# NV Streaming — configuración de PRODUCCIÓN. Generado el $(date '+%F %T').
# ¡SECRETO! No lo subas a git ni lo compartas. Guarda una copia en tu gestor de
# contraseñas: CLAVE_CIFRADO y RESPALDO_CLAVE son imprescindibles para recuperar datos.
# Tras cambiar algo: infra/actualizar.sh (o «docker compose ... up -d»).
# Referencia de todas las variables: .env.example
# ─────────────────────────────────────────────────────────────────────────────

# ── Dominio y certificado ───────────────────────────────────────────────────
DOMINIO=$dominio
# Correo para Let's Encrypt (avisos de certificados).
CORREO_ADMIN=$correo_admin
# acme (Let's Encrypt, recomendado) | origen (certificado de origen de Cloudflare) | interno (pruebas)
CADDY_TLS=${NV_CADDY_TLS:-acme}
WEB_ORIGEN=$web_origen
# Vacía = WEB_ORIGEN (Caddy envía /api a la API). URL de los webhooks de las pasarelas.
API_URL_PUBLICA=

# ── Base de datos ───────────────────────────────────────────────────────────
# BASE_HOST vacío = PostgreSQL en el contenedor «postgres» (perfil base-local, no expuesto).
# Con un host externo (p. ej. Neon) quita «base-local» de COMPOSE_PROFILES.
BASE_HOST=$base_host
BASE_SSL=$base_ssl
POSTGRES_USER=$pg_usuario
POSTGRES_DB=$pg_base
POSTGRES_PASSWORD=$pg_clave
DATABASE_URL=$url_base
# true con una base que se apaga sola sin uso (Neon gratis): el trabajador duerme entre
# vueltas y los avisos programados pueden llegar hasta TRABAJADOR_PAUSA_MINUTOS tarde.
BASE_AHORRO=$base_ahorro
TRABAJADOR_PAUSA_MINUTOS=15

# ── Seguridad ───────────────────────────────────────────────────────────────
# Clave AES-256 de los datos cifrados (2FA, cuentas, datos de clientes…). NO la cambies a
# mano: usa «bash infra/rotar-clave.sh» (docs/OPERACION.md, «Cambiar la clave de cifrado»).
CLAVE_CIFRADO=$(openssl rand -base64 32)
CLAVE_CIFRADO_ID=k1
CLAVES_CIFRADO_ANTERIORES=
# Saltos de proxy delante de la API: solo Caddy, que envía /api directo a la API y fija
# X-Forwarded-For con la IP real del visitante (de Cloudflare solo si viene de sus IP).
PROXIES_DE_CONFIANZA=1
# Documentación de la API en /api/docs (desactivada en producción).
DOCS_API_HABILITADA=false
# La sesión se cierra tras 7 días sin usarla o a los 30 días de entrar (el máximo).
SESION_DURACION_HORAS=720
SESION_INACTIVIDAD_MINUTOS=10080
COMPROBANTE_MAX_MB=5
# Comprobantes e imágenes: «local» (este servidor) o «s3» (bucket privado de Cloudflare R2,
# Supabase Storage…). Ver docs/INSTALACION.md.
ALMACEN_PROVEEDOR=local
ALMACEN_S3_ENDPOINT=
ALMACEN_S3_REGION=auto
ALMACEN_S3_BUCKET=
ALMACEN_S3_CLAVE_ID=
ALMACEN_S3_CLAVE_SECRETA=
# Conexiones de la API a la base (el trabajador usa TRABAJADOR_CONEXIONES_MAX, 3).
DB_CONEXIONES_MAX=10

# ── Correo (obligatorio en producción para verificar cuentas y enviar avisos) ─
CORREO_PROVEEDOR=smtp
CORREO_REMITENTE=$(literal "$remitente")
SMTP_HOST=$(literal "$smtp_host")
SMTP_PUERTO=${NV_SMTP_PUERTO:-587}
SMTP_SEGURO=${NV_SMTP_SEGURO:-false}
SMTP_USUARIO=$(literal "${NV_SMTP_USUARIO:-}")
SMTP_CONTRASENA=$(literal "${NV_SMTP_CONTRASENA:-}")

# ── Automatizaciones ────────────────────────────────────────────────────────
VENCIMIENTOS_CADA_MINUTOS=10
VENCIMIENTOS_EN_API=false

# ── WhatsApp (opcional; ver README, «Automatizaciones y trabajador») ────────
WHATSAPP_PROVEEDOR=desactivado
# WhatsApp vinculado por QR: la conexión vive en la API. false solo si hay otra API encendida
# con esta misma base (dos conexiones a la vez cierran la sesión).
WHATSAPP_QR_EN_ESTE_PROCESO=true
WHATSAPP_TOKEN=
WHATSAPP_TELEFONO_ID=
WHATSAPP_IDIOMA=es
# Bandeja de Soporte: la palabra se copia en Meta al registrar el webhook
# (https://TU-DOMINIO/api/v1/whatsapp/webhook); el secreto es la «Clave secreta» de la app.
WHATSAPP_VERIFICAR_TOKEN=$(openssl rand -hex 16)
WHATSAPP_SECRETO_APP=

# ── Pagos en línea (opcional; ver README, «Pagos en línea») ─────────────────
PASARELA_SANDBOX_HABILITADA=false
PAYPAL_CLIENTE_ID=
PAYPAL_SECRETO=
PAYPAL_WEBHOOK_ID=
PAYPAL_MODO=produccion
MERCADOPAGO_TOKEN_ACCESO=
MERCADOPAGO_SECRETO_WEBHOOK=
MERCADOPAGO_MODO=produccion
MERCADOPAGO_MONEDA=

# ── Asistente de IA (opcional; ver docs/INSTALACION.md) ─────────────────────
ASISTENTE_SANDBOX_HABILITADO=false
# Motor local: añade «ia» a COMPOSE_PROFILES (separado por comas) y pon
# OLLAMA_URL=http://ollama:11434. «base-local» es el PostgreSQL del servidor.
COMPOSE_PROFILES=$perfiles
OLLAMA_URL=
OLLAMA_MODELO=qwen2.5:7b-instruct
# Cloudflare corta las respuestas a los 100 s: no subas de 90.
OLLAMA_TIEMPO_LIMITE_S=90
# Gratis en la nube: claves de aistudio.google.com/apikey y console.groq.com/keys.
GEMINI_API_KEY=
GEMINI_MODELO=gemini-3.5-flash
GROQ_API_KEY=
GROQ_MODELO=openai/gpt-oss-120b
ANTHROPIC_API_KEY=
ANTHROPIC_MODELO=
ANTHROPIC_PRECIO_ENTRADA_MTOK=
ANTHROPIC_PRECIO_SALIDA_MTOK=

# ── Reporte de errores (opcional) ───────────────────────────────────────────
# DSN de Sentry (plan gratuito) o GlitchTip. Vacía = apagado.
SENTRY_DSN=

# ── Copias de seguridad (servicio «respaldos») ──────────────────────────────
# Clave con la que se cifran las copias. Sin ella NO se pueden restaurar: guárdala fuera.
RESPALDO_CLAVE=$(openssl rand -hex 32)
# Horas de Venezuela (HH:MM, separadas por espacios).
RESPALDO_HORAS=03:30
# Día de la prueba de restauración automática (1 = lunes … 7 = domingo; «no» la desactiva).
RESPALDO_PRUEBA_DIA=7
RESPALDO_COPIAS_LOCALES=7
RESPALDO_DIR_SERVIDOR=${NV_RESPALDO_DIR:-/var/backups/nv-streaming}
# Usuario del servidor con el que corre el servicio de copias (dueño de este archivo).
NV_UID=${NV_UID:-$(id -u)}
NV_GID=${NV_GID:-$(id -g)}
# Copia fuera del servidor con rclone (vacío = solo local). Ver docs/INSTALACION.md.
RESPALDO_REMOTO=
RESPALDO_DIAS_REMOTO=30
# Clave PÚBLICA de age («age1…», opcional): lo que sale del servidor se cifra con ella y solo se
# abre con la clave privada, que NO va aquí. Ver docs/INSTALACION.md.
RESPALDO_AGE_DESTINATARIO=
# URL «push» de Uptime Kuma para avisarte si una noche no hubo copia.
RESPALDO_URL_AVISO=
# Oracle Object Storage (API compatible con S3). Rellena y pon RESPALDO_REMOTO=oci:nv-respaldos
RCLONE_CONFIG_OCI_TYPE=s3
RCLONE_CONFIG_OCI_PROVIDER=Other
RCLONE_CONFIG_OCI_ENDPOINT=
RCLONE_CONFIG_OCI_REGION=
RCLONE_CONFIG_OCI_ACCESS_KEY_ID=
RCLONE_CONFIG_OCI_SECRET_ACCESS_KEY=
RCLONE_CONFIG_OCI_FORCE_PATH_STYLE=true
RCLONE_CONFIG_OCI_NO_CHECK_BUCKET=true
# Backblaze B2 (10 GB gratis). Rellena y pon RESPALDO_REMOTO=b2:<tu-bucket>
RCLONE_CONFIG_B2_TYPE=b2
RCLONE_CONFIG_B2_ACCOUNT=
RCLONE_CONFIG_B2_KEY=
RCLONE_CONFIG_B2_HARD_DELETE=true
EOF
ok "Creado $destino con claves nuevas."
