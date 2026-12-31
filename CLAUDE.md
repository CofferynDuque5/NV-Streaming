# NV Streaming: guía para trabajar en el código

Tienda y gestión de perfiles de streaming, recargas de juegos y servicios digitales. Qué hace cada módulo: [README.md](README.md). Todo se escribe **en español**: interfaz, código, comentarios, commits y documentos.

## Reglas del proyecto (obligatorias)

1. **Presupuesto cero.** Solo software libre o planes gratuitos. Nada de servicios de pago obligatorios: lo externo es opcional, se activa con una variable y el sistema funciona sin él.
2. **Sin _skeleton loaders_ ni _lazy loading_ en ninguna pantalla.** Para esperar, solo `IndicadorCarga` o `AroCarga` (`apps/web/src/componentes/ui`), mínimos y con el tema oscuro.
3. **Sin atajos de tipos ni de pruebas:** nada de `as any`, `@ts-ignore`, `eslint-disable` para tapar errores, ni pruebas desactivadas.
4. **No se debilitan las defensas:** Argon2id, AES-256-GCM, 2FA obligatorio para el equipo y revendedores, rutas de la API privadas por defecto, CSP con nonce, auditoría inalterable.
5. **`REVISION_LEGAL_PENDIENTE` sigue en `true`** hasta que la dueña o el dueño confirme la revisión legal. Si cambias el texto de políticas, sube `version` y `vigenteDesde` en `packages/shared/src/politicas.ts`, y que diga lo que el código hace.
6. **Nada de secretos en el repositorio** ni en registros, auditoría, URLs o mensajes de error. Ver [SECURITY.md](SECURITY.md).
7. Las decisiones que tocan dinero, borran datos o escriben a clientes las toma una persona.

## Arquitectura

Monorepo con pnpm y Turborepo, Node.js 22.

| Paquete           | Qué es                                                                                                             |
| ----------------- | ------------------------------------------------------------------------------------------------------------------ |
| `apps/api`        | NestJS + Fastify. Dos procesos con el mismo código: la API (`dist/main.js`) y el trabajador (`dist/trabajador.js`) |
| `apps/web`        | Next.js (App Router). El navegador habla con la API a través de la web, en el mismo dominio                        |
| `packages/db`     | Esquema de Prisma, migraciones y datos de demostración                                                             |
| `packages/shared` | Esquemas de Zod, permisos, tipos y reglas de negocio puras que usan la API y la web                                |
| `infra`           | Producción con Docker Compose, Caddy y copias de seguridad                                                         |

Piezas que conviene conocer antes de tocar:

- **Cola en PostgreSQL** (`automatizaciones/`): los avisos y trabajos se encolan **en la misma transacción** que el cambio que los origina. No hay Redis.
- **Cuentas y perfiles**: `cuentas/` separa inventario (`cuentas.service`), asignación (`asignacion-perfiles.service`) y reposición (`reposicion-perfiles.service`). `suscripciones/` separa ciclo de vida, contratación y cortes.
- **Robot** (`robot/`): el servidor **no entra a ninguna plataforma**. Guarda tareas y se las da a una PC con NV ACCESS. Si cambias `/robot-pc` o `robot-plataformas.ts`, actualiza [docs/CONTRATO-NV-ACCESS.md](docs/CONTRATO-NV-ACCESS.md) y no rompas los programas ya instalados: solo campos nuevos opcionales.
- **Adaptadores**: pagos (`pagos-en-linea/`), entregas (`entregas/adaptadores/`), IA (`asistente/`), archivos (`almacen/`) , WhatsApp (`avisos/whatsapp.ts`) y Telegram (`avisos/telegram-api.ts`). Un proveedor nuevo es otra implementación, no un `if` en el núcleo.

## Convenciones

- **API**: toda ruta exige sesión salvo que lleve `@Publica()`. Declara el permiso con `@RequierePermiso(...)`. Los cuerpos y parámetros se validan con un esquema de Zod de `@nv/shared`.
- **Errores**: `ErrorApp(estado, 'CODIGO_ESTABLE', 'Mensaje en español.')`. La web muestra el mensaje y decide con el código.
- **Dinero**: `Decimal`, nunca `number`. Los precios se fijan en USD y se convierten con la tasa del panel.
- **Fechas**: el día de negocio es el de Venezuela (UTC−4). Cuidado al comparar con `now()`: varias columnas guardan milisegundos, no microsegundos.
- **Cifrado**: cada dato usa su propio contexto (id de la fila). Una columna cifrada nueva se añade también a `TABLAS_CIFRADAS`, o la rotación de clave la dejaría ilegible.
- **Auditoría**: cada acción sensible se registra, sin claves, PIN ni códigos.
- **Web**: componentes de `componentes/ui` antes que HTML suelto. Un botón principal por pantalla, etiquetas de una línea, validación en vivo. Si una pantalla pasa de unas 600 líneas, divídela por flujo y saca el estado a un hook.
- **Migraciones**: solo hacia adelante y compatibles con la versión anterior. Nunca edites una ya publicada.
- **Comentarios**: explican el porqué o una regla del negocio, no lo que ya dice el código.

## Comandos

```bash
pnpm install --frozen-lockfile
docker compose up -d                 # PostgreSQL y Mailpit
pnpm build                           # antes de lint y typecheck: generan tipos de los paquetes
pnpm format:check && pnpm lint && pnpm typecheck
pnpm test                            # unitarias
pnpm test:integration                # PostgreSQL real; vacía DATABASE_URL_PRUEBAS
pnpm test:e2e                        # navegador; DATABASE_URL_E2E (debe terminar en _test o _e2e)
pnpm audit --prod
```

Una sola prueba: `cd apps/api && npx vitest run --project integracion <archivo>` o `cd apps/web && npx playwright test e2e/<archivo>.spec.ts`.

Al hacer commit, Husky pasa ESLint y Prettier por los archivos cambiados.

## Antes de dar algo por terminado

- [ ] Formato, lint, tipos, compilación y pruebas pasan; la CI también.
- [ ] Lo nuevo tiene prueba. Si toca permisos, hay una de quien **no** puede.
- [ ] `git status --ignored` no esconde archivos de código que falten en el commit.
- [ ] Variables nuevas: opcionales, en `.env.example` y validadas en `config/entorno.ts`. Si las usa la web, también en `docker-compose.prod.yml` (la API ya lee `.env.produccion` entero).
- [ ] La documentación y las políticas siguen diciendo la verdad.
