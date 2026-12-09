import type { Permiso } from '@nv/shared';

/** Qué contador de pendientes lleva un elemento del menú de la cuenta. */
export type ContadorCuenta =
  'accesos' | 'facturas' | 'soporte' | 'renovaciones' | 'saldo' | ModuloEquipo;
export type IconoCuenta =
  | ModuloEquipo
  | 'centro'
  | 'servicios'
  | 'accesos'
  | 'facturas'
  | 'billetera'
  | 'carrito'
  | 'soporte'
  | 'metodos'
  | 'perfil'
  | 'revendedor'
  | 'vender'
  | 'renovaciones'
  | 'cobros'
  | 'clientes';

export interface ElementoCuenta {
  etiqueta: string;
  href: string;
  icono: IconoCuenta;
  contador?: ContadorCuenta;
  /** Solo para quien no tiene revendedor: el cliente de un revendedor no lo usa. */
  soloDirecto?: boolean;
  permiso?: Permiso;
}

/** Menú de la cuenta del cliente: lo de todos los días arriba y la cuenta abajo. */
const CUENTA: ElementoCuenta[][] = [
  [
    { etiqueta: 'Mis servicios', href: '/cuenta', icono: 'servicios' },
    { etiqueta: 'Mis accesos', href: '/cuenta/accesos', icono: 'accesos', contador: 'accesos' },
    {
      etiqueta: 'Facturas y pagos',
      href: '/cuenta/facturas',
      icono: 'facturas',
      contador: 'facturas',
    },
    { etiqueta: 'Billetera', href: '/cuenta/billetera', icono: 'billetera' },
    { etiqueta: 'Carrito y pedidos', href: '/cuenta/carrito', icono: 'carrito' },
    { etiqueta: 'Soporte', href: '/cuenta/soporte', icono: 'soporte', contador: 'soporte' },
  ],
  [
    {
      etiqueta: 'Métodos guardados',
      href: '/cuenta/metodos-pago',
      icono: 'metodos',
      soloDirecto: true,
    },
    { etiqueta: 'Perfil y seguridad', href: '/ajustes', icono: 'perfil' },
    {
      etiqueta: 'Ser revendedor',
      href: '/cuenta/revendedor',
      icono: 'revendedor',
      soloDirecto: true,
      permiso: 'revendedor.solicitar',
    },
  ],
];

/**
 * Menú del panel del revendedor (mismo diseño que la cuenta del cliente): el
 * resumen, lo de vender, el dinero, las entregas y, aparte, el perfil.
 */
export const MENU_REVENDEDOR: ElementoCuenta[][] = [
  [{ etiqueta: 'Resumen', href: '/revendedor', icono: 'servicios' }],
  [
    { etiqueta: 'Nueva venta', href: '/revendedor/catalogo', icono: 'vender' },
    {
      etiqueta: 'Renovaciones',
      href: '/revendedor/renovaciones',
      icono: 'renovaciones',
      contador: 'renovaciones',
    },
    { etiqueta: 'Cobros', href: '/revendedor/cobros', icono: 'cobros' },
    { etiqueta: 'Clientes', href: '/revendedor/clientes', icono: 'clientes' },
  ],
  [
    { etiqueta: 'Ventas', href: '/revendedor/ventas', icono: 'carrito' },
    {
      etiqueta: 'Saldo y recargas',
      href: '/revendedor/saldo',
      icono: 'billetera',
      contador: 'saldo',
    },
  ],
  [
    {
      etiqueta: 'Accesos de clientes',
      href: '/revendedor/accesos',
      icono: 'accesos',
      contador: 'accesos',
    },
  ],
  [
    { etiqueta: 'Soporte', href: '/revendedor/soporte', icono: 'soporte' },
    { etiqueta: 'Perfil y seguridad', href: '/ajustes', icono: 'perfil' },
  ],
];
/** Rótulo de cada grupo del menú del revendedor (en escritorio); sin rótulo, una línea. */
export const TITULOS_MENU_REVENDEDOR = [null, 'Vender', 'Dinero', 'Entregas', null];

/**
 * Grupos del menú de la cuenta del cliente. El cliente de un revendedor tiene
 * billetera y carrito como todos, pero no métodos guardados ni «Ser revendedor».
 */
export function navegacionCuenta(
  permisos: readonly Permiso[],
  directo: boolean,
): ElementoCuenta[][] {
  return CUENTA.map((grupo) =>
    grupo.filter(
      (e) => (!e.soloDirecto || directo) && (!e.permiso || permisos.includes(e.permiso)),
    ),
  );
}

