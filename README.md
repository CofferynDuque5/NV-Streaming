# NV Streaming

Tienda y sistema de gestión para vender **perfiles y cuentas de streaming, recargas de juegos, tarjetas y servicios digitales**: tienda pública, panel del cliente, panel de revendedor, panel del equipo, cobros manuales y en línea, soporte por WhatsApp y un robot que mantiene las cuentas. Todo en español, con software gratuito y de código abierto.

> Vender perfiles de cuentas de terceros puede chocar con los términos de esas plataformas. La revisión legal está **pendiente** (`REVISION_LEGAL_PENDIENTE = true` en `packages/shared/src/politicas.ts`) y la página de políticas lo dice.

## Qué hace hoy

| Módulo                         | Dónde                                                  | Qué hace                                                                                                                                                                                                 |
| ------------------------------ | ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Tienda**                     | `/`, `/planes`                                         | Catálogo con precios en varias monedas, carrito, combos, cupones y portada editable por bloques (`/editor`)                                                                                              |
| **Entrega de perfiles**        | `/cuenta/accesos`, `/admin/cuentas/entrega-web`        | Al confirmarse el pago asigna un perfil libre de una cuenta vigente y entrega **correo, contraseña, perfil y PIN**. Se guardan cifrados y solo se muestran al dueño, con límite de consultas y auditoría |
| **Activación en tu correo**    | Planes de tipo «activación»                            | El servicio se activa en la cuenta del propio cliente. Son los únicos planes que piden el correo y, si hace falta, la contraseña de esa cuenta; se escriben al comprar y se guardan cifrados             |
| **Recargas de juegos**         | Categoría «juegos» de la tienda, `/admin/entregas`     | Venta única con el ID del jugador (y servidor si aplica). El equipo la completa en Entregas                                                                                                              |
| **Tarjetas y códigos**         | `/admin/inventario`                                    | Lotes cifrados; cada venta toma un código distinto y avisa cuando quedan pocos                                                                                                                           |
| **Combos y cupones**           | `/admin/catalogo`, `/admin/cupones`                    | Combo de precio fijo que se aplica solo si todos sus planes están en el carrito; cupones con límites                                                                                                     |
| **Gestor de cuentas**          | `/admin/plataformas`, `/admin/cuentas`                 | Inventario por plataforma, cupos, clientes, PIN, cortar, mover, reponer caídas, cuentas por pagar, papelera e importación del Gestor anterior                                                            |
| **Códigos por correo**         | `/admin/codigos`                                       | Lee por IMAP los códigos de inicio de sesión y los muestra al equipo y al cliente dueño del perfil                                                                                                       |
| **Gestión automática (robot)** | `/admin/automatizaciones/gestion_automatica`           | Cola de tareas (revisar, cambiar contraseña, PIN, perfiles, dispositivos) que hace **NV ACCESS** en una PC vinculada. El servidor nunca entra a las plataformas. [Contrato](docs/CONTRATO-NV-ACCESS.md)  |
| **Revendedores**               | `/revendedor`, `/admin/revendedores`                   | Precio mayorista por nivel, saldo prepagado, ventas, renovaciones y accesos de sus clientes                                                                                                              |
| **Cobros**                     | `/admin/cobros`, `/cuenta/facturas`                    | Facturas, comprobantes con conciliación, billetera del cliente, devoluciones                                                                                                                             |
| **Pagos en línea**             | `/admin/pagos-en-linea`                                | PayPal y Mercado Pago por API; **Binance Pay** y **PayPal personal** confirmados con el correo firmado que envía cada servicio                                                                           |
| **Caja y balance**             | `/admin/caja`, `/admin/balance`                        | Cierre diario por moneda; ingresos frente a lo pagado a proveedores                                                                                                                                      |
| **Soporte y chats**            | `/admin/soporte`                                       | Tickets y bandeja de WhatsApp con el número de la empresa vinculado por **código QR** o por la Cloud API de Meta, y los chats del bot de Telegram                                                        |
| **Automatizaciones**           | `/admin/automatizaciones`                              | Recordatorios, facturas de renovación, avisos por correo, WhatsApp o Telegram, liberación de perfiles, crédito de revendedores, cobro por chat, tasa del bolívar y alertas al equipo                     |
| **Asistente de IA**            | `/admin/asistente`                                     | Consultas con los permisos de quien pregunta y acciones con confirmación. Desactivado por defecto                                                                                                        |
| **Equipo y control**           | `/admin/equipo`, `/admin/auditoria`, `/admin/licencia` | Roles y permisos, auditoría inalterable y licencia para instalar el sistema en otro negocio                                                                                                              |

**Todavía sin comprobar con dinero real:** PayPal y Mercado Pago por API están completos y probados contra servidores simulados; falta un pago, un aviso y una devolución con credenciales reales.

## Documentación

