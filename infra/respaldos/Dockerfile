# Imagen del servicio de copias de seguridad: cliente de PostgreSQL 16 por defecto (el
# mismo que el servidor; con Supabase, 17 vía RESPALDO_PG_VERSION en docker-compose.prod.yml), gpg para cifrar (ya viene en la imagen Debian de PostgreSQL) y rclone para
# subir las copias a almacenamiento compatible con S3 (p. ej. Oracle Object Storage,
# Always Free). age (opcional, RESPALDO_AGE_DESTINATARIO) cifra lo que sale del servidor con una
# clave pública: se baja de su publicación oficial con la suma fijada. Funciona en amd64 y arm64.
ARG POSTGRES_IMAGEN=postgres:16-bookworm
ARG RCLONE_IMAGEN=rclone/rclone:1

FROM ${RCLONE_IMAGEN} AS rclone

# Para actualizar age: cambia la versión y las dos sumas (sha256sum de cada archivo).
FROM scratch AS age-amd64
ADD --checksum=sha256:63d2f666efd5456eff86c956449ecb322f2b6eb6c5a5af4714ebb318650867cd \
    https://github.com/FiloSottile/age/releases/download/v1.4.0/age-v1.4.0-linux-amd64.tar.gz /age.tar.gz

FROM scratch AS age-arm64
ADD --checksum=sha256:2d6f8a8c3eb30f365103993601a71fce71e57eeccf6a4c43c42192f899eab436 \
    https://github.com/FiloSottile/age/releases/download/v1.4.0/age-v1.4.0-linux-arm64.tar.gz /age.tar.gz

# BuildKit solo descarga la de esta arquitectura.
FROM age-${TARGETARCH} AS age

FROM ${POSTGRES_IMAGEN}
COPY --from=rclone /usr/local/bin/rclone /usr/local/bin/rclone
# La imagen de PostgreSQL no trae certificados raíz: sin ellos rclone no puede abrir
# HTTPS («x509: certificate signed by unknown authority» al subir a Backblaze B2 o S3).
COPY --from=rclone /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
COPY --from=age /age.tar.gz /tmp/age.tar.gz
RUN tar -xzf /tmp/age.tar.gz -C /usr/local/bin --strip-components=1 --no-same-owner age/age age/age-keygen \
    && rm /tmp/age.tar.gz
COPY infra/respaldos/respaldar.sh /usr/local/bin/respaldar
COPY infra/respaldos/restaurar.sh /usr/local/bin/restaurar
COPY infra/respaldos/programador.sh /usr/local/bin/programador
# rclone se configura solo con variables RCLONE_CONFIG_* (.env.produccion): archivo vacío.
RUN chmod 755 /usr/local/bin/respaldar /usr/local/bin/restaurar /usr/local/bin/programador \
    && touch /etc/rclone.conf && chmod 644 /etc/rclone.conf \
    && rclone version >/dev/null && gpg --version >/dev/null && age --version >/dev/null
ENV TZ=America/Caracas \
    GNUPGHOME=/tmp/gnupg \
    RCLONE_CONFIG=/etc/rclone.conf \
    SSL_CERT_FILE=/etc/ssl/certs/ca-certificates.crt
# Sin privilegios. En docker-compose.prod.yml corre con el uid del dueño del servidor
# (NV_UID); la restauración real se lanza como root solo para devolver los comprobantes
# a su carpeta (infra/restaurar.sh).
USER postgres
ENTRYPOINT []
CMD ["programador"]