/* ───────────────────────── equipo ───────────────────────── */

export type ModuloEquipo =
  | 'cobros'
  | 'caja'
  | 'soporte'
  | 'entregas'
  | 'revendedores'
  | 'asistente'
  | 'clientes'
  | 'suscripciones'
  | 'cupones'
  | 'catalogo'
  | 'inventario'
  | 'existencias'
  | 'cuentas'
  | 'codigos'
  | 'balance'
  | 'finanzas'
  | 'pasarelas'
  | 'sitio'
  | 'equipo'
  | 'automatizaciones'
  | 'auditoria'
  | 'notas'
  | 'papelera'
  | 'vencimientos'
  | 'cortes'
  | 'devoluciones'
  | 'por-pagar'
  | 'caidas'
  | 'spotify'
  | 'disney'
  | 'prime'
  | 'netflix'
  | 'max'
  | 'paramount'
  | 'crunchyroll'
  | 'vix'
  | 'youtube'
  | 'apple'
  | 'spotify-robot';

export type GrupoEquipo = 'atender' | 'ventas' | 'tienda' | 'sistema';

export const GRUPOS_EQUIPO: [GrupoEquipo, string][] = [
  ['atender', 'Atender'],
  ['ventas', 'Clientes y ventas'],
  ['tienda', 'Tienda'],
  ['sistema', 'Sistema'],
];

export interface ModuloInfo {
  clave: ModuloEquipo;
  grupo: GrupoEquipo;
  nombre: string;
  descripcion: string;
  /** Color de su orbe. */
  color: string;
  href: string;
  /** Permiso con el que se abre (la API lo vuelve a comprobar). */
  permiso: Permiso;
  /**
   * Va como pestaña dentro de otra sección: no sale en el menú ni en el centro,
   * pero sí en el buscador (con el nombre de la sección de la que forma parte).
   */
  dentroDe?: ModuloEquipo;
}

