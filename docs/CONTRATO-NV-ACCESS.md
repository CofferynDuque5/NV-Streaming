# Contrato con NV ACCESS

NV ACCESS es el programa que hace el trabajo de la **Gestión automática**: entra a las plataformas desde una PC de la empresa y le cuenta el resultado a NV Streaming. **Su código no está en este repositorio.** Este documento es lo que ambos lados deben respetar.

Fuente de verdad en el código: `apps/api/src/robot/robot-pc.controller.ts` (rutas) y `packages/shared/src/robot-plataformas.ts` (esquemas y límites). Si cambian, este archivo cambia en el mismo PR.

## Principios

- **La PC pregunta, el servidor nunca llama.** No hace falta abrir puertos.
- El servidor **no entra a ninguna plataforma**: guarda la tarea, da los datos y aplica el resultado.
- Los captchas los resuelve una persona frente a la PC.
- Quien tiene la llave **recibe contraseñas y PIN en claro** de las cuentas con tareas. Trátala como una contraseña.

## Conexión

| Dato     | Valor                                                                      |
| -------- | -------------------------------------------------------------------------- |
| Base     | `https://<dominio>/api/v1/robot-pc`                                        |
| Cabecera | `x-nv-robot-pc: nvpc_<43 caracteres>` en todas las rutas salvo `/programa` |
| Formato  | JSON en UTF-8                                                              |
| Fechas   | Instantes en ISO 8601 UTC; días como `AAAA-MM-DD`                          |
| Errores  | `{ "error": { "codigo", "mensaje", "campos?" } }`                          |

La llave se crea en **Automatizaciones → Gestión automática** (permiso `cuentas.revelar`), eligiendo el programa: `nv_access` o `nv_robot`. **Se muestra una sola vez**: el servidor guarda solo su SHA-256. Máximo 10 PCs vinculadas. Al quitar una, su llave deja de servir en el acto.

Una PC cuenta como **conectada** si hizo alguna petición hace menos de 2 minutos: aunque no haya trabajo, sigue preguntando.

### Errores comunes

| Estado | Código                                      | Qué hacer                                                                    |
| ------ | ------------------------------------------- | ---------------------------------------------------------------------------- |
| 401    | `PC_NO_VINCULADA`                           | Dejar de pedir trabajo y pedir una llave nueva. No reintentar en bucle       |
| 400    | validación                                  | Error del programa: `campos` dice cuál. No reintentar igual                  |
| 404    | `NO_ENCONTRADO`                             | La cuenta, el perfil o la tarea ya no existe                                 |
| 409    | `GESTION_APAGADA`                           | El equipo la apagó. Seguir preguntando con `/tomar`, que responde sin tareas |
| 409    | `PLATAFORMA_SIN_ROBOT`                      | Ese programa no trabaja con esa plataforma                                   |
| 409    | `DEMASIADAS_TAREAS`                         | La cuenta ya tiene 10 pendientes                                             |
| 409    | `NO_VENCE`, `SIN_CLIENTE`, `CORTE_PANEL`, … | Regla del negocio: mostrar `mensaje` a la persona                            |
| 5xx    |                                             | Reintentar con espera creciente                                              |

## Plataformas y tareas

**Plataformas:** `disney` `prime` `netflix` `max` `paramount` `crunchyroll` `vix` `youtube` `apple` `spotify` `chatgpt`. El programa antiguo NV Robot solo recibe `disney` y `prime`, y solo las ocho primeras tareas de la tabla.

**Estados:** `en_cola` → `trabajando` ⇄ `esperando_ayuda` → `lista`, `error` o `cancelada`.

| Tipo                  | Qué hace la PC                                                          | Usa de `datos`                              |
| --------------------- | ----------------------------------------------------------------------- | ------------------------------------------- |
| `revisar`             | Lee la situación y corrige perfiles y PIN según `perfiles`              |                                             |
| `cambiar_clave`       | Pone la contraseña nueva                                                | `clave`                                     |
| `cerrar_sesiones`     | Saca todos los dispositivos                                             |                                             |
| `crear_perfil`        | Crea el perfil                                                          | `nombre`, `pin?`                            |
| `editar_perfil`       | Cambia el nombre                                                        | `nombreWeb`, `nombre`                       |
| `borrar_perfil`       | Lo borra                                                                | `nombreWeb`                                 |
| `poner_pin`           | Pone o cambia el PIN                                                    | `nombreWeb`, `pin`                          |
| `quitar_pin`          | Lo quita                                                                | `nombreWeb`                                 |
| `recuperar_clave`     | Pide a la plataforma el correo de recuperación                          |                                             |
| `enviar_codigo`       | Pide a la plataforma el código de inicio de sesión                      |                                             |
| `cortar_cliente`      | PIN nuevo, cierra dispositivos y renombra. En Spotify, contraseña nueva | `nombreWeb`, `nombre`, `pin` o `clave`      |
| `cerrar_dispositivos` | Cierra los de un perfil; sin perfil, los que no muestran ninguno        | `nombreWeb?`                                |
| `activar_tv`          | Escribe el código de la TV                                              | `codigo`, `cliente?`                        |
| `unir_plan`           | Solo Spotify: une la cuenta del cliente al plan                         | `miembroCorreo`, `miembroClave`, `cliente?` |
| `flujo`               | Repite un flujo grabado en NV ACCESS                                    | `nombre`                                    |

