#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# Cambia CLAVE_CIFRADO por una nueva sin perder datos.
#
#   bash infra/rotar-clave.sh             (genera la clave nueva y vuelve a cifrar todo)
#   bash infra/rotar-clave.sh --retirar   (días después: quita las claves anteriores)
#
# 1. Hace una copia de seguridad y guarda la configuración actual al lado.
# 2. Escribe la clave nueva y pasa la vieja a CLAVES_CIFRADO_ANTERIORES.
# 3. Detiene la API y el trabajador (la tienda no atiende durante ese rato, normalmente
#    menos de un minuto) y vuelve a cifrar la base con la clave nueva.
# 4. Los enciende de nuevo. Si algo falla, los datos se siguen leyendo con las dos claves:
#    corrige el problema y repite con «bash infra/rotar-clave.sh --continuar».
# Las copias de seguridad ANTERIORES al cambio necesitan la clave vieja: guárdala.
# ─────────────────────────────────────────────────────────────────────────────
set -euo pipefail
# shellcheck source=infra/comun.sh
source "$(dirname "${BASH_SOURCE[0]}")/comun.sh"
requiere_entorno
command -v openssl >/dev/null || fallo "Falta openssl."

modo="${1:-rotar}"
case "$modo" in
  rotar | --continuar | --retirar) ;;
  *) fallo "Opción desconocida: $modo (usa --continuar o --retirar)" ;;
esac

# Escribe VARIABLE=valor en el archivo de entorno (la cambia o la añade al final).
poner() {
  local tmp
  tmp="$(mktemp "$ENTORNO.XXXXXX")"
  V="$2" awk -v k="$1" 'index($0, k "=") == 1 { if (!h) print k "=" ENVIRON["V"]; h = 1; next }
    { print } END { if (!h) print k "=" ENVIRON["V"] }' "$ENTORNO" >"$tmp"
  # Se copia el contenido (no se renombra) para conservar dueño y permisos.
  cat "$tmp" >"$ENTORNO"
  rm -f "$tmp"
}

encender() {
  dc up -d api trabajador
  esperar_sano api 300 || fallo "La API no quedó sana. Revisa: bash infra/estado.sh"
}

# Vuelve a cifrar con la API y el trabajador detenidos. Falla si queda algo con otra clave.
recifrar() {
  dc stop trabajador api
  if ! dc run --rm --no-deps -T api node --enable-source-maps dist/rotar-cifrado.js; then
    aviso "No se terminó de volver a cifrar. La tienda se enciende igual con las dos claves."
    encender
    fallo "Mira el mensaje de arriba y repite: bash infra/rotar-clave.sh --continuar"
  fi
}

anteriores="$(valor CLAVES_CIFRADO_ANTERIORES)"

if [[ "$modo" == "--retirar" ]]; then
  [[ -n "$anteriores" ]] || fallo "No hay claves anteriores que retirar."
  aviso "Las copias de seguridad de antes del cambio seguirán necesitando la clave vieja."
  confirmar "¿Ya guardaste la clave vieja en tu gestor de contraseñas?" || fallo "Cancelado."
  paso "Comprobando que nada use las claves anteriores"
  recifrar
  poner CLAVES_CIFRADO_ANTERIORES ""
  encender
  ok "Claves anteriores retiradas de $ENTORNO."
  exit 0
fi

if [[ "$modo" == "rotar" ]]; then
  actual="$(valor CLAVE_CIFRADO)"
  id="$(valor CLAVE_CIFRADO_ID)"
  id="${id:-k1}"
  [[ -n "$actual" ]] || fallo "No hay CLAVE_CIFRADO en $ENTORNO."
  # Siguiente nombre libre: k1 → k2 → k3…
  n=2
  while [[ ",$id:,$anteriores" == *",k$n:"* ]]; do n=$((n + 1)); done

  paso "Se va a cambiar la clave de cifrado ($id → k$n)"
  confirmar "La tienda se detiene unos momentos. ¿Continuar?" || fallo "Cancelado."

  paso "Copia de seguridad"
  dc exec -T respaldos respaldar || fallo "La copia falló; no se cambia nada."
  guardada="$ENTORNO.antes-de-$id-a-k$n"
  (umask 077 && cp "$ENTORNO" "$guardada")
  ok "Configuración anterior guardada en $guardada (contiene la clave vieja)"

  poner CLAVES_CIFRADO_ANTERIORES "$id:$actual${anteriores:+,$anteriores}"
  poner CLAVE_CIFRADO "$(openssl rand -base64 32)"
  poner CLAVE_CIFRADO_ID "k$n"
fi

paso "Volviendo a cifrar la base con la clave nueva"
recifrar
encender
ok "Clave cambiada. Guarda AHORA la CLAVE_CIFRADO nueva en tu gestor de contraseñas."
ok "Dentro de unos días, si todo va bien: bash infra/rotar-clave.sh --retirar"