/** Módulos del equipo, en el orden del menú y de la cuadrícula del centro. */
export const MODULOS_EQUIPO: ModuloInfo[] = [
  {
    clave: 'cobros',
    grupo: 'atender',
    nombre: 'Cobros',
    descripcion: 'Pagos por conciliar, recargas de billetera, facturas y cobros automáticos',
    color: '#4f8dff',
    href: '/admin/cobros',
    permiso: 'facturas.ver',
  },
  {
    clave: 'caja',
    grupo: 'atender',
    nombre: 'Caja diaria',
    descripcion: 'Lo cobrado hoy por método y moneda, y el cierre de caja',
    color: '#10b981',
    href: '/admin/caja',
    permiso: 'caja.ver',
  },
  {
    clave: 'soporte',
    grupo: 'atender',
    nombre: 'Soporte',
    descripcion: 'Solicitudes de clientes con su plazo de respuesta',
    color: '#22d3ee',
    href: '/admin/soporte',
    permiso: 'tickets.ver',
  },
  {
    clave: 'entregas',
    grupo: 'atender',
    nombre: 'Entregas',
    descripcion: 'Activaciones en curso, pendientes y fallidas',
    color: '#22c55e',
    href: '/admin/entregas',
    permiso: 'entregas.ver',
  },
  {
    clave: 'revendedores',
    grupo: 'atender',
    nombre: 'Revendedores',
    descripcion: 'Solicitudes, niveles, precios mayoristas y recargas',
    color: '#a855f7',
    href: '/admin/revendedores',
    permiso: 'revendedores.ver',
  },
  {
    // La sección «Gestión automática» (clave histórica 'spotify'): su primera pestaña es Disney+.
    // Las tareas las hace el robot de la PC (NV ACCESS); Spotify ya no va aquí.
    clave: 'spotify',
    grupo: 'atender',
    nombre: 'Gestión automática',
    descripcion:
      'El robot de tu PC (NV ACCESS) revisa y cambia tus cuentas: vencimiento, contraseña, dispositivos, perfiles y PIN',
    color: '#3b82f6',
    href: '/admin/gestion-automatica/disney',
    permiso: 'cuentas.ver',
  },
  {
    clave: 'prime',
    grupo: 'atender',
    nombre: 'Gestión automática de Prime Video',
    descripcion: 'Revisar cuentas, cambiar contraseña, sacar dispositivos, perfiles y PIN',
    color: '#00a8e1',
    href: '/admin/gestion-automatica/prime',
    permiso: 'cuentas.ver',
    dentroDe: 'spotify',
  },
  {
    clave: 'netflix',
    grupo: 'atender',
    nombre: 'Gestión automática de Netflix',
    descripcion: 'Revisar cuentas, cambiar contraseña, sacar dispositivos, perfiles y PIN',
    color: '#e50914',
    href: '/admin/gestion-automatica/netflix',
    permiso: 'cuentas.ver',
    dentroDe: 'spotify',
  },
  {
    clave: 'max',
    grupo: 'atender',
    nombre: 'Gestión automática de HBO Max',
    descripcion: 'Revisar cuentas, cambiar contraseña, sacar dispositivos, perfiles y PIN',
    color: '#7b2ff7',
    href: '/admin/gestion-automatica/max',
    permiso: 'cuentas.ver',
    dentroDe: 'spotify',
  },
  {
    clave: 'paramount',
    grupo: 'atender',
    nombre: 'Gestión automática de Paramount+',
    descripcion: 'Revisar cuentas, cambiar contraseña, sacar dispositivos, perfiles y PIN',
    color: '#0064ff',
    href: '/admin/gestion-automatica/paramount',
    permiso: 'cuentas.ver',
    dentroDe: 'spotify',
  },
  {
    clave: 'crunchyroll',
    grupo: 'atender',
    nombre: 'Gestión automática de Crunchyroll',
    descripcion: 'Revisar cuentas, cambiar contraseña, sacar dispositivos, perfiles y PIN',
    color: '#f47521',
    href: '/admin/gestion-automatica/crunchyroll',
    permiso: 'cuentas.ver',
    dentroDe: 'spotify',
  },
  {
    clave: 'vix',
    grupo: 'atender',
    nombre: 'Gestión automática de ViX',
    descripcion: 'Revisar cuentas, cambiar contraseña, sacar dispositivos, perfiles y PIN',
    color: '#ff6b00',
    href: '/admin/gestion-automatica/vix',
    permiso: 'cuentas.ver',
    dentroDe: 'spotify',
  },
  {
    clave: 'youtube',
    grupo: 'atender',
    nombre: 'Gestión automática de YouTube Premium',
    descripcion: 'Revisar cuentas, cambiar contraseña, sacar dispositivos, perfiles y PIN',
    color: '#ff0000',
    href: '/admin/gestion-automatica/youtube',
    permiso: 'cuentas.ver',
    dentroDe: 'spotify',
  },
  {
    clave: 'apple',
    grupo: 'atender',
    nombre: 'Gestión automática de Apple TV+',
    descripcion: 'Revisar cuentas, cambiar contraseña, sacar dispositivos, perfiles y PIN',
    color: '#a1a1aa',
    href: '/admin/gestion-automatica/apple',
    permiso: 'cuentas.ver',
    dentroDe: 'spotify',
  },
  {
    clave: 'spotify-robot',
    grupo: 'atender',
    nombre: 'Gestión automática de Spotify',
    descripcion: 'Revisar cuentas: plan, vencimiento y miembros del plan',
    color: '#1db954',
    href: '/admin/gestion-automatica/spotify',
    permiso: 'cuentas.ver',
    dentroDe: 'spotify',
  },
  {
    clave: 'asistente',
    grupo: 'atender',
    nombre: 'Asistente',
    descripcion: 'Pregúntale al sistema y confirma lo que propone',
    color: '#d946ef',
    href: '/admin/asistente',
    permiso: 'asistente.usar',
  },
  {
    clave: 'clientes',
    grupo: 'ventas',
    nombre: 'Clientes',
    descripcion: 'Fichas, notas, billetera y acceso al panel',
    color: '#4f8dff',
    href: '/admin/clientes',
    permiso: 'clientes.ver',
  },
  {
    clave: 'notas',
    grupo: 'ventas',
    nombre: 'Notas y tareas',
    descripcion: 'Entregar, renovar, fiados y tareas delegadas al equipo, con aviso a una hora',
    color: '#f59e0b',
    href: '/admin/notas',
    permiso: 'clientes.notas',
  },
  {
    clave: 'suscripciones',
    grupo: 'ventas',
    nombre: 'Suscripciones',
    descripcion: 'Renovar, pausar o cancelar; vencimientos, cortes y devoluciones',
    color: '#22d3ee',
    href: '/admin/suscripciones',
    permiso: 'suscripciones.ver',
  },
  {
    clave: 'vencimientos',
    grupo: 'ventas',
    nombre: 'Vencimientos',
    descripcion: 'Los que vencen hoy, mañana y esta semana: cobrar o renovar a tiempo',
    color: '#f43f5e',
    href: '/admin/suscripciones/vencimientos',
    permiso: 'suscripciones.ver',
    dentroDe: 'suscripciones',
  },
  {
    clave: 'cortes',
    grupo: 'ventas',
    nombre: 'Cortes',
    descripcion: 'Vencidos que siguen en un perfil o cupo: renovar, cortar o eliminar',
    color: '#ef4444',
    href: '/admin/suscripciones/cortes',
    permiso: 'suscripciones.ver',
    dentroDe: 'suscripciones',
  },
  {
    clave: 'devoluciones',
    grupo: 'ventas',
    nombre: 'Devoluciones',
    descripcion: 'Calcula cuánto devolver por los días que el cliente no usará',
    color: '#14b8a6',
    href: '/admin/suscripciones/devoluciones',
    permiso: 'suscripciones.ver',
    dentroDe: 'suscripciones',
  },
  {
    clave: 'cupones',
    grupo: 'ventas',
    nombre: 'Cupones',
    descripcion: 'Descuentos con código para la tienda',
    color: '#f59e0b',
    href: '/admin/cupones',
    permiso: 'cupones.ver',
  },
  {
    clave: 'balance',
    grupo: 'ventas',
    nombre: 'Balance',
    descripcion: 'Ventas, costos, por cobrar y lo que debes a los proveedores',
    color: '#10b981',
    href: '/admin/balance',
    permiso: 'balance.ver',
  },
  {
    clave: 'por-pagar',
    grupo: 'ventas',
    nombre: 'Por pagar',
    descripcion: 'Lo que cobran los proveedores de tus cuentas, con botón «Pagado»',
    color: '#eab308',
    href: '/admin/cuentas/por-pagar',
    permiso: 'cuentas.ver',
    dentroDe: 'balance',
  },
  {
    clave: 'catalogo',
    grupo: 'tienda',
    nombre: 'Catálogo',
    descripcion: 'Proveedores, servicios, planes y precios',
    color: '#4f8dff',
    href: '/admin/catalogo',
    permiso: 'catalogo.ver',
  },
  {
    clave: 'existencias',
    grupo: 'tienda',
    nombre: 'Plataformas',
    descripcion:
      'Cada plataforma con sus cuentas completas e individuales, sus clientes y los perfiles libres',
    color: '#14b8a6',
    href: '/admin/plataformas',
    permiso: 'cuentas.ver',
  },
  {
    clave: 'cuentas',
    grupo: 'tienda',
    nombre: 'Todas las cuentas',
    descripcion:
      'Lista de todas las cuentas: agregar, importar, correos, claves y pagos al proveedor',
    color: '#a855f7',
    href: '/admin/cuentas',
    permiso: 'cuentas.ver',
    dentroDe: 'existencias',
  },
  {
    clave: 'caidas',
    grupo: 'tienda',
    nombre: 'Caídas y reposición',
    descripcion: 'Clientes de cuentas caídas para pasarlos a otra cuenta, e historial de caídas',
    color: '#ef4444',
    href: '/admin/cuentas/reposicion',
    permiso: 'cuentas.ver',
    dentroDe: 'existencias',
  },
  {
    clave: 'codigos',
    grupo: 'tienda',
    nombre: 'Códigos por correo',
    descripcion:
      'Buzones donde llegan los códigos de Netflix, Disney+… y el último código de cada cuenta',
    color: '#f43f5e',
    href: '/admin/codigos',
    permiso: 'codigos.consultar',
  },
  {
    clave: 'inventario',
    grupo: 'tienda',
    nombre: 'Tarjetas y códigos para vender',
    descripcion: 'Códigos, tarjetas y activaciones disponibles por plan',
    color: '#22c55e',
    href: '/admin/inventario/codigos',
    permiso: 'inventario.gestionar',
  },
  {
    clave: 'finanzas',
    grupo: 'tienda',
    nombre: 'Monedas y cobro',
    descripcion: 'Tasas del día, métodos de pago y pagos en línea (PayPal, Mercado Pago)',
    color: '#f59e0b',
    href: '/admin/finanzas',
    permiso: 'finanzas.configurar',
  },
  {
    clave: 'pasarelas',
    grupo: 'tienda',
    nombre: 'Pagos en línea',
    descripcion: 'PayPal, Mercado Pago y sus avisos',
    color: '#22d3ee',
    href: '/admin/pagos-en-linea',
    permiso: 'pasarelas.configurar',
    dentroDe: 'finanzas',
  },
  {
    clave: 'sitio',
    grupo: 'tienda',
    nombre: 'Editor de la tienda',
    descripcion:
      'Páginas, servicios con sus precios y logos, colores y contacto, en un panel aparte',
    color: '#d946ef',
    href: '/editor',
    permiso: 'sitio.editar',
  },
  {
    clave: 'equipo',
    grupo: 'sistema',
    nombre: 'Equipo y usuarios',
    descripcion: 'Cuentas, roles y verificación en dos pasos',
    color: '#a855f7',
    href: '/admin/equipo',
    permiso: 'usuarios.ver',
  },
  {
    clave: 'automatizaciones',
    grupo: 'sistema',
    nombre: 'Automatizaciones',
    descripcion: 'Recordatorios, avisos y tareas programadas',
    color: '#4f8dff',
    href: '/admin/automatizaciones',
    permiso: 'automatizaciones.ver',
  },
  {
    clave: 'auditoria',
    grupo: 'sistema',
    nombre: 'Auditoría',
    descripcion: 'Quién cambió qué y cuándo',
    color: '#94a3b8',
    href: '/admin/auditoria',
    permiso: 'auditoria.ver',
  },
  {
    clave: 'papelera',
    grupo: 'sistema',
    nombre: 'Papelera',
    descripcion: 'Clientes archivados, cuentas retiradas y plataformas apagadas, para restaurar',
    color: '#64748b',
    href: '/admin/papelera',
    permiso: 'auditoria.ver',
  },
];