`nombreWeb` es el nombre actual del perfil en la plataforma y `nombre`, el que debe quedar.

## Ciclo de una tarea

```
POST /tomar ──► tarea ──► trabaja ──► POST /tareas/:id/fin
   ▲                        │
   │                        ├─ captcha:  POST /tareas/:id/ayuda … /seguir
   │                        ├─ código:   POST /tareas/:id/codigo
   │                        ├─ enlace:   POST /tareas/:id/enlace
   └── cada pocos segundos  └─ ¿sigue?:  GET  /tareas/:id/estado
```

### `POST /tomar`

Cuerpo: `{ "enCurso": ["<uuid>", …] }`, hasta 3: las tareas que la PC **sigue haciendo**. Respuesta: `{ "tarea": TareaPc | null, "max": 3 }`.

- **Una tarea que esta PC tenía y no aparece en `enCurso` se da por abandonada y termina en error.** Envía siempre la lista completa.
- Sin `enCurso` (programas antiguos), una sola tarea a la vez.
- Nunca se entregan dos tareas de la misma cuenta a la vez, ni la misma tarea a dos PCs.
- Con la gestión apagada responde `tarea: null`.

```json
{
  "tarea": {
    "id": "7b0e6c1e-…",
    "plataforma": "disney",
    "tipo": "poner_pin",
    "correo": "cuenta@ejemplo.com",
    "clave": "contraseña-actual",
    "sesion": null,
    "pais": "CO",
    "datos": { "nombreWeb": "Ana", "pin": "4821" },
    "pines": [{ "nombre": "Perfil 1", "pin": "1234", "numero": 1 }],
    "perfiles": [{ "numero": 1, "nombre": "Ana", "pin": "4821" }],
    "aprendido": { "entrar": ["Continuar"] }
  },
  "max": 3
}
```

| Campo       | Significado                                                                                                                         |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `sesion`    | Cookies guardadas (JSON de Playwright, como texto) o `null` para entrar de cero                                                     |
| `pais`      | Dos letras o `null` si no se sabe                                                                                                   |
| `porEnlace` | `true` solo en Netflix con `cambiar_clave`: pedir el correo de restablecer, obtener el enlace y crear ahí la clave de `datos.clave` |
| `pines`     | PIN guardados, para entrar a perfiles protegidos                                                                                    |
| `perfiles`  | Cómo debe quedar la web, en orden. `pin: null`: sin PIN                                                                             |
| `aprendido` | Textos que una persona pulsó antes en cada paso                                                                                     |

### Durante la tarea

| Ruta                        | Cuerpo                            | Respuesta    | Notas                                                                                    |
| --------------------------- | --------------------------------- | ------------ | ---------------------------------------------------------------------------------------- |
| `GET /tareas/:id/estado`    |                                   | `{ sigue }`  | `false`: cancelada o ya no es de esta PC. **Parar sin tocar nada más**                   |
| `POST /tareas/:id/ayuda`    | `{ mensaje }` (1–300)             | `{ sigue }`  | El panel muestra que se espera a una persona                                             |
| `POST /tareas/:id/seguir`   |                                   | `{ sigue }`  | La persona ya resolvió                                                                   |
| `POST /tareas/:id/codigo`   | `{ desde }` (instante ISO)        | `{ codigo }` | Último código llegado desde esa hora, o `null`. Volver a preguntar cada pocos segundos   |
| `POST /tareas/:id/enlace`   | `{ desde }`                       | `{ enlace }` | Solo Spotify con `cortar_cliente` y Netflix con `porEnlace`. En lo demás, siempre `null` |
| `POST /tareas/:id/aprender` | `{ paso, texto }` (1–80 cada uno) | `{ ok }`     | Lo que pulsó la persona, para la próxima vez. Nunca datos escritos                       |

`desde` es el momento **justo antes** de pedir el correo a la plataforma: así no se usa uno viejo. En cuentas de un proveedor externo, el servidor le consulta como mucho cada 30 segundos.

### `POST /tareas/:id/fin`

**Si salió bien.** `sesion` es obligatoria; `mensaje` también, y puede ser `null`:

```json
{
  "resultado": {
    "mensaje": "PIN cambiado.",
    "perfiles": [{ "nombre": "Ana", "conPin": true }]
  },
  "sesion": "{\"cookies\":[…]}"
}
```