| Documento                                                                | Para qué                                                      |
| ------------------------------------------------------------------------ | ------------------------------------------------------------- |
| [CLAUDE.md](CLAUDE.md)                                                   | Arquitectura, convenciones y reglas para cambiar el código    |
| [SECURITY.md](SECURITY.md)                                               | Avisar de una vulnerabilidad y manejar secretos               |
| [docs/INSTALACION.md](docs/INSTALACION.md)                               | Poner el sistema en producción                                |
| [docs/OPERACION.md](docs/OPERACION.md)                                   | Rutina diaria, semanal y mensual                              |
| [docs/FALLBACK-MANUAL.md](docs/FALLBACK-MANUAL.md)                       | Qué hacer a mano si falla una plataforma, el robot o WhatsApp |
| [docs/CONTRATO-NV-ACCESS.md](docs/CONTRATO-NV-ACCESS.md)                 | API que usa el programa NV ACCESS                             |
| [docs/MIGRACION-GESTOR.md](docs/MIGRACION-GESTOR.md)                     | Traer los datos del Gestor anterior                           |
| [docs/MIGRAR-A-SUPABASE.md](docs/MIGRAR-A-SUPABASE.md)                   | Cambiar la base de datos a Supabase                           |
| [Propuesta de arquitectura](docs/arquitectura/PROPUESTA-ARQUITECTURA.md) | Diseño inicial (histórico)                                    |
| [Auditoría de la versión anterior](docs/auditoria/INFORME-AUDITORIA.md)  | Por qué se rehízo (histórico)                                 |

## Estructura

```
apps/
  api/        API REST y trabajador (NestJS + Fastify). OpenAPI en /api/docs
  web/        Web (Next.js): tienda, acceso y paneles por rol
packages/
  db/         Esquema de PostgreSQL (Prisma), migraciones y datos de demostración
  shared/     Roles, permisos, validaciones y tipos compartidos por la API y la web
infra/        Instalación, actualización, copias, cifrado, Caddy y prueba de carga
docs/         Guías y documentos históricos
```

## Puesta en marcha local

Requisitos: Node.js 22, pnpm 10 y Docker (o un PostgreSQL 16 propio).

```bash
pnpm install
cp .env.example .env
# Genera la clave de cifrado y pégala en CLAVE_CIFRADO:
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"

docker compose up -d        # PostgreSQL (nv y nv_test) y Mailpit
pnpm build                  # compila paquetes, API y web
pnpm db:deploy              # aplica las migraciones
pnpm db:seed                # crea un usuario de demostración por rol
pnpm dev                    # API en :4000, web en :3000 y el trabajador de automatizaciones
```

Abre http://localhost:3000. Los correos (verificación, recuperación, invitaciones) se muestran en la consola de la API y se guardan en la tabla `correos_salientes`. Si prefieres verlos como en un buzón, usa `CORREO_PROVEEDOR=smtp` con `SMTP_HOST=localhost` y `SMTP_PUERTO=1025` y abre Mailpit en http://localhost:8025.

### Usuarios de demostración

Contraseña de todos: `NvDemo-2026!`

| Correo             | Rol                | Al entrar                                                     |
| ------------------ | ------------------ | ------------------------------------------------------------- |
| admin@nv.test      | Administrador      | Configura la verificación en dos pasos y ve el panel completo |
| operador@nv.test   | Operador / soporte | 2FA; ve el equipo pero no lo gestiona                         |
| ventas@nv.test     | Ventas             | 2FA; panel de administración sin gestión de usuarios          |
| revendedor@nv.test | Revendedor         | 2FA; panel de revendedor                                      |
| cliente@nv.test    | Cliente            | Entra directo a “Mis servicios” (2FA opcional)                |

Para la verificación en dos pasos sirve cualquier aplicación TOTP gratuita (Google Authenticator, Microsoft Authenticator, Aegis, 2FAS…). Los datos de demostración nunca se cargan en producción.

## Instalación en producción

Guía completa, paso a paso y sin conocimientos previos: **[docs/INSTALACION.md](docs/INSTALACION.md)** (servidor gratuito ARM de Oracle Cloud + Cloudflare, HTTPS automático, copias cifradas y monitoreo). Operación diaria y prueba de carga: [docs/OPERACION.md](docs/OPERACION.md).

```bash
git clone https://github.com/CofferynDuque5/NV-Streaming.git ~/nv-streaming
cd ~/nv-streaming && bash infra/instalar.sh
```

- `docker-compose.prod.yml`: PostgreSQL (sin exponer), migraciones, API, trabajador, web, Caddy (80/443), Uptime Kuma (solo por túnel SSH), copias de seguridad y Ollama opcional (perfil `ia`). Imágenes en `apps/api/Dockerfile` (API y trabajador, destino `migrar` para Prisma) y `apps/web/Dockerfile` (Next.js autónomo), para amd64 y arm64.
- `infra/`: `instalar.sh`, `actualizar.sh`, `estado.sh`, `respaldar.sh`, `restaurar.sh`, `rotar-clave.sh` (cambia la clave de cifrado), `crear-admin.sh` (primera cuenta de administración con enlace de invitación y 2FA obligatorio; nunca datos de demostración), la configuración de Caddy y la prueba de carga con k6.
- Las claves se generan en el servidor (`.env.produccion`, fuera de git).

## Automatizaciones y trabajador

Los recordatorios, las facturas de renovación, los avisos de gracia, suspensión y reactivación, el escalado a soporte, el aviso de saldo bajo a revendedores, la tasa del bolívar automática y las alertas al equipo las ejecuta un **proceso trabajador** aparte de la API:

```bash
pnpm start:trabajador       # node apps/api/dist/trabajador.js (en desarrollo lo arranca `pnpm dev`)
```

