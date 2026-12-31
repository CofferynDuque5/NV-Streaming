# Plan manual: qué hacer cuando falla lo automático

Las ventas y la entrega de perfiles **no dependen** del robot ni de WhatsApp. Si uno falla, el panel sigue funcionando y el trabajo se hace a mano con estos pasos.

| Qué falla                                               | Ve a                                                                  |
| ------------------------------------------------------- | --------------------------------------------------------------------- |
| Una tarea del robot termina en error o se queda en cola | [1. El robot](#1-el-robot-no-termina-una-tarea)                       |
| Una plataforma cambió su página o pide verificación     | [2. Una plataforma](#2-una-plataforma-dejó-de-funcionar-con-el-robot) |
| Una cuenta se cayó o le cambiaron la clave              | [3. Una cuenta caída](#3-una-cuenta-se-cayó)                          |
| WhatsApp aparece desconectado                           | [4. WhatsApp](#4-whatsapp-por-qr-desconectado)                        |
| No llegan los códigos de inicio de sesión               | [5. Códigos](#5-no-llegan-los-códigos)                                |
| Pagaron y no se confirma, o no se entregó               | [6. Pagos y entregas](#6-un-pago-no-se-confirma-o-no-se-entrega)      |

**Regla general:** primero se hace el cambio en la plataforma y después se anota en el panel. Al revés, el cliente vería datos que todavía no funcionan. La única excepción es Spotify, que se explica abajo.

## 1. El robot no termina una tarea

1. En **Automatizaciones → Gestión automática**, comprueba que esté **encendida** y que la PC salga **conectada** (preguntó por tareas hace menos de 2 minutos).
2. Si está desconectada, abre NV ACCESS en la PC. Si dice que no está vinculada, quita la PC, vincúlala otra vez y copia la llave nueva: solo se muestra una vez.
3. Si la tarea dice que **espera ayuda**, hay un captcha o una verificación en la ventana del robot. Resuélvelo en esa PC y sigue sola.
4. Si terminó en **error**, lee el mensaje y vuelve a pedirla **una vez**. Si falla de nuevo, hazla a mano. Insistir puede bloquear la cuenta en la plataforma.

### Hacer la tarea a mano

Cancela antes la tarea pendiente, para que el robot no la repita después. Abre la cuenta en **Plataformas**, usa «ver datos» para entrar y sigue la tabla.

| Tarea                   | En la plataforma                                                                 | Después, en el panel                                                                                                                                                                                                                                                                                     |
| ----------------------- | -------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Cambiar contraseña**  | Cámbiala y cierra la sesión en todos los dispositivos                            | **Editar cuenta** → contraseña nueva → guardar. Se abre **Avisar datos de la cuenta** para escribir a cada cliente; si está activa la automatización «Aviso de datos de acceso nuevos», también les llegan los datos por sus canales (correo o WhatsApp). Si está encendida, no se lo escribas dos veces |
| **Cortar a un cliente** | Cambia el PIN de su perfil, cierra sus dispositivos y ponle el nombre «Perfil N» | **Cortar cliente** → misma contraseña y el PIN nuevo                                                                                                                                                                                                                                                     |
| **PIN de un perfil**    | Cámbialo                                                                         | **Editar cuenta** → PIN del perfil. Avisa al cliente                                                                                                                                                                                                                                                     |
| **Crear o renombrar**   | Hazlo respetando el orden de los perfiles del panel                              | Nada, si el nombre coincide con el del cliente                                                                                                                                                                                                                                                           |
| **Revisar la cuenta**   | Mira si está al día y cuándo se cobra                                            | **Editar cuenta** → fecha de vencimiento. **Sin fecha, o vencida, la cuenta no se vende en la web**                                                                                                                                                                                                      |
| **Activar una TV**      | Escribe el código de la TV en la página de activación                            | Nada                                                                                                                                                                                                                                                                                                     |

**Spotify va al revés:** al pedir el corte, el panel corta al cliente y guarda la contraseña nueva **antes** de que el robot la ponga. Si el robot falla, en la plataforma sigue la vieja. Abre los datos de la cuenta en el panel, copia la contraseña guardada y ponla en Spotify con «¿Olvidaste tu contraseña?». No inventes otra.

**Cambio pedido por un cliente o revendedor:** si lo termina por su cuenta, pulsa **«Ya la cambié yo»** en su perfil y escribe la contraseña que dejó. El panel la guarda y avisa a los demás clientes de esa cuenta.

## 2. Una plataforma dejó de funcionar con el robot

Señales: varias tareas de la **misma** plataforma fallan en el mismo paso, y las de otras plataformas van bien.

1. **Deja de pedir tareas de esa plataforma** y cancela las que esperan en la cola. El interruptor de **Gestión automática** apaga **todas** las plataformas: úsalo solo si el robot falla en general o está haciendo algo mal. Al apagarlo, lo pendiente espera.
2. Atiende a mano, por este orden: cortes de clientes vencidos, cambios de contraseña pedidos y revisiones.
3. Guarda el diagnóstico de una tarea fallida (paso, página y textos): con eso se corrige NV ACCESS.
4. Con la versión nueva, prueba con **una** cuenta sin clientes antes de volver a la cola.

## 3. Una cuenta se cayó

1. Entra con los datos del panel. Si la contraseña no sirve, intenta recuperarla con el correo de la cuenta.
2. Si la compraste a un proveedor, pídele la reposición. Con su contraseña nueva, haz el cambio de la tabla anterior.
3. Si no vuelve pronto, márcala como caída y ve a **Caídas y reposición**. Mueve a cada cliente con **Mover a otra cuenta**: conserva su vencimiento y recibe los datos nuevos.
4. Sin perfiles libres, la tienda deja de vender esa plataforma y ofrece «Pedir por WhatsApp». No hace falta apagar nada.

## 4. WhatsApp por QR desconectado

Es una conexión como la de WhatsApp Web, **no oficial**. Se cae si el teléfono pasa muchos días sin internet, si alguien cierra la sesión desde el teléfono, si WhatsApp cambia algo o si bloquea el número.

**Para reconectar:**

1. En **Soporte → WhatsApp**, mira el estado del número. «Reconectando» se arregla solo en menos de un minuto.
2. Si no, pulsa **Vincular número**. En el teléfono: **Ajustes → Dispositivos vinculados → Vincular un dispositivo**, y apunta al código.
3. Si el código falla varias veces, elimina las sesiones viejas en «Dispositivos vinculados» y repite.
4. Si el código no aparece, la ventana dice el motivo. **Código 405**: WhatsApp retiró la versión que usa el sistema. El servidor busca solo la vigente en web.whatsapp.com; si aun así la rechaza, hay que actualizar la librería `baileys` y publicar. **No logra conectarse**: revisa la salida a internet del servidor.
5. Si sigue igual, reinicia la API: `docker compose -f docker-compose.prod.yml --env-file .env.produccion restart api`. Comprueba que no haya otra copia de la API con el mismo número: solo una puede llevarlo.

**Mientras tanto:**

- Responde desde el **WhatsApp del teléfono**: el número es el mismo. Lo escrito en ese rato puede no aparecer luego en la bandeja.
- **Avisar datos**, los contratos y los cobros usan enlaces que abren WhatsApp en tu equipo: **siguen funcionando** sin el QR.
- Los avisos automáticos que también tengan marcado correo o Telegram siguen saliendo por ahí.
- Los clientes también pueden escribir por **Soporte** en la web.

**Avisos automáticos por este número:** esperan turno mientras no hay conexión y, si pasa un día, se descartan. Para frenarlos en el acto, apágalos o usa «Descartar los que esperan» en **Automatizaciones → WhatsApp**: los avisos siguen por correo.

**Si WhatsApp bloquea el número:** no vuelvas a vincularlo en bucle. Pide la revisión desde la propia aplicación, cambia el WhatsApp de contacto en el Editor de la tienda por otro número y avisa por correo. Para no repetirlo, evita los mensajes masivos iguales y a quien no te ha escrito.

### Si falla Telegram

En **Automatizaciones → Telegram** se ve el motivo:

- **No reconoce el token:** alguien lo cambió en @BotFather. Copia el nuevo, desconecta y vuelve a conectar. Después enciende otra vez los avisos y guarda. Quien ya estaba vinculado se conserva si es el mismo bot.
- **Otro programa usa el bot:** solo uno puede leer sus mensajes. Ciérralo o crea un bot nuevo.
- **A una persona no le llega:** bloqueó al bot. Mientras tanto recibe los avisos por correo.

Si se filtra el token, usa `/revoke` en @BotFather enseguida y conecta el nuevo.

## 5. No llegan los códigos

1. En **Códigos por correo**, prueba el buzón. Si falla la conexión, suele ser una contraseña de aplicación caducada.
2. Entra al correo con el navegador y mira el código, también en spam. Dáselo al cliente por su chat, **solo** si es el dueño de ese perfil. Caduca en minutos.
3. Si la cuenta es de un proveedor, pídelo en su panel.
4. Si el correo llega pero NV no lo muestra, la plataforma cambió el asunto: añádelo en los asuntos de ese servicio.

## 6. Un pago no se confirma o no se entrega

1. **Comprueba el dinero en la fuente**: el banco, PayPal, Binance o Mercado Pago. Nunca con la captura del cliente.
2. En **Cobros → Pagos por conciliar**, concilia el pago con su referencia. En PayPal y Binance por correo, mira por qué quedó en revisión en **Pagos en línea**.
3. Al confirmarlo, la entrega sale sola. **No la hagas a mano a la vez**: el cliente recibiría dos.
4. Si no sale, mira **Entregas** y que el trabajador esté en marcha en **Automatizaciones**. Usa **Reintentar ahora** o **Completar a mano**, con los pasos o el código oficial. Ahí nunca van contraseñas: los perfiles se asignan desde **Plataformas**.
5. **Recargas de juegos:** revisa el ID del jugador y el servidor antes de recargar. No se puede deshacer.

## Si se cae el servidor

Sigue [«Restaurar una copia»](INSTALACION.md#15-restaurar-una-copia-y-qué-hacer-si-pierdes-el-servidor). Para que esta guía sirva sin el panel, ten a mano fuera del servidor: la clave de cifrado, la de las copias y el acceso a los correos de las cuentas.

## Después de una caída

- [ ] No quedan tareas pendientes que ya se hicieron a mano.
- [ ] La contraseña y el PIN del panel son los de la plataforma, en **todas** las cuentas tocadas.
- [ ] Los clientes afectados recibieron los datos nuevos.
- [ ] Quedó anotado qué pasó, cuándo y qué lo arregló (**Notas y tareas**).
