#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# Prepara el servidor para que el robot de Gestión automática pueda salir a internet
# por la conexión de tu PC («Mi internet» en el panel). Se corre UNA vez:
#
#   bash infra/activar-internet-casa.sh
#   bash infra/actualizar.sh
#
# Cómo funciona: en tu PC dejas abierta una ventana con «ssh -N -R …» (el comando lo
# muestra este script y el panel). Esa ventana publica un proxy SOCKS que solo se ve
# dentro del servidor (en la red de Docker, no hacia internet), y el robot sale por él.
#
# Qué cambia:
#   1. SSH: GatewayPorts clientspecified (permite ese túnel en la red de Docker).
#   2. ufw (si está activo): deja a los contenedores de NV usar el puerto del túnel.
#   3. .env.produccion: ROBOT_TUNEL_CASA y ROBOT_TUNEL_COMANDO.
# No borra nada. Se puede correr otra vez sin problema.
# ─────────────────────────────────────────────────────────────────────────────
set -Eeuo pipefail
# shellcheck source=infra/comun.sh
source "$(dirname "${BASH_SOURCE[0]}")/comun.sh"
requiere_entorno

PUERTO="${NV_TUNEL_PUERTO:-1080}"

paso "Dirección del servidor dentro de Docker"
PUENTE="$(ip -4 -o addr show docker0 2>/dev/null | awk '{print $4}' | cut -d/ -f1 | head -n 1)"
[[ -n "$PUENTE" ]] || fallo "No encontré la red docker0. ¿Está Docker instalado y corriendo?"
ok "docker0 = $PUENTE"

paso "SSH: permitir el túnel en la red de Docker"
CONF=/etc/ssh/sshd_config.d/90-nv-tunel.conf
if ! grep -qsE '^\s*Include\s+/etc/ssh/sshd_config\.d/' /etc/ssh/sshd_config; then
  CONF=/etc/ssh/sshd_config
  grep -qsE '^\s*GatewayPorts\s+clientspecified' "$CONF" \
    || printf '\n# NV Streaming: túnel «Mi internet» del robot\nGatewayPorts clientspecified\n' \
      | "${SUDO[@]}" tee -a "$CONF" >/dev/null
else
  printf '# NV Streaming: túnel «Mi internet» del robot\nGatewayPorts clientspecified\n' \
    | "${SUDO[@]}" tee "$CONF" >/dev/null
fi
"${SUDO[@]}" sshd -t || fallo "La configuración de SSH quedó mal; revisa $CONF."
"${SUDO[@]}" systemctl reload ssh 2>/dev/null || "${SUDO[@]}" systemctl reload sshd
ok "SSH recargado (las sesiones abiertas siguen igual)"

paso "Firewall"
if command -v ufw >/dev/null && "${SUDO[@]}" ufw status 2>/dev/null | grep -q '^Status: active'; then
  RED="$(docker_cmd network inspect nv_default -f '{{(index .IPAM.Config 0).Subnet}}' 2>/dev/null || true)"
  [[ -n "$RED" ]] || RED=172.16.0.0/12
  "${SUDO[@]}" ufw allow from "$RED" to "$PUENTE" port "$PUERTO" proto tcp >/dev/null
  ok "ufw: $RED → $PUENTE:$PUERTO permitido (no se abre hacia internet)"
else
  ok "ufw no está activo: nada que cambiar"
fi

paso "Configuración del robot"
IP_PUBLICA="${1:-$(curl -fsS --max-time 10 https://ipinfo.io/ip 2>/dev/null || hostname -I | awk '{print $1}')}"
COMANDO="ssh -N -o ServerAliveInterval=30 -o ExitOnForwardFailure=yes -R $PUENTE:$PUERTO root@$IP_PUBLICA"

poner() {
  local nombre="$1" contenido="$2" tmp
  tmp="$(mktemp "$RAIZ/.env.tmp.XXXXXX")"
  chmod 600 "$tmp"
  awk -v n="$nombre" -v v="$contenido" '
    BEGIN { hecho = 0 }
    index($0, n "=") == 1 { print n "=" v; hecho = 1; next }
    { print }
    END { if (!hecho) print n "=" v }
  ' "$ENTORNO" >"$tmp"
  cat "$tmp" >"$ENTORNO"
  rm -f "$tmp"
}
poner ROBOT_TUNEL_CASA "socks5://$PUENTE:$PUERTO"
poner ROBOT_TUNEL_COMANDO "$COMANDO"
ok "Guardado en .env.produccion"

echo
echo "Listo. Ahora corre: bash infra/actualizar.sh"
echo "Luego, en tu PC (CMD), cuando quieras que el robot use tu internet, deja abierto:"
echo "    $COMANDO"