- **Cola en PostgreSQL** (tabla `trabajos`, sin Redis): los trabajos se reservan con `FOR UPDATE SKIP LOCKED` y un plazo de reserva; si un trabajador se cae, otro los retoma. Reintentos con espera exponencial y estado `fallido` al agotar los intentos. Puedes ejecutar varios trabajadores: las claves únicas impiden duplicados.
- **Programador**: cada automatización programada corre a sus horas de Venezuela (UTC−4, sin horario de verano). Cada ejecución queda registrada con sus contadores y un resumen, visible en el panel de administración.
- **Avisos por evento** (gracia, suspensión, reactivación y saldo bajo) se encolan en la misma transacción que el cambio que los origina.
- **Avisos**: cada aviso deja una fila en `notificaciones` por canal (enviada, fallida u omitida con su motivo) y nunca se envía dos veces. WhatsApp solo se usa con clientes que dieron su consentimiento; por los servicios que activó un revendedor NV no emite facturas de renovación ni avisa al cliente (los cobra y avisa el revendedor), pero lo que el cliente de un revendedor compra él mismo en la tienda recibe recordatorios, facturas de renovación y avisos de gracia, suspensión y reactivación como cualquier cliente, y también le llegan los avisos de su billetera (no tiene métodos guardados ni cobros automáticos); el cliente puede apagar los recordatorios (los avisos de pago y suspensión siguen llegando).
- El trabajador también **pasa los vencimientos** cada `VENCIMIENTOS_CADA_MINUTOS`. Si no puedes ejecutarlo, `VENCIMIENTOS_EN_API=true` deja que la API lo haga (los avisos esperarán en cola).
- El panel muestra si el trabajador está en marcha (latido cada 30 s en `latidos_trabajador`). Se detiene limpio con `SIGTERM`.