/** Los módulos que el rol puede abrir, con los que van como pestaña dentro de otro. */
export function todosLosModulosDe(permisos: readonly Permiso[]): ModuloInfo[] {
  return MODULOS_EQUIPO.filter((m) => permisos.includes(m.permiso));
}

/** Las secciones del menú y del centro que el rol puede abrir (sin las que son pestañas). */
export function modulosDe(permisos: readonly Permiso[]): ModuloInfo[] {
  const todos = todosLosModulosDe(permisos);
  // Si el rol no puede abrir la sección madre, la hija sigue en el menú por su cuenta.
  return todos.filter((m) => !m.dentroDe || !todos.some((p) => p.clave === m.dentroDe));
}

/**
 * Pestañas de cada sección que junta varias páginas: la sección y lo que va
 * dentro de ella. Solo las que el rol puede abrir; una sección con una sola
 * pestaña no muestra la barra.
 */
export function pestanasSecciones(
  permisos: readonly Permiso[],
): { etiqueta: string; href: string }[][] {
  const mios = todosLosModulosDe(permisos);
  const extra: Partial<
    Record<ModuloEquipo, { etiqueta: string; href: string; permiso: Permiso }[]>
  > = {
    existencias: [
      { etiqueta: 'Entrega web', href: '/admin/cuentas/entrega-web', permiso: 'cuentas.ver' },
      { etiqueta: 'Sin anotar', href: '/admin/cuentas/sin-anotar', permiso: 'cuentas.ver' },
    ],
  };
  const nombreCorto: Partial<Record<ModuloEquipo, string>> = {
    existencias: 'Plataformas',
    cuentas: 'Todas las cuentas',
    caidas: 'Caídas y reposición',
    'por-pagar': 'Por pagar',
    pasarelas: 'Pagos en línea',
    finanzas: 'Monedas y métodos',
    spotify: 'Disney+',
    prime: 'Prime Video',
    netflix: 'Netflix',
    max: 'HBO Max',
    paramount: 'Paramount+',
    crunchyroll: 'Crunchyroll',
    vix: 'ViX',
    youtube: 'YouTube',
    apple: 'Apple TV+',
  };
  return mios
    .filter((m) => !m.dentroDe)
    .map((padre) => [
      { etiqueta: nombreCorto[padre.clave] ?? padre.nombre, href: padre.href },
      ...mios
        .filter((m) => m.dentroDe === padre.clave)
        .map((m) => ({ etiqueta: nombreCorto[m.clave] ?? m.nombre, href: m.href })),
      ...(extra[padre.clave] ?? [])
        .filter((e) => permisos.includes(e.permiso))
        .map(({ etiqueta, href }) => ({ etiqueta, href })),
    ])
    .filter((g) => g.length > 1);
}

