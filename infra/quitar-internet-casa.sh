#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# Deja el servidor como estaba antes del túnel «Mi internet» del robot (lo que hizo
# infra/activar-internet-casa.sh). Ya no hace falta: el robot trabaja en tu PC
# (NV ACCESS o NV Robot) y el servidor no entra a las plataformas.
#
#   bash infra/quitar-internet-casa.sh
#   bash infra/actualizar.sh
#
# Qué deshace:
#   1. SSH: quita «GatewayPorts clientspecified» (vuelve a lo normal).
#   2. ufw: quita el permiso de los contenedores al puerto del túnel (si lo había).
#   3. .env.produccion: quita ROBOT_TUNEL_CASA y ROBOT_TUNEL_COMANDO.
# No borra nada más. Si no se había activado, no cambia nada. Se puede correr otra vez.
# ─────────────────────────────────────────────────────────────────────────────
set -Eeuo pipefail
# shellcheck source=infra/comun.sh
source "$(dirname "${BASH_SOURCE[0]}")/comun.sh"
requiere_entorno

PUERTO="${NV_TUNEL_PUERTO:-1080}"

paso "SSH: quitar el permiso del túnel"
CAMBIO_SSH=0
CONF=/etc/ssh/sshd_config.d/90-nv-tunel.conf
if [[ -f "$CONF" ]]; then
  "${SUDO[@]}" cp -p "$CONF" "/root/90-nv-tunel.conf.respaldo" 2>/dev/null || true
  "${SUDO[@]}" rm -f "$CONF"
  CAMBIO_SSH=1
fi
if grep -qsE '^\s*GatewayPorts\s+clientspecified' /etc/ssh/sshd_config; then
  "${SUDO[@]}" cp -p /etc/ssh/sshd_config /etc/ssh/sshd_config.antes-de-quitar-tunel
  # Solo las dos líneas que agregó el script (el comentario y GatewayPorts).
  "${SUDO[@]}" sed -i \
    -e '/^# NV Streaming: túnel «Mi internet» del robot$/d' \
    -e '/^\s*GatewayPorts\s\+clientspecified\s*$/d' /etc/ssh/sshd_config
  CAMBIO_SSH=1
fi
if [[ "$CAMBIO_SSH" == 1 ]]; then
  "${SUDO[@]}" sshd -t || fallo "La configuración de SSH quedó mal. Copia de antes: /etc/ssh/sshd_config.antes-de-quitar-tunel"
  "${SUDO[@]}" systemctl reload ssh 2>/dev/null || "${SUDO[@]}" systemctl reload sshd
  ok "SSH como antes (las sesiones abiertas siguen igual)"
else
  ok "SSH no tenía el túnel: nada que cambiar"
fi

paso "Firewall"
if command -v ufw >/dev/null && "${SUDO[@]}" ufw status 2>/dev/null | grep -q '^Status: active'; then
  QUITADAS=0
  # Las reglas que agregó el script: hacia el puerto del túnel por TCP.
  while read -r num; do
    [[ -n "$num" ]] || continue
    yes | "${SUDO[@]}" ufw delete "$num" >/dev/null
    QUITADAS=$((QUITADAS + 1))
  done < <("${SUDO[@]}" ufw status numbered | grep -E " ${PUERTO}/tcp " | sed -E 's/^\[ *([0-9]+)\].*/\1/' | sort -rn)
  ok "ufw: $QUITADAS regla(s) del túnel quitada(s)"
else
  ok "ufw no está activo: nada que cambiar"
fi

paso "Configuración del robot"
if grep -qE '^ROBOT_TUNEL_(CASA|COMANDO)=' "$ENTORNO"; then
  tmp="$(mktemp "$RAIZ/.env.tmp.XXXXXX")"
  chmod 600 "$tmp"
  grep -vE '^ROBOT_TUNEL_(CASA|COMANDO)=' "$ENTORNO" >"$tmp" || true
  cat "$tmp" >"$ENTORNO"
  rm -f "$tmp"
  ok "Quitado de .env.produccion"
else
  ok ".env.produccion no lo tenía: nada que cambiar"
fi

echo
echo "Listo. Ahora corre: bash infra/actualizar.sh"
echo "Ya no hace falta dejar abierta en tu PC la ventana «ssh -N -R …»: ciérrala."