- `mensaje`: hasta 300 caracteres. `sesion`: hasta 900 000.
- `perfiles`: hasta 20, `{ nombre, conPin: true | false | null }`.
- `lectura` (solo cuenta en `revisar`): `{ situacion, plan, vencimiento, perfiles, dispositivos, informe? }`. `situacion` es `al_dia`, `pago_fallido`, `pausa`, `caida` o `desconocida`. **Ante la duda, `desconocida`: nunca adivinar.**
- `claveNueva` (8–64): solo se usa cuando la clave se cambió por enlace y la web impuso otra. En los demás casos el servidor guarda la que él mismo mandó.
- `nombrePanel` y `pin` se aceptan por compatibilidad, pero el servidor usa los suyos.

**Si falló:**

```json
{
  "error": {
    "motivo": "CLAVE_INCORRECTA",
    "mensaje": "Disney+ no aceptó la contraseña.",
    "diagnostico": { "paso": "entrar", "url": "https://…", "textos": ["…"], "en": "…" }
  }
}
```

- `motivo`: hasta 30 caracteres. Con significado propio: `CLAVE_INCORRECTA` y `ENTRADA` (no se pudo entrar) y `CANCELADA`. Para lo demás, `NO_SE_PUDO`.
- `sesion` opcional: envíala si ya se había entrado.
- `diagnostico`: `paso` ≤ 80, `url` ≤ 300, `en` ≤ 40, hasta 80 textos de 300. **Sin contraseñas, PIN, códigos ni enlaces de restablecer.**

Respuesta: `{ "ok": true }`. Con `ok: false` la tarea ya no era de esta PC y **nada se guardó**: avisar a la persona si la plataforma sí cambió.

## NV Cuentas: consultar y pedir desde la PC

Estas respuestas **nunca llevan contraseñas ni PIN**.

| Ruta                              | Entrada                                                    | Respuesta                                              |
| --------------------------------- | ---------------------------------------------------------- | ------------------------------------------------------ |
| `GET /yo`                         |                                                            | `{ nombre }`: comprueba la llave                       |
| `GET /cuentas?correo=`            | Correo exacto                                              | `{ cuenta: CuentaPcPublica \| null }`                  |
| `GET /lista?plataforma=&dominio=` | `dominio` opcional                                         | `{ cuentas: CuentaListaPc[] }`                         |
| `POST /cuentas/:id/tareas`        | Una tarea (abajo)                                          | `{ tarea: TareaRobotPublica }`                         |
| `POST /revisar`                   | `{ cuentaIds }` (1–500)                                    | `{ pedidas, yaEnCola }`                                |
| `POST /cancelar`                  | `{ tareaId }` o `{ todas: true, cuentaIds?, plataforma? }` | `{ canceladas }`. `todas` solo cancela las que esperan |
| `POST /cuentas/:id/fecha`         | `{ fecha }`                                                | `{ facturaEn }`. Solo si la persona lo pide            |
| `GET /tareas/:id`                 |                                                            | `{ tarea: TareaRobotPublica }`                         |

Cuerpo para pedir una tarea: siempre `tipo`, más lo que indica la lista. Los nombres de perfil no pueden ir vacíos y el PIN son 4 números (5 en Prime Video).

- `cambiar_clave`: `clave?` (8–64; vacía, la inventa el servidor).
- `crear_perfil`: `nombre`, `pin?`, `perfilId?`. `editar_perfil`: `nombreWeb`, `nombre`, `perfilId?`. `borrar_perfil`: `nombreWeb`.
- `poner_pin`: `nombreWeb` y `pin`, o `perfilId` para usar el del panel. `quitar_pin`: `nombreWeb`, `perfilId?`.
- `cortar_cliente`: `nombreWeb`, `perfilId`, `pin?`. En Spotify el corte del panel se hace **al pedirlo**.
- `cerrar_dispositivos`: `nombreWeb?`.
- `activar_tv`: `codigo` (8 números, o 6 letras y números en Prime Video), `cliente?` (≤ 60).
- `unir_plan`: `perfilId`, `nombreWeb?`. `flujo`: `nombre` (≤ 80).

`GET /programa` descarga el programa antiguo NV Robot (`nv-robot.mjs`). No lleva llave ni datos.

## Obligaciones de NV ACCESS

- Guardar la llave en el almacén de credenciales del sistema, nunca en texto plano, en su repositorio ni en los registros.
- Usar siempre HTTPS y validar el certificado.
- No escribir en disco contraseñas, PIN, cookies ni códigos, y borrarlos de memoria al terminar.
- Ignorar los campos que no conozca y tratar un `tipo` desconocido como `error` con `NO_SE_PUDO`.

## Cambios compatibles

El programa se actualiza a mano en cada PC, así que el servidor debe seguir entendiendo versiones viejas:

- **Se puede:** añadir rutas, campos opcionales, y tareas o plataformas que solo reciba `nv_access`.
- **No se puede** sin convivir con lo anterior: quitar o renombrar campos, volver obligatorio uno opcional o cambiar un significado. Para eso, una ruta nueva.
- Orden: primero el servidor, después NV ACCESS.