/**
 * Menú del equipo: el centro, los módulos de su rol por grupo (con su rótulo)
 * y, aparte, el perfil. Los grupos sin módulos para el rol no se muestran.
 */
export function menuEquipo(permisos: readonly Permiso[]): {
  grupos: ElementoCuenta[][];
  titulos: (string | null)[];
} {
  const mios = modulosDe(permisos);
  const grupos = GRUPOS_EQUIPO.map(([g, t]) => ({
    titulo: t,
    elementos: mios
      .filter((m) => m.grupo === g)
      .map((m): ElementoCuenta => ({
        etiqueta: m.nombre,
        href: m.href,
        icono: m.clave,
        contador: m.clave,
      })),
  })).filter((g) => g.elementos.length > 0);
  return {
    grupos: [
      [{ etiqueta: 'Centro de módulos', href: '/admin', icono: 'centro' }],
      ...grupos.map((g) => g.elementos),
      [{ etiqueta: 'Perfil y seguridad', href: '/ajustes', icono: 'perfil' }],
    ],
    titulos: [null, ...grupos.map((g) => g.titulo), null],
  };
}

/** Páginas de dentro de los módulos que también se encuentran en el buscador. */
const PAGINAS_BUSCADOR: (DestinoBuscadorBase & { permiso: Permiso })[] = [
  {
    etiqueta: 'Leer pedidos pegados',
    href: '/admin/suscripciones/leer',
    icono: 'suscripciones',
    detalle: 'Suscripciones',
    claves: 'whatsapp texto pedido rapido',
    permiso: 'suscripciones.crear',
  },
  {
    etiqueta: 'Historial de caídas',
    href: '/admin/cuentas/caidas',
    icono: 'cuentas',
    detalle: 'Caídas y reposición',
    claves: 'caida caidas reporte proveedor horas',
    permiso: 'cuentas.ver',
  },
  {
    etiqueta: 'Entrega web: qué se entrega ahora',
    href: '/admin/cuentas/entrega-web',
    icono: 'cuentas',
    detalle: 'Plataformas',
    claves: 'apto aptos revisar stock siguiente entregar web vender',
    permiso: 'cuentas.ver',
  },
  {
    etiqueta: 'Cuentas sin anotar',
    href: '/admin/cuentas/sin-anotar',
    icono: 'cuentas',
    detalle: 'Plataformas',
    claves: 'espera liberacion geobloqueo anotar',
    permiso: 'cuentas.ver',
  },
  {
    etiqueta: 'Importar o verificar cuentas (TXT/CSV)',
    href: '/admin/cuentas/importar',
    icono: 'cuentas',
    detalle: 'Plataformas',
    claves: 'csv txt verificar comparar',
    permiso: 'cuentas.ver',
  },
  {
    etiqueta: 'Importar desde el Gestor',
    href: '/admin/cuentas/gestor',
    icono: 'cuentas',
    detalle: 'Plataformas',
    claves: 'gestor json migrar',
    permiso: 'cuentas.ver',
  },
  {
    etiqueta: 'Licencia del panel',
    href: '/admin/licencia',
    icono: 'equipo',
    detalle: 'Sistema',
    claves: 'plan prueba',
    permiso: 'usuarios.ver',
  },
];

