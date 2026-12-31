# Seguridad

## Avisar de una vulnerabilidad

**No abras una incidencia pública.** Usa **Security → Report a vulnerability** en este repositorio de GitHub (aviso privado). Si la opción no aparece, escribe por el canal de contacto de la tienda pidiendo un medio privado, **sin incluir el detalle**.

Cuenta qué encontraste, cómo se repite y qué permite hacer. No uses datos de clientes reales, no los descargues y no interrumpas el servicio. Intentamos responder en 3 días y arreglar lo grave en 7. No hay recompensas económicas.

Solo recibe arreglos la versión de `main`.

## Qué protege el sistema

- Contraseñas de usuarios con **Argon2id**. Verificación en dos pasos obligatoria para el equipo y revendedores.
- Contraseñas y PIN de cuentas, datos de activación, buzones, sesión de WhatsApp, token del bot de Telegram y tokens de pasarelas con **AES-256-GCM**, cada uno atado a su fila.
- Rutas de la API **privadas por defecto**, con permisos comprobados en cada petición, y límites de uso en PostgreSQL.
- Escrituras solo desde el origen de la web. CSP con nonce, sin scripts en línea. Los estilos en línea sí se permiten.
- Auditoría que la base de datos impide modificar o borrar.
- Avisos de pasarelas con firma verificada. Las llamadas salientes no pueden ir a direcciones privadas.

## Secretos

| Dónde                        | Qué                                                                                                   |
| ---------------------------- | ----------------------------------------------------------------------------------------------------- |
| `.env.produccion` (servidor) | Todos los secretos de producción. Lo genera `infra/instalar.sh`. **Nunca** va a git, chat ni correo   |
| Gestor de contraseñas        | Copia de `CLAVE_CIFRADO` y de la clave de las copias. Sin ellas, los datos y las copias son ilegibles |
| Base de datos, cifrados      | Lo que se escribe en el panel: cuentas, buzones, claves de webhooks                                   |
| GitHub                       | Nada. La CI usa valores de prueba                                                                     |

- `.env.example` solo lleva nombres y ejemplos vacíos.
- Gitleaks revisa el repositorio y su historial en cada PR. OSV-Scanner y `pnpm audit --prod` revisan las dependencias.
- `.gitleaksignore` es solo para hallazgos ya revisados, con su explicación.

### Si se filtra un secreto

1. **Revócalo donde se creó** (PayPal, Google, Meta…). Borrarlo de git no basta: ya pudo copiarse.
2. Pon el nuevo en `.env.produccion` y ejecuta `bash infra/actualizar.sh`.
3. Si fue `CLAVE_CIFRADO`, usa `bash infra/rotar-clave.sh` ([guía](docs/OPERACION.md#cambiar-la-clave-de-cifrado)) y cambia también las contraseñas de las cuentas: quien la tuvo pudo leerlas.
4. Si fue la llave de una PC del robot, quítala en **Automatizaciones → Gestión automática** y vincúlala de nuevo.
5. Revisa la **Auditoría** desde la fecha probable de la fuga.

## Pendiente: clave antigua de Firebase

La primera versión del sitio dejó una **clave web de Firebase** en el historial de git (commit `994c528`, archivos `site/js/firebase-config.js` y `site/README.md`). El código actual no usa Firebase, pero la clave **sigue en el historial** y no hay constancia de que se haya revocado. Hay que darla por conocida.

1. En [Google Cloud Console → Credenciales](https://console.cloud.google.com/apis/credentials), elige el proyecto del sitio viejo.
2. Si ya no se usa nada de él, **elimina la clave**, y mejor aún el proyecto de Firebase entero (antes, exporta lo que quieras conservar).
3. Si algo todavía la usa, crea otra **restringida** por sitio web y por API, cámbiala allí y elimina la antigua.
4. En Firebase, comprueba que las reglas de Firestore y Storage no permitan leer ni escribir sin permiso.
5. Opcional, **solo después de revocarla**: limpiar el historial con [`git-filter-repo`](https://github.com/newren/git-filter-repo). Reescribe todos los commits: obliga a cerrar o rehacer los PR abiertos y a clonar de nuevo en el servidor. Las copias que ya existan conservarán la clave.

   ```bash
   git clone --mirror https://github.com/CofferynDuque5/NV-Streaming.git limpio.git && cd limpio.git
   git filter-repo --invert-paths --path site/js/firebase-config.js --path site/README.md
   # Revisa el resultado antes de publicarlo. Publicarlo no tiene vuelta atrás.
   ```

Cuando esté revocada, anota la fecha aquí y en `.gitleaksignore`.