**WhatsApp por QR (gratis)**: en **Soporte → WhatsApp** se vincula el número de la empresa escaneando un código, como en WhatsApp Web. Sirve para **leer y responder** en la bandeja y, si se enciende en **Automatizaciones → WhatsApp**, para enviar los avisos automáticos a quien dio su permiso: de uno en uno, dentro de un horario, con pausas al azar y topes por hora y por día. Viene apagado. La sesión se guarda cifrada y solo un proceso puede llevarla (`WHATSAPP_QR_EN_ESTE_PROCESO`). No es un canal oficial de Meta: el número puede desvincularse o ser bloqueado ([qué hacer](docs/FALLBACK-MANUAL.md#4-whatsapp-por-qr-desconectado)).

**Telegram (gratis y oficial)**: en **Automatizaciones → Telegram** se conecta un bot propio pegando el token de [@BotFather](https://t.me/BotFather). Las mismas automatizaciones que salen por WhatsApp pueden salir por Telegram, y lo que la gente le escribe al bot llega a la bandeja de **Soporte → WhatsApp**. Un bot no puede escribir primero: cada cliente o revendedor vincula su Telegram desde **Perfil y seguridad**, o con el enlace de un solo uso que el equipo crea en su ficha. Vincularlo es el permiso; `/salir` lo quita. Si Telegram no le llega a la persona, el aviso va por correo. No necesita variables ni dirección pública: la API pregunta a Telegram. El token se guarda cifrado. Usa un bot solo para esto: al conectarlo se quita el webhook que tuviera (por ejemplo, el de n8n).

**Liberar perfiles sin renovar** (`corte_automatico`, apagada): a la hora elegida del día en que vence (10 p. m. por defecto) libera el perfil y suspende el servicio. No toca a quien tiene un pago en revisión ni una nota «No cortar»; si hay más cortes que el tope no corta a nadie. Con una PC con NV ACCESS conectada le pide cambiar el PIN; lo que quede por cambiar a mano le llega al equipo por correo. Las políticas de la tienda cambian solas al encenderla.

**Línea de crédito de revendedores** (`corte_credito_revendedor`, apagada): el revendedor compra sin saldo hasta el monto de su nivel y paga en los días de ese nivel (30 como máximo). El monto y los días se ponen en **Revendedores → Precios**. Antes de usarla lee y acepta las condiciones, que quedan fijas para ese crédito. Si no paga, a la hora elegida del último día se cortan las cuentas compradas con crédito (o todas, según la configuración) y su crédito se bloquea hasta que el equipo lo permita. Un pago reportado a tiempo detiene el corte mientras se revisa.

**Cobro por chat** (`cobro_por_chat`, apagada): cuando un cliente pregunta por WhatsApp o Telegram cómo pagar, contesta con los métodos y, al elegir uno, con el monto en su moneda. Si dice que paga en bolívares, el monto va en bolívares. Solo informa: no crea facturas ni confirma pagos. Se calla si alguien del equipo está respondiendo, y el mensaje queda sin leer en la bandeja.

**WhatsApp oficial** (`WHATSAPP_PROVEEDOR=cloud_api`): envía los avisos automáticos y usa la WhatsApp Cloud API oficial de Meta. Meta exige **plantillas aprobadas** para los mensajes que inicia la empresa; los nombres y parámetros están en `apps/api/src/avisos/whatsapp.ts`. En producción la API no arranca con `cloud_api` sin `WHATSAPP_TOKEN` y `WHATSAPP_TELEFONO_ID`.

**Tasa automática**: lee el dólar de la página oficial del BCV (`TASA_BCV_URL`) o de un JSON propio (`TASA_JSON_URL` + `TASA_JSON_CAMPO`), siempre por https, con tiempo y tamaño máximos y sin seguir redirecciones a otro sitio. Si el valor cambia más del porcentaje configurado respecto de la tasa vigente, no se aplica y se avisa a administración. Viene desactivada: actívala en el panel tras probar la fuente con el botón «Probar».

## Pagos en línea

Los clientes pagan sus facturas en la pasarela oficial (NV Streaming nunca ve datos de tarjeta). Las credenciales van solo en el entorno del servidor; el estado de cada pasarela y la **URL de avisos (webhook)** que hay que registrar se ven en `/admin/pagos-en-linea`. Los bolívares (VES) siguen con pago manual.

### Binance Pay y PayPal personal (sin API)

Ninguno de los dos ofrece una API gratuita para cobros entre personas, así que NV los confirma con el **correo de «pago recibido»** que envían. En `/admin/pagos-en-linea` se configura el buzón IMAP donde llegan (la contraseña se guarda cifrada).

- Solo cuenta un correo con **firma DKIM válida** de Binance o de PayPal. Se empareja con lo que declaró el cliente: usuario y monto en Binance; referencia en la nota o nombre y monto exacto en PayPal.
- Solo streaming, música, IA y software se entregan solos. Con juegos, nube u otra cosa en la factura, o si el emparejamiento es dudoso, el pago queda **en revisión** para el equipo.

### PayPal

Cobra en **USD y EUR** con la API REST oficial (sin SDK): **Orders v2** para el pago con el cliente presente (`POST /v2/checkout/orders`, captura con `POST /v2/checkout/orders/{id}/capture`), **Vault v3** para guardar la cuenta PayPal del cliente cuando autoriza los cobros automáticos, y cobros sin el cliente con una orden que lleva el `vault_id` guardado. Devoluciones con `POST /v2/payments/captures/{id}/refund`. Cada escritura lleva `PayPal-Request-Id` fijo (la orden del intento, la captura de la orden, la clave del cobro o de la devolución): repetir nunca cobra ni devuelve dos veces.

1. En [PayPal Developer](https://developer.paypal.com/dashboard/) → **Apps & Credentials**, elige **Sandbox** o **Live** y crea una app de tipo **Merchant** (REST). Copia **Client ID** y **Secret** a `PAYPAL_CLIENTE_ID` y `PAYPAL_SECRETO`.
2. En la app, en **Features**, deja activado **Accept payments** y activa **Save payment methods** (vault). Sin esto PayPal no devuelve el id guardado y no se pueden hacer cobros automáticos (el pago único sigue funcionando). **En Live, guardar la cuenta PayPal para cobrar después (pagos iniciados por el comercio / reference transactions) puede requerir que PayPal apruebe tu cuenta**: si la opción no aparece o los cobros automáticos fallan con un error de permisos, pídelo al soporte de PayPal. En Sandbox suele estar disponible directamente.
3. **Webhooks** (misma app → **Webhooks → Add Webhook**): pega la URL que muestra `/admin/pagos-en-linea` (`<API_URL_PUBLICA>/api/v1/pasarelas/paypal/webhook`, debe ser https y pública) y suscribe estos eventos: `PAYMENT.CAPTURE.COMPLETED`, `PAYMENT.CAPTURE.DENIED`, `PAYMENT.CAPTURE.DECLINED`, `PAYMENT.CAPTURE.PENDING`, `PAYMENT.CAPTURE.REFUNDED`, `PAYMENT.CAPTURE.REVERSED`, `CHECKOUT.ORDER.APPROVED` y `VAULT.PAYMENT-TOKEN.DELETED`. Copia el **Webhook ID** que muestra PayPal a `PAYPAL_WEBHOOK_ID`. NV verifica cada aviso con `POST /v1/notifications/verify-webhook-signature` (cabeceras `paypal-transmission-*` + ese id) y rechaza con 400 los que no dan `SUCCESS`. Los avisos solo son una pista: NV vuelve a leer la orden antes de registrar dinero.
4. **Modo**: `PAYPAL_MODO=pruebas` usa `api-m.sandbox.paypal.com` (paga con una cuenta personal de prueba de **Sandbox → Accounts**); `PAYPAL_MODO=produccion` usa `api-m.paypal.com` y necesita credenciales y webhook de **Live** (son distintos de los de Sandbox). PayPal solo se ofrece con las tres variables definidas.
5. Crea en Finanzas un método de cobro de tipo «pasarela» PayPal por cada moneda (USD y/o EUR) que vayas a cobrar.

Detalles:

- El cliente vuelve de PayPal a `/cuenta/pagos/retorno`; NV lee la orden y la **captura solo si está aprobada**. Si el cliente aprobó pero cerró el navegador, el aviso `CHECKOUT.ORDER.APPROVED` o la consulta periódica la capturan (el cliente ya pulsó «Pagar ahora»; sin capturar, la aprobación caduca en unas horas).
- La cuenta guardada se muestra como «PayPal · ma\*\*\*@gmail.com»; el id de Vault se guarda cifrado y nunca aparece en registros ni en los avisos guardados. Si el cliente revoca la autorización en NV, se borra también en PayPal (`DELETE /v3/vault/payment-tokens/{id}`); si la borra desde PayPal, llega `VAULT.PAYMENT-TOKEN.DELETED` y NV la marca como revocada.
- Un cobro automático que PayPal deja pendiente (revisión) se resuelve cuando llega `PAYMENT.CAPTURE.COMPLETED`. Si PayPal responde `DUPLICATE_INVOICE_ID`, el cobro queda «en curso» con el error visible para revisarlo a mano en PayPal: nunca se reintenta con otra referencia a ciegas.

### Mercado Pago

Usa **Checkout Pro**: NV crea una preferencia (`POST /checkout/preferences`) y el cliente paga en la página de Mercado Pago. Al volver, NV nunca confía en los parámetros de la URL: lee el pago en la API (`GET /v1/payments/{id}` y `GET /v1/payments/search?external_reference=…`). Las devoluciones usan `POST /v1/payments/{id}/refunds` con `X-Idempotency-Key`.

1. En [Mercado Pago Developers](https://www.mercadopago.com/developers) → **Tus integraciones**, crea una aplicación (producto «Checkout Pro», pagos en línea) con la cuenta del país donde cobrarás.
2. **Pruebas**: en la aplicación crea **cuentas de prueba** (una vendedora y una compradora). Usa el Access Token de prueba de la aplicación (o el de producción de la cuenta vendedora de prueba) y paga con la compradora de prueba y las tarjetas de prueba de la documentación. `MERCADOPAGO_MODO=pruebas` manda al cliente al `sandbox_init_point` (o al `init_point` si no viene).
3. **Producción**: activa las credenciales de producción de la aplicación, copia su **Access Token** a `MERCADOPAGO_TOKEN_ACCESO` y pon `MERCADOPAGO_MODO=produccion`.
4. **Webhooks**: en la aplicación → **Webhooks → Configurar notificaciones**, pega la URL que muestra `/admin/pagos-en-linea` (`<API_URL_PUBLICA>/api/v1/pasarelas/mercadopago/webhook`) en el modo que corresponda, marca el evento **Pagos** y guarda. Copia la **clave secreta** que genera a `MERCADOPAGO_SECRETO_WEBHOOK`: NV valida la cabecera `x-signature` (HMAC-SHA256 de `id:<data.id>;request-id:<x-request-id>;ts:<ts>;`) y rechaza avisos sin firma válida o de hace más de 10 minutos. Los avisos solo son una pista: NV vuelve a leer el pago antes de registrarlo.
5. **Moneda**: `MERCADOPAGO_MONEDA` = `ARS`, `COP` o `PEN`, la de la cuenta. **Una cuenta de Mercado Pago opera en un solo país y moneda**; si necesitas cobrar en varios de estos países necesitas una cuenta por país (hoy NV admite una sola cuenta de Mercado Pago). Sin esta variable Mercado Pago no se ofrece, y NV nunca crea un pago en otra moneda.
6. Crea en Finanzas un método de cobro de tipo «pasarela» Mercado Pago en esa moneda.

Detalles:

- **Sin cobros automáticos** con Mercado Pago: su API no permite que el comercio cobre una tarjeta guardada (Customers/Cards) sin que el cliente escriba el código de seguridad en un formulario de nuestra web, y sus Suscripciones (preapproval) cobran con su propio calendario e importe fijo, no el día de vencimiento de NV. Por eso no se ofrece «guardar el método»; para cobros automáticos usa PayPal.
- Se excluyen efectivo y cajeros (`ticket`, `atm`): quedan pendientes días y el intento de pago dura 2 horas. Tarjetas, dinero en cuenta y transferencias (PSE, etc.) sí se aceptan. La preferencia vence con el intento.
- Si Mercado Pago aprueba un pago después de que el intento venció o se canceló, NV lo registra igual (el dinero nunca se pierde).
- `MERCADOPAGO_API_URL` es solo para las pruebas automáticas (servidor falso local); en producción la API no arranca si tiene valor.

## Asistente de IA

Asistente para el equipo (administración, operación y ventas) en `/admin/asistente`. **Viene desactivado**: una persona con rol de administración lo activa, elige el motor y fija los límites en **/admin/asistente** (configuración). Hay cuatro motores reales y uno de pruebas:

| Motor                  | Costo                       | Dónde corren los datos                                                                       |
| ---------------------- | --------------------------- | -------------------------------------------------------------------------------------------- |
| **Local (Ollama)**     | Gratis                      | En tu servidor: nada sale de la máquina                                                      |
| **Gemini (Google)**    | Plan gratuito con límites   | En Google. En el plan gratuito **Google puede usar los mensajes para mejorar sus productos** |
| **Groq**               | Plan gratuito con límites   | En Groq                                                                                      |
| **Claude (Anthropic)** | Por token, con tope mensual | En la API de Anthropic                                                                       |
| Pruebas (sandbox)      | —                           | Respuestas fijas; solo desarrollo y pruebas, prohibido en producción                         |

Gemini se activa con `GEMINI_API_KEY` ([Google AI Studio](https://aistudio.google.com/apikey)) y Groq con `GROQ_API_KEY` ([consola de Groq](https://console.groq.com/keys)); el modelo se cambia con `GEMINI_MODELO` y `GROQ_MODELO`.

### Qué puede hacer y qué no

- **Consultar** con los permisos y la cartera de quien pregunta: buscar clientes y ver su ficha, suscripciones por vencer, facturas pendientes, pagos por conciliar, tickets abiertos y su conversación, métricas del panel, tasas del día y revendedores con saldo bajo. Ventas solo ve su cartera; una herramienta cuyo permiso no tienes ni siquiera se le ofrece al modelo.
- **Proponer acciones** (pausar, reanudar o emitir la renovación de una suscripción, responder o cambiar un ticket, guardar una nota interna). Una propuesta **no hace nada**: aparece como tarjeta y solo se ejecuta cuando la confirma quien la pidió (o administración), con su permiso vuelto a comprobar. Caduca a los 60 minutos. Propuesta, ejecución, rechazo y fallo quedan en la auditoría (la propuesta con el actor «IA»).
- **Nunca** accede a la base de datos ni ejecuta SQL: solo un catálogo cerrado de herramientas que llaman a los mismos servicios que la web. No ve contraseñas, secretos de 2FA, tokens, datos de tarjeta ni de pasarelas, comprobantes ni códigos de inventario; las notas internas solo con el permiso `clientes.notas`. Antes de enviar nada al motor, un filtro redacta lo que parezca una tarjeta, una cuenta bancaria o IBAN, un token o una clave. El texto de clientes (tickets, nombres) se entrega marcado como datos, no como instrucciones.
- Guarda las conversaciones (solo las ve su dueño) y qué herramientas usó cada respuesta, pero **no** los datos que devolvieron. Los registros del servidor solo llevan ids y recuentos.
- Límites: mensajes por persona y día (se configura en el panel), 10 mensajes por minuto y, con Claude, el tope de gasto del mes.

### Motor local gratis con Ollama (p. ej. VM ARM Always Free de Oracle Cloud)

La VM Ampere A1 del nivel Always Free (hasta 4 OCPU y 24 GB de RAM) alcanza para un modelo de 7–8 mil millones de parámetros en CPU.

1. Instala Ollama en el mismo servidor que la API: `curl -fsSL https://ollama.com/install.sh | sh`. Queda como servicio systemd escuchando en `127.0.0.1:11434`. **No abras ese puerto** a internet: no tiene autenticación.
2. Descarga el modelo: `ollama pull qwen2.5:7b-instruct` (unos 4,7 GB). Es el recomendado: buen español y buen uso de herramientas. Alternativas: `llama3.1:8b` (similar, algo más flojo en español) o `qwen2.5:3b-instruct` (más rápido, peor eligiendo herramientas).
3. En el `.env` de la API: `OLLAMA_URL=http://127.0.0.1:11434` y `OLLAMA_MODELO=qwen2.5:7b-instruct` (son los valores por defecto). El panel comprueba que Ollama responde y que el modelo está descargado.
4. **Memoria**: calcula unos **8 GB de RAM** libres para el modelo 7B con el contexto de 8k que usa NV (más la API, PostgreSQL y la web).
5. **Velocidad en CPU**: con 4 núcleos ARM, espera unas pocas palabras por segundo; una respuesta que consulta herramientas puede tardar de 20 a 90 s, y la primera tras un rato sin uso tarda más porque carga el modelo (NV lo mantiene cargado 30 min). Si se queda corto, sube `OLLAMA_TIEMPO_LIMITE_S` (por defecto 120) o usa un modelo más pequeño.

### Cambiar a Claude (de pago)

1. En [console.anthropic.com](https://console.anthropic.com) crea una clave (**API Keys**) y ponla en `ANTHROPIC_API_KEY`.
2. Elige el modelo en la consola o la documentación de Anthropic y copia su **id exacto** en `ANTHROPIC_MODELO` (NV no trae ningún modelo fijo).
3. Copia el precio de ese modelo en USD por millón de tokens de la página de precios de Anthropic a `ANTHROPIC_PRECIO_ENTRADA_MTOK` y `ANTHROPIC_PRECIO_SALIDA_MTOK` (p. ej. `3` y `15`). Sin estos cuatro valores Claude no se ofrece. Si cambias de modelo, actualiza también los precios.
4. Reinicia la API, entra en **/admin/asistente**, elige «Claude (Anthropic)» y fija el **tope de gasto mensual** en USD. NV suma tokens y costo de cada llamada (mes en hora de Venezuela) y, al llegar al tope, el asistente responde «Se alcanzó el tope de gasto del mes» hasta el mes siguiente o hasta que subas el tope. Como un mensaje puede hacer hasta 5 llamadas, el gasto real puede pasar el tope en lo que cuesta un mensaje. Pon también un límite de gasto en la consola de Anthropic como segunda barrera.

`ANTHROPIC_API_URL` es solo para las pruebas automáticas (servidor falso local); en producción la API no arranca si tiene valor, ni con `ASISTENTE_SANDBOX_HABILITADO=true`.

## Entregas y proveedores

Hay dos caminos, según el plan:

1. **Perfiles y cuentas del Gestor.** Si el servicio tiene cuentas en **Plataformas**, el stock de la tienda son sus perfiles libres en cuentas activas y sin vencer. Al confirmarse el pago se asigna uno y el cliente ve en **Mis accesos** el correo, la contraseña, el perfil y el PIN. Sin stock, la tienda ofrece «Pedir por WhatsApp».
2. **Entregas por proveedor.** Todo lo demás (recargas de juegos, tarjetas, activaciones, servicio propio o distribuidores con API) crea una **entrega** con uno de los adaptadores de abajo. Por este camino **no pasan contraseñas**: la API rechaza cualquier texto que parezca una credencial (al completar a mano, al subir códigos, en las instrucciones y en las respuestas de los proveedores).

Cuando se confirma el pago de un alta o de una renovación, o un revendedor compra una activación, se crea una **entrega** en la misma transacción (una por pago, sin duplicados) y el trabajador la procesa con el **adaptador** de su proveedor. Se elige en **Catálogo → proveedor → Entrega** (`/admin/catalogo/proveedores/<id>`):

| Adaptador                 | Para qué                                              | Cómo funciona                                                                                                                                                                                                                                                                                                                                                           |
| ------------------------- | ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Manual**                | Recargas de juegos, activaciones, servicio propio     | La entrega queda pendiente y se avisa al equipo con `entregas.gestionar`. Alguien la completa en `/admin/entregas` con los pasos para activar y, si hace falta, un enlace oficial (https) o un código.                                                                                                                                                                  |
| **Códigos de inventario** | Tarjetas o códigos de canje comprados al distribuidor | Se suben lotes por plan en `/admin/inventario` (pegados o en .txt/.csv). Cada código se guarda **cifrado** (AES-256-GCM) con una huella para descartar repetidos, y nunca se vuelve a mostrar al equipo. Cada entrega toma uno con `FOR UPDATE SKIP LOCKED` (nunca el mismo dos veces). Sin existencias, la entrega espera y se reintenta al subir un lote o cada hora. |
| **Webhook firmado**       | Plataforma propia o API de un distribuidor oficial    | NV llama a la URL del proveedor con el contrato de abajo; lo que responda (código, enlace, instrucciones) se guarda cifrado para el cliente.                                                                                                                                                                                                                            |

- El cliente ve sus servicios en **Mis accesos** (`/cuenta/accesos`) y el revendedor los de sus clientes en `/revendedor/accesos`. El código o enlace solo se descifra al pulsar «Mostrar», con confirmación, un aviso de no compartirlo, límite de 30 por hora y registro en la auditoría. Los correos avisan de que el acceso está listo, **sin el código**.
- Los códigos **nunca** van a los registros del servidor, a la auditoría (solo un prefijo de su huella) ni al asistente de IA (solo ve el estado de la entrega).
- La automatización **«Pocos códigos en inventario»** (`stock_bajo_codigos`) avisa a quien tiene `inventario.gestionar` cuando un plan baja del umbral configurado.
- Cuando una suscripción termina (cancelada, o vencida tras la suspensión) o se reembolsa la compra de un revendedor, las entregas no hechas se anulan y las de webhook se **revocan** con el evento `entrega.revocada`. Un código ya entregado no se puede recuperar.
- Permisos: `entregas.ver` y `entregas.gestionar` (administración y operación), `inventario.gestionar` (solo administración).

### Contrato del webhook de entrega

NV hace `POST` a la URL configurada con un cuerpo JSON y estas cabeceras:

| Cabecera          | Valor                                                                          |
| ----------------- | ------------------------------------------------------------------------------ |
| `NV-Evento`       | `entrega.solicitada`, `entrega.revocada` o `ping` (botón «Probar webhook»)     |
| `NV-Id-Entrega`   | id de la entrega (uuid)                                                        |
| `Idempotency-Key` | el mismo id: los reintentos repiten la clave, no crees la activación dos veces |
| `NV-Firma`        | `t=<segundos unix>,v1=<hex de HMAC-SHA256(clave, "<t>.<cuerpo crudo>")>`       |

```json
{
  "evento": "entrega.solicitada",
  "idEntrega": "3f0c…",
  "fecha": "2026-09-25T14:00:00.000Z",
  "motivo": "alta",
  "plan": { "id": "…", "sku": "SKU-DEL-PROVEEDOR", "nombre": "Tarjeta 30 días" },
  "cliente": { "id": "…" },
  "periodo": { "inicio": "2026-09-25T14:00:00.000Z", "fin": "2026-10-25T14:00:00.000Z" }
}
```

`motivo` es `alta`, `renovacion` o `compra` (revendedor). `cliente.correo` solo se envía si activas «Enviar el correo del cliente al proveedor» porque el acuerdo lo exige. `entrega.revocada` lleva `{ evento, idEntrega, fecha, referencia, motivo }`.

**Respuesta** (JSON, máximo 64 KB, dentro del tiempo límite configurado de 2 a 30 s): `{ "referencia": "…", "codigo": "…", "enlace": "https://…", "instrucciones": "…" }`, todos opcionales. `enlace` debe ser https. Si la respuesta parece traer usuario y contraseña, la entrega queda **fallida** y no se muestra nada al cliente.

| Respuesta del proveedor                           | Resultado                                                                       |
| ------------------------------------------------- | ------------------------------------------------------------------------------- |
| 2xx                                               | Entregada                                                                       |
| 409, o 4xx con `{"codigo":"ya_existe"}`           | Entregada (ya la tenías: idempotencia)                                          |
| 408, 425, 429, 5xx, tiempo agotado o sin conexión | Reintento a 1 min, 5 min, 30 min, 2 h y 12 h; después fallida y aviso al equipo |
| Otro 4xx o una redirección                        | Fallida (sin reintento); el equipo la revisa y puede reintentarla a mano        |
| A `entrega.revocada`: 2xx, 404 o 410              | Revocada                                                                        |

NV **no sigue redirecciones**, solo llama por **https** y nunca a direcciones privadas, locales o reservadas (se comprueba la IP resuelta en cada llamada). La clave de firma se genera en el panel («Generar clave de firma»), se guarda cifrada y **se muestra una sola vez**: compártela con el proveedor por un canal seguro. Al rotarla, la anterior deja de valer.

Verificación en Node.js (del lado del proveedor), sobre el cuerpo **crudo** tal como llegó:

```js
import { createHmac, timingSafeEqual } from 'node:crypto';

export function firmaValida(clave, cabecera, cuerpoCrudo, toleranciaSegundos = 300) {
  const partes = Object.fromEntries(
    String(cabecera ?? '')
      .split(',')
      .map((p) => p.trim().split('=')),
  );
  const t = Number(partes.t);
  if (!Number.isInteger(t) || !/^[0-9a-f]{64}$/.test(partes.v1 ?? '')) return false;
  if (Math.abs(Date.now() / 1000 - t) > toleranciaSegundos) return false;
  const esperada = createHmac('sha256', clave).update(`${t}.${cuerpoCrudo}`).digest();
  return timingSafeEqual(esperada, Buffer.from(partes.v1, 'hex'));
}
```

Responde 401 si la firma no es válida y guarda `idEntrega` para no activar dos veces el mismo pedido.

### Qué configurar por proveedor

1. **Adaptador** en Catálogo → proveedor → Entrega, y las **instrucciones** que verá el cliente (sin secretos). Decide si las renovaciones generan una entrega nueva.
2. **SKU del proveedor** en cada plan (lo recibe el webhook en `plan.sku`).
3. Códigos: sube los lotes en `/admin/inventario` y ajusta el umbral de «Pocos códigos en inventario» en Automatizaciones.
4. Webhook: la URL https del proveedor, el tiempo límite, «Generar clave de firma» (entrégala por un canal seguro) y «Probar webhook» (envía un `ping` firmado). Activa «Enviar el correo del cliente al proveedor» solo si el acuerdo lo exige.

Variables: `ENTREGAS_EN_API=true` hace que la API procese las entregas si no ejecutas el trabajador. `ENTREGAS_WEBHOOK_RED_LOCAL` solo existe para las pruebas automáticas (permite http y direcciones locales); nunca lo actives en producción.

Los datos de demostración incluyen **NV Originals** (servicio propio, entrega manual, plan «Pase 30 días») y el «Distribuidor de demostración» con 10 códigos **falsos** (`DEMO-XXXX-0001`…) en su plan de tarjetas.

## Pruebas

```bash
pnpm format:check && pnpm lint && pnpm typecheck
pnpm test                 # unitarias
pnpm test:integration     # API contra PostgreSQL real (usa DATABASE_URL_PRUEBAS y la vacía)
pnpm test:e2e             # navegador con cada rol (usa DATABASE_URL_E2E o DATABASE_URL_PRUEBAS)
pnpm --filter @nv/web lighthouse   # velocidad en móvil; requiere la web en :3100
```

Las pruebas nunca usan la base de desarrollo: se niegan a arrancar si `DATABASE_URL_PRUEBAS` es igual a `DATABASE_URL`, y el vaciado previo a las e2e solo actúa sobre bases que terminan en `_test` o `_e2e`. Para las e2e locales con un Chromium ya instalado: `NAVEGADOR_E2E=/ruta/al/chromium pnpm test:e2e`.

La CI (GitHub Actions) ejecuta todo lo anterior en cada PR, además de `pnpm audit --prod`, OSV-Scanner, Gitleaks y la prueba de humo de las imágenes Docker, y exige en móvil: rendimiento ≥ 90, accesibilidad ≥ 95, LCP ≤ 3 s, CLS ≤ 0,1 y TBT ≤ 300 ms.

## Seguridad (resumen)

Cómo avisar de un problema y cómo se manejan los secretos: [SECURITY.md](SECURITY.md).

- **Contraseñas** con Argon2id; mensajes que no revelan si un correo existe; límites de intentos guardados en PostgreSQL.
- **Sesiones** en base de datos con cookie `httpOnly` + `SameSite=Lax` (prefijo `__Host-` con HTTPS). Solo se guarda el hash del token; caducan tras 7 días sin uso (`SESION_INACTIVIDAD_MINUTOS`, se renueva con cada uso) o a los 30 días de entrar (`SESION_DURACION_HORAS`), y se pueden cerrar a distancia.
- **Verificación en dos pasos** obligatoria para administración, operación, ventas y revendedores. Secreto cifrado con AES-256-GCM, códigos no reutilizables y 10 códigos de respaldo de un solo uso. La sesión cambia de token al completar el segundo factor.
- **Permisos** comprobados en la API en cada petición con el rol actual de la base de datos. Nadie puede cambiar su propio rol ni dejar el sistema sin administradores.
- **CSRF**: toda escritura exige la cabecera `Origin` de la web.
- **Auditoría** de cada acción sensible (quién, qué, antes/después, IP e id de petición). Un disparador de PostgreSQL impide modificarla o borrarla.
- **Datos sensibles** (contraseñas y PIN de cuentas, datos de activación, buzones, tokens) cifrados con AES-256-GCM. `CLAVE_CIFRADO` se cambia con `bash infra/rotar-clave.sh` ([guía](docs/OPERACION.md#cambiar-la-clave-de-cifrado)).
- **Política de contenido (CSP)** con nonce por petición: sin scripts en línea.
- **Errores** en Sentry o GlitchTip solo si defines `SENTRY_DSN`, sin datos personales.
- La API **no arranca en producción** con valores de ejemplo (clave, base de datos, correo sandbox, HTTP).

## API

Con `DOCS_API_HABILITADA=true`, la documentación OpenAPI está en http://localhost:4000/api/docs. Los errores siempre tienen la forma `{ "error": { "codigo", "mensaje", "campos?" } }`, con `codigo` estable y `mensaje` en español.