interface DestinoBuscadorBase {
  etiqueta: string;
  href: string;
  icono: IconoCuenta;
  detalle: string;
  claves?: string;
}

/** Todo lo que la persona puede abrir desde el buscador del panel (Ctrl K). */
export function destinosBuscador(permisos: readonly Permiso[]): DestinoBuscadorBase[] {
  const nombres = Object.fromEntries(GRUPOS_EQUIPO);
  return [
    { etiqueta: 'Centro de módulos', href: '/admin', icono: 'centro', detalle: 'Inicio' },
    ...todosLosModulosDe(permisos).map((m) => ({
      etiqueta: m.nombre,
      href: m.href,
      icono: m.clave,
      detalle: m.dentroDe
        ? (MODULOS_EQUIPO.find((p) => p.clave === m.dentroDe)?.nombre ?? '')
        : (nombres[m.grupo] ?? ''),
      claves: m.descripcion,
    })),
    ...PAGINAS_BUSCADOR.filter((p) => permisos.includes(p.permiso)).map((p) => ({
      etiqueta: p.etiqueta,
      href: p.href,
      icono: p.icono,
      detalle: p.detalle,
      ...(p.claves ? { claves: p.claves } : {}),
    })),
    { etiqueta: 'Perfil y seguridad', href: '/ajustes', icono: 'perfil', detalle: 'Tu cuenta' },
  ];
}
