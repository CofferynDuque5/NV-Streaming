import { Inject, Injectable } from '@nestjs/common';
import type { Prisma, PrismaClient, Usuario } from '@nv/db';
import {
  type ActualizarClienteEntrada,
  type ClienteDetalle,
  type ClienteEntrada,
  type ClienteResumen,
  type FichaSinAcceso,
  limitadoACartera,
  type ListarClientesEntrada,
  type NotaPublica,
  type Pagina,
  type PanelCliente,
  type PerfilClienteEntrada,
  type ResultadoTraerCuentas,
} from '@nv/shared';
import { AuditoriaService } from '../auditoria/auditoria.service.js';
import { TokensService } from '../auth/tokens.service.js';
import { alcanceClientes } from '../comun/alcance.js';
import type { ContextoAuth, InfoCliente } from '../comun/contexto.js';
import { ErrorApp, Errores } from '../comun/errores.js';
import { PRISMA } from '../comun/tokens.js';
import { CorreoService } from '../correo/correo.service.js';
import { Plantillas } from '../correo/plantillas.js';
import { INCLUIR_NOTA, notaPublica } from './notas.service.js';
import { clienteDetalle, clienteResumen, INCLUIR_CLIENTE } from './presentacion.js';

type Tx = Prisma.TransactionClient;

const INCLUIR_DETALLE = {
  ...INCLUIR_CLIENTE,
  contactos: { orderBy: { creadoEn: 'asc' } },
} as const;

export interface ContactoResponsable {
  responsable: string;
  whatsapp: string | null;
  telegram: string | null;
}

/** Cliente que ya existe con el nombre escrito al agregar uno (como en el Gestor). */
export interface CoincidenciaNombre {
  id: string;
  nombre: string;
  responsable: string | null;
  /** Revendedor de su cartera, si tiene. */
  revendedor: string | null;
  whatsapp: string | null;
  telegram: string | null;
  correo: string | null;
  /** Tiene cuenta en la web. */
  registrado: boolean;
  /** Servicios vigentes, para reconocerlo. */
  servicios: string[];
  /** true: el nombre completo es igual; false: solo el primer nombre. */
  exacto: boolean;
}

/** Nombre para comparar: sin tildes, mayúsculas ni espacios de más. */
export const nombreComparable = (t: string) =>
  t
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();

@Injectable()
export class ClientesService {
  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    @Inject(AuditoriaService) private readonly auditoria: AuditoriaService,
    @Inject(TokensService) private readonly tokens: TokensService,
    @Inject(CorreoService) private readonly correo: CorreoService,
  ) {}

  /** Responsables ya usados, para autocompletar (como en el Gestor). */
  async responsables(auth: ContextoAuth): Promise<string[]> {
    const filas = await this.prisma.cliente.groupBy({
      by: ['responsable'],
      where: { AND: [alcanceClientes(auth), { responsable: { not: null } }] },
      _count: { _all: true },
      orderBy: { _count: { responsable: 'desc' } },
      take: 200,
    });
    return filas.map((f) => f.responsable).filter((r): r is string => Boolean(r));
  }

  /**
   * Como en el Gestor: al escribir el responsable se llena solo su número. Por
   * cada responsable, el WhatsApp y el Telegram que más se repiten entre sus
   * clientes (el revendedor suele poner el suyo).
   */
  async contactosResponsables(auth: ContextoAuth): Promise<ContactoResponsable[]> {
    const filas = await this.prisma.cliente.findMany({
      where: { AND: [alcanceClientes(auth), { responsable: { not: null } }] },
      select: {
        responsable: true,
        contactos: {
          where: { tipo: { in: ['whatsapp', 'telefono', 'telegram'] } },
          select: { tipo: true, valor: true },
        },
      },
      take: 20_000,
    });
    type Cuenta = { nombre: string; whatsapp: Map<string, number>; telegram: Map<string, number> };
    const por = new Map<string, Cuenta>();
    const sumar = (m: Map<string, number>, v: string) => m.set(v, (m.get(v) ?? 0) + 1);
    for (const f of filas) {
      const nombre = f.responsable!.trim();
      if (!nombre) continue;
      const clave = nombre.toLowerCase();
      const c = por.get(clave) ?? { nombre, whatsapp: new Map(), telegram: new Map() };
      por.set(clave, c);
      for (const x of f.contactos) {
        if (x.tipo === 'telegram') sumar(c.telegram, x.valor);
        else sumar(c.whatsapp, x.valor);
      }
    }
    const masUsado = (m: Map<string, number>) =>
      [...m.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
    return [...por.values()]
      .map((c) => ({
        responsable: c.nombre,
        whatsapp: masUsado(c.whatsapp),
        telegram: masUsado(c.telegram),
      }))
      .filter((c) => c.whatsapp || c.telegram);
  }

  /**
   * Como en el Gestor, al escribir el nombre de un cliente nuevo: los clientes que ya
   * existen con ese nombre (sin importar mayúsculas ni tildes), con su responsable y su
   * contacto. Si se escribe solo un nombre, también los que empiezan con él.
   */
  async coincidenciasNombre(auth: ContextoAuth, nombre: string): Promise<CoincidenciaNombre[]> {
    const buscado = nombreComparable(nombre);
    if (buscado.length < 2) return [];
    const primero = buscado.split(' ')[0]!;
    // Candidatos sin importar mayúsculas ni tildes: los que empiezan con el primer nombre.
    const candidatos = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT id::text AS id FROM clientes
      WHERE estado::text = 'activo'
        AND translate(lower(nombre), 'áàäâéèëêíìïîóòöôúùüûñ', 'aaaaeeeeiiiioooouuuun') LIKE ${`${primero.replace(/[\\%_]/g, '\\$&')}%`}
      ORDER BY (regexp_replace(translate(lower(nombre), 'áàäâéèëêíìïîóòöôúùüûñ', 'aaaaeeeeiiiioooouuuun'), '\\s+', ' ', 'g') = ${buscado}) DESC,
        creado_en ASC
      LIMIT 200`;
    if (candidatos.length === 0) return [];
    const filas = await this.prisma.cliente.findMany({
      where: {
        AND: [alcanceClientes(auth), { id: { in: candidatos.map((c) => c.id) } }],
      },
      select: {
        id: true,
        nombre: true,
        correo: true,
        responsable: true,
        usuarioId: true,
        revendedor: { select: { nombreComercial: true } },
        contactos: {
          where: { tipo: { in: ['whatsapp', 'telefono', 'telegram'] } },
          select: { tipo: true, valor: true },
          orderBy: { creadoEn: 'asc' },
        },
        suscripciones: {
          where: { estado: { in: ['activa', 'en_gracia', 'pausada'] } },
          select: { plan: { select: { servicio: { select: { nombre: true } } } } },
          take: 10,
        },
      },
      orderBy: { creadoEn: 'asc' },
      take: 60,
    });
    const soloNombre = !buscado.includes(' ');
    return filas
      .map((c) => {
        const n = nombreComparable(c.nombre);
        const exacto = n === buscado;
        const coincide = exacto || (soloNombre && n.split(' ')[0] === buscado);
        return { c, exacto, coincide };
      })
      .filter((x) => x.coincide)
      .sort((a, b) => Number(b.exacto) - Number(a.exacto))
      .slice(0, 8)
      .map(({ c, exacto }) => ({
        id: c.id,
        nombre: c.nombre,
        responsable: c.responsable,
        revendedor: c.revendedor?.nombreComercial ?? null,
        whatsapp: c.contactos.find((x) => x.tipo !== 'telegram')?.valor ?? null,
        telegram: c.contactos.find((x) => x.tipo === 'telegram')?.valor ?? null,
        correo: c.correo,
        registrado: c.usuarioId !== null,
        servicios: [...new Set(c.suscripciones.map((s) => s.plan.servicio.nombre))],
        exacto,
      }));
  }

  async listar(auth: ContextoAuth, filtro: ListarClientesEntrada): Promise<Pagina<ClienteResumen>> {
    const where: Prisma.ClienteWhereInput = {
      AND: [
        alcanceClientes(auth),
        filtro.estado === 'todos' ? {} : { estado: filtro.estado ?? 'activo' },
        filtro.asignadoAId ? { asignadoAId: filtro.asignadoAId } : {},
        filtro.responsable
          ? { responsable: { equals: filtro.responsable, mode: 'insensitive' } }
          : {},
        filtro.busqueda
          ? {
              OR: [
                { nombre: { contains: filtro.busqueda, mode: 'insensitive' } },
                { correo: { contains: filtro.busqueda.toLowerCase() } },
                { documento: { contains: filtro.busqueda, mode: 'insensitive' } },
                { responsable: { contains: filtro.busqueda, mode: 'insensitive' } },
                { contactos: { some: { valor: { contains: filtro.busqueda } } } },
              ],
            }
          : {},
      ],
    };
    const [total, filas] = await Promise.all([
      this.prisma.cliente.count({ where }),
      this.prisma.cliente.findMany({
        where,
        include: INCLUIR_CLIENTE,
        orderBy: [{ creadoEn: 'desc' }, { id: 'asc' }],
        skip: (filtro.pagina - 1) * filtro.porPagina,
        take: filtro.porPagina,
      }),
    ]);
    return {
      elementos: filas.map(clienteResumen),
      total,
      pagina: filtro.pagina,
      porPagina: filtro.porPagina,
    };
  }

  async obtener(auth: ContextoAuth, id: string): Promise<ClienteDetalle> {
    const c = await this.prisma.cliente.findFirst({
      where: { AND: [{ id }, alcanceClientes(auth)] },
      include: INCLUIR_DETALLE,
    });
    if (!c) throw Errores.noEncontrado('El cliente');
    return clienteDetalle(c);
  }

  /** Comprueba que el cliente existe y está al alcance de quien pide. */
  async exigirAlcance(auth: ContextoAuth, id: string, tx: Tx | PrismaClient = this.prisma) {
    const c = await tx.cliente.findFirst({ where: { AND: [{ id }, alcanceClientes(auth)] } });
    if (!c) throw Errores.noEncontrado('El cliente');
    return c;
  }

  /**
   * Cliente agregado a mano por el equipo: si su responsable, su WhatsApp o su Telegram es el
   * de un revendedor aprobado, pasa a su cartera (él le cobra). Se reconoce por el
   * nombre comercial o el nombre del revendedor, por los clientes que ya están en
   * su cartera con ese responsable o ese número, o por el teléfono de su ficha.
   * Solo si apunta a un único revendedor; si hay dudas queda sin revendedor.
   * Con responsable «Cliente» es venta directa: nunca pasa a un revendedor, aunque el
   * número o el Telegram coincidan.
   */
  private async revendedorDe(
    tx: Tx,
    responsable: string | undefined,
    whatsapp: string | undefined,
    telegram: string | undefined,
  ): Promise<string | null> {
    const nombre = responsable?.trim();
    if (nombre?.toLowerCase() === 'cliente') return null;
    const usuarioTelegram = telegram?.trim().replace(/^@/, '');
    const digitos = (whatsapp ?? '').replace(/\D/g, '');
    const ultimos = digitos.length >= 8 ? digitos.slice(-10) : null;
    if (!nombre && !ultimos && !usuarioTelegram) return null;
    const aprobado = { estado: 'aprobado' } as const;
    const candidatos = new Set<string>();
    if (nombre) {
      const igual = { equals: nombre, mode: 'insensitive' } as const;
      const [porNombre, porCartera] = await Promise.all([
        tx.revendedor.findMany({
          where: { ...aprobado, OR: [{ nombreComercial: igual }, { usuario: { nombre: igual } }] },
          select: { id: true },
        }),
        tx.cliente.findMany({
          where: { responsable: igual, revendedor: aprobado },
          select: { revendedorId: true },
          distinct: ['revendedorId'],
          take: 5,
        }),
      ]);
      for (const r of porNombre) candidatos.add(r.id);
      for (const c of porCartera) if (c.revendedorId) candidatos.add(c.revendedorId);
    }
    if (ultimos) {
      const [conTelefono, porContacto] = await Promise.all([
        tx.revendedor.findMany({
          where: { ...aprobado, telefono: { not: null } },
          select: { id: true, telefono: true },
        }),
        tx.contactoCliente.findMany({
          where: {
            tipo: { in: ['whatsapp', 'telefono'] },
            valor: { endsWith: ultimos },
            cliente: { revendedor: aprobado },
          },
          select: { cliente: { select: { revendedorId: true } } },
          distinct: ['clienteId'],
          take: 50,
        }),
      ]);
      for (const r of conTelefono) {
        if ((r.telefono ?? '').replace(/\D/g, '').slice(-10) === ultimos) candidatos.add(r.id);
      }
      for (const c of porContacto)
        if (c.cliente.revendedorId) candidatos.add(c.cliente.revendedorId);
    }
    if (usuarioTelegram) {
      const porTelegram = await tx.contactoCliente.findMany({
        where: {
          tipo: 'telegram',
          valor: { equals: usuarioTelegram, mode: 'insensitive' },
          cliente: { revendedor: aprobado },
        },
        select: { cliente: { select: { revendedorId: true } } },
        distinct: ['clienteId'],
        take: 50,
      });
      for (const c of porTelegram)
        if (c.cliente.revendedorId) candidatos.add(c.cliente.revendedorId);
    }
    return candidatos.size === 1 ? [...candidatos][0]! : null;
  }

  async crear(
    auth: ContextoAuth,
    entrada: ClienteEntrada,
    cliente: InfoCliente,
  ): Promise<ClienteDetalle> {
    return this.prisma.$transaction((tx) => this.crearEnTx(tx, auth, entrada, cliente));
  }

  /** Crea el cliente dentro de una transacción ya abierta (lo usa también el alta de un perfil). */
  async crearEnTx(
    tx: Tx,
    auth: ContextoAuth,
    entrada: ClienteEntrada,
    cliente: InfoCliente,
  ): Promise<ClienteDetalle> {
    const asignadoAId = limitadoACartera(auth.usuario.rol)
      ? auth.usuario.id
      : (entrada.asignadoAId ?? null);
    if (asignadoAId) await this.exigirVendedor(tx, asignadoAId);
    await this.exigirCorreoLibre(tx, entrada.correo);
    const revendedorId = await this.revendedorDe(
      tx,
      entrada.responsable,
      entrada.whatsapp,
      entrada.telegram,
    );
    const c = await tx.cliente.create({
      data: {
        nombre: entrada.nombre,
        correo: entrada.correo ?? null,
        documento: entrada.documento ?? null,
        pais: entrada.pais ?? null,
        monedaPreferida: entrada.monedaPreferida,
        asignadoAId,
        responsable: entrada.responsable || null,
        revendedorId,
        origen: 'equipo',
        creadoPorId: auth.usuario.id,
        ...(entrada.whatsapp || entrada.telegram
          ? {
              contactos: {
                create: [
                  ...(entrada.whatsapp
                    ? [
                        {
                          tipo: 'whatsapp' as const,
                          valor: entrada.whatsapp,
                          consentimientoEn: entrada.aceptaWhatsapp ? new Date() : null,
                        },
                      ]
                    : []),
                  ...(entrada.telegram
                    ? [{ tipo: 'telegram' as const, valor: entrada.telegram }]
                    : []),
                ],
              },
            }
          : {}),
      },
      include: INCLUIR_DETALLE,
    });
    await this.auditoria.registrar(
      {
        actorId: auth.usuario.id,
        accion: 'cliente.creado',
        entidad: 'cliente',
        entidadId: c.id,
        despues: { nombre: c.nombre, correo: c.correo, asignadoAId, revendedorId },
        cliente,
      },
      tx,
    );
    return clienteDetalle(c);
  }

  async actualizar(
    auth: ContextoAuth,
    id: string,
    entrada: ActualizarClienteEntrada,
    cliente: InfoCliente,
  ): Promise<ClienteDetalle> {
    if (entrada.asignadoAId !== undefined && limitadoACartera(auth.usuario.rol)) {
      throw new ErrorApp(403, 'SIN_PERMISO', 'Solo administración u operación reasignan clientes.');
    }
    let avisarCambio: { anterior: string; nombre: string } | null = null;
    const detalle = await this.prisma.$transaction(async (tx) => {
      const antes = await this.exigirAlcance(auth, id, tx);
      if (entrada.asignadoAId) await this.exigirVendedor(tx, entrada.asignadoAId);
      if (entrada.correo !== undefined && entrada.correo !== antes.correo) {
        if (antes.usuarioId) {
          // Es su correo de acceso: solo administración u operación lo cambia, y no se deja vacío.
          if (limitadoACartera(auth.usuario.rol)) {
            throw new ErrorApp(
              403,
              'SIN_PERMISO',
              'Solo administración u operación cambian el correo con el que entra un cliente.',
            );
          }
          if (!entrada.correo) {
            throw new ErrorApp(
              409,
              'CORREO_DE_ACCESO',
              'Este cliente entra con su correo: no puede quedar vacío.',
              {
                correo: ['Este cliente entra con su correo: no puede quedar vacío.'],
              },
            );
          }
          const otro = await tx.usuario.findUnique({
            where: { correo: entrada.correo },
            select: { id: true },
          });
          if (otro && otro.id !== antes.usuarioId) {
            throw new ErrorApp(409, 'CORREO_EN_USO', 'Ese correo ya tiene una cuenta.', {
              correo: ['Ese correo ya tiene una cuenta.'],
            });
          }
          const previo = await tx.usuario.findUniqueOrThrow({ where: { id: antes.usuarioId } });
          await tx.usuario.update({
            where: { id: antes.usuarioId },
            data: { correo: entrada.correo, correoNuevo: null, correoVerificadoEn: new Date() },
          });
          await this.auditoria.registrar(
            {
              actorId: auth.usuario.id,
              accion: 'usuario.correo_cambiado',
              entidad: 'usuario',
              entidadId: antes.usuarioId,
              antes: { correo: previo.correo },
              despues: { correo: entrada.correo, porEquipo: true },
              cliente,
            },
            tx,
          );
          avisarCambio = { anterior: previo.correo, nombre: previo.nombre };
        }
        if (entrada.correo) await this.exigirCorreoLibre(tx, entrada.correo, id);
      }
      await tx.cliente.update({
        where: { id },
        data: {
          ...(entrada.nombre !== undefined ? { nombre: entrada.nombre } : {}),
          ...(entrada.correo !== undefined ? { correo: entrada.correo } : {}),
          ...(entrada.documento !== undefined ? { documento: entrada.documento } : {}),
          ...(entrada.pais !== undefined ? { pais: entrada.pais } : {}),
          ...(entrada.monedaPreferida !== undefined
            ? { monedaPreferida: entrada.monedaPreferida }
            : {}),
          ...(entrada.asignadoAId !== undefined ? { asignadoAId: entrada.asignadoAId } : {}),
          ...(entrada.responsable !== undefined
            ? { responsable: entrada.responsable || null }
            : {}),
        },
      });
      await this.fijarWhatsapp(tx, id, entrada.whatsapp, entrada.aceptaWhatsapp);
      await this.fijarTelegram(tx, id, entrada.telegram);
      const c = await tx.cliente.findUniqueOrThrow({ where: { id }, include: INCLUIR_DETALLE });
      await this.auditoria.registrar(
        {
          actorId: auth.usuario.id,
          accion: 'cliente.actualizado',
          entidad: 'cliente',
          entidadId: id,
          antes: {
            nombre: antes.nombre,
            correo: antes.correo,
            documento: antes.documento,
            pais: antes.pais,
            monedaPreferida: antes.monedaPreferida,
            asignadoAId: antes.asignadoAId,
          },
          despues: entrada as Prisma.InputJsonObject,
          cliente,
        },
        tx,
      );
      return clienteDetalle(c);
    });
    if (avisarCambio && detalle.correo) {
      const { anterior, nombre } = avisarCambio;
      await this.correo.enviar(
        anterior,
        'correoCambiado',
        Plantillas.correoCambiado(nombre, detalle.correo),
      );
    }
    return detalle;
  }

  async cambiarEstado(
    auth: ContextoAuth,
    id: string,
    archivar: boolean,
    motivo: string,
    cliente: InfoCliente,
  ): Promise<ClienteDetalle> {
    return this.prisma.$transaction(async (tx) => {
      const antes = await this.exigirAlcance(auth, id, tx);
      const estado = archivar ? 'archivado' : 'activo';
      if (antes.estado !== estado) {
        if (archivar) {
          const vivas = await tx.suscripcion.count({
            where: {
              clienteId: id,
              estado: { in: ['pendiente_pago', 'activa', 'en_gracia', 'pausada'] },
            },
          });
          if (vivas > 0) {
            throw new ErrorApp(
              409,
              'CLIENTE_CON_SUSCRIPCIONES',
              'Cancela primero sus suscripciones activas o pendientes.',
            );
          }
        }
        await tx.cliente.update({ where: { id }, data: { estado } });
        await this.auditoria.registrar(
          {
            actorId: auth.usuario.id,
            accion: archivar ? 'cliente.archivado' : 'cliente.reactivado',
            entidad: 'cliente',
            entidadId: id,
            antes: { estado: antes.estado },
            despues: { estado, motivo },
            cliente,
          },
          tx,
        );
      }
      return clienteDetalle(
        await tx.cliente.findUniqueOrThrow({ where: { id }, include: INCLUIR_DETALLE }),
      );
    });
  }

  async notas(auth: ContextoAuth, id: string): Promise<NotaPublica[]> {
    await this.exigirAlcance(auth, id);
    const filas = await this.prisma.notaInterna.findMany({
      where: { clienteId: id },
      orderBy: { creadoEn: 'desc' },
      take: 100,
      include: INCLUIR_NOTA,
    });
    return filas.map(notaPublica);
  }

  async agregarNota(
    auth: ContextoAuth,
    id: string,
    texto: string,
    cliente: InfoCliente,
  ): Promise<NotaPublica> {
    return this.prisma.$transaction(async (tx) => {
      await this.exigirAlcance(auth, id, tx);
      const n = await tx.notaInterna.create({
        data: { clienteId: id, autorId: auth.usuario.id, texto },
        include: INCLUIR_NOTA,
      });
      await this.auditoria.registrar(
        {
          actorId: auth.usuario.id,
          accion: 'cliente.nota_agregada',
          entidad: 'cliente',
          entidadId: id,
          despues: { notaId: n.id },
          cliente,
        },
        tx,
      );
      return notaPublica(n);
    });
  }

  /** Crea la cuenta de acceso del cliente y le envía una invitación a su correo. */
  async invitar(
    auth: ContextoAuth,
    id: string,
    cliente: InfoCliente,
    correoNuevo?: string,
  ): Promise<ClienteDetalle> {
    const { usuario, token } = await this.prisma.$transaction(async (tx) => {
      let c = await this.exigirAlcance(auth, id, tx);
      if (c.usuarioId) {
        throw new ErrorApp(409, 'CLIENTE_CON_ACCESO', 'Este cliente ya tiene acceso a su panel.');
      }
      if (correoNuevo && c.correo && c.correo !== correoNuevo) {
        // No se cambia el correo de la ficha sin querer: se edita en sus Datos.
        throw new ErrorApp(
          409,
          'CLIENTE_OTRO_CORREO',
          `Su ficha ya tiene el correo ${c.correo}. Cámbialo en sus Datos si es otro.`,
          { correo: [`Su ficha tiene ${c.correo}.`] },
        );
      }
      if (correoNuevo && !c.correo) {
        if (await tx.usuario.findUnique({ where: { correo: correoNuevo } })) {
          throw new ErrorApp(409, 'CORREO_EN_USO', 'Ya existe una cuenta con ese correo.');
        }
        c = await tx.cliente.update({ where: { id }, data: { correo: correoNuevo } });
      }
      if (!c.correo) {
        throw new ErrorApp(409, 'CLIENTE_SIN_CORREO', 'Añade primero el correo del cliente.', {
          correo: ['Añade el correo del cliente.'],
        });
      }
      if (await tx.usuario.findUnique({ where: { correo: c.correo } })) {
        throw new ErrorApp(409, 'CORREO_EN_USO', 'Ya existe una cuenta con ese correo.');
      }
      const usuario = await tx.usuario.create({
        data: { correo: c.correo, nombre: c.nombre, rol: 'cliente' },
      });
      await tx.cliente.update({ where: { id }, data: { usuarioId: usuario.id } });
      const token = await this.tokens.emitir(usuario.id, 'invitacion', tx);
      await this.auditoria.registrar(
        {
          actorId: auth.usuario.id,
          accion: 'cliente.invitado',
          entidad: 'cliente',
          entidadId: id,
          despues: { usuarioId: usuario.id, correo: usuario.correo },
          cliente,
        },
        tx,
      );
      return { usuario, token };
    });
    await this.correo.enviar(
      usuario.correo,
      'invitacionCliente',
      Plantillas.invitacionCliente(usuario.nombre, this.correo.urlWeb('/invitacion', { token })),
    );
    return this.obtener(auth, id);
  }

  /**
   * Cliente que se registró solo en la web: fichas que el equipo ya tenía de él sin
   * acceso al panel, buscadas por nombre, correo, WhatsApp o Telegram (sin importar
   * mayúsculas; los números también solo por sus dígitos).
   */
  async buscarFichasSinAcceso(
    auth: ContextoAuth,
    id: string,
    q: string,
  ): Promise<FichaSinAcceso[]> {
    await this.exigirAlcance(auth, id);
    const digitos = q.replace(/\D/g, '');
    const porNumero = new Set<string>();
    if (digitos.length >= 6) {
      const filas = await this.prisma.$queryRaw<{ cliente_id: string }[]>`
        SELECT DISTINCT cliente_id::text AS cliente_id FROM contactos_cliente
        WHERE regexp_replace(valor, '\D', '', 'g') LIKE ${`%${digitos}%`}
        LIMIT 200`;
      for (const f of filas) porNumero.add(f.cliente_id);
    }
    const filas = await this.prisma.cliente.findMany({
      where: {
        AND: [
          alcanceClientes(auth),
          { id: { not: id }, usuarioId: null, estado: 'activo' },
          {
            OR: [
              { nombre: { contains: q, mode: 'insensitive' } },
              { correo: { contains: q, mode: 'insensitive' } },
              {
                contactos: {
                  some: { valor: { contains: q.replace(/^@/, ''), mode: 'insensitive' } },
                },
              },
              ...(porNumero.size ? [{ id: { in: [...porNumero] } }] : []),
            ],
          },
        ],
      },
      select: {
        id: true,
        nombre: true,
        correo: true,
        responsable: true,
        revendedor: { select: { nombreComercial: true } },
        contactos: {
          where: { tipo: { in: ['whatsapp', 'telefono', 'telegram'] } },
          select: { valor: true },
          orderBy: { creadoEn: 'asc' },
          take: 1,
        },
        suscripciones: {
          where: {
            estado: { in: ['activa', 'en_gracia', 'suspendida', 'pausada', 'pendiente_pago'] },
          },
          select: { plan: { select: { servicio: { select: { nombre: true } } } } },
        },
      },
      orderBy: { nombre: 'asc' },
      take: 25,
    });
    return filas.map((c) => ({
      id: c.id,
      nombre: c.nombre,
      correo: c.correo,
      responsable: c.responsable,
      contacto: c.contactos[0]?.valor ?? null,
      revendedor: c.revendedor?.nombreComercial ?? null,
      servicios: [...new Set(c.suscripciones.map((s) => s.plan.servicio.nombre))],
      suscripciones: c.suscripciones.length,
    }));
  }

  /**
   * Le da al cliente registrado las cuentas de la ficha que el equipo ya tenía de él:
   * su acceso al panel pasa a esa ficha (con todas sus suscripciones, facturas y
   * pagos, sin mover ni borrar nada de ellas). Sus contactos, tickets, notas y avisos
   * del registro pasan también, y la ficha vacía del registro queda archivada.
   * Solo si la ficha del registro no tiene compras ni pagos propios.
   */
  /**
   * Desasigna el acceso al panel de esta ficha (si se le asignó por error). La ficha
   * conserva todo; la persona vuelve a su ficha del registro (o a una nueva, vacía)
   * para asignarle la correcta con «Traer sus cuentas».
   */
  async quitarAcceso(
    auth: ContextoAuth,
    id: string,
    cliente: InfoCliente,
  ): Promise<ResultadoTraerCuentas> {
    if (limitadoACartera(auth.usuario.rol)) {
      throw new ErrorApp(
        403,
        'SIN_PERMISO',
        'Solo administración u operación desasignan clientes.',
      );
    }
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM clientes WHERE id = ${id}::uuid FOR UPDATE`;
      const ficha = await this.exigirAlcance(auth, id, tx);
      const usuarioId = ficha.usuarioId;
      if (!usuarioId) {
        throw new ErrorApp(409, 'CLIENTE_SIN_ACCESO', 'Esta ficha no tiene acceso al panel.');
      }
      const usuario = await tx.usuario.findUniqueOrThrow({ where: { id: usuarioId } });
      if (usuario.rol !== 'cliente') {
        throw new ErrorApp(409, 'NO_ES_CLIENTE', 'Ese acceso no es de un cliente.');
      }
      // Si vino de «Traer sus cuentas», vuelve a su ficha del registro.
      const traida = await tx.auditoria.findFirst({
        where: { accion: 'cliente.cuentas_traidas', entidad: 'cliente', entidadId: id },
        orderBy: { fecha: 'desc' },
        select: { antes: true },
      });
      const registroId = (traida?.antes as { fichaRegistro?: string } | null)?.fichaRegistro;
      const registro = registroId
        ? await tx.cliente.findFirst({ where: { id: registroId, usuarioId: null } })
        : null;
      await tx.cliente.update({ where: { id }, data: { usuarioId: null } });
      const destino = registro
        ? await tx.cliente.update({
            where: { id: registro.id },
            data: { usuarioId, estado: 'activo' },
          })
        : await tx.cliente.create({
            data: {
              usuarioId,
              nombre: usuario.nombre,
              correo: usuario.correo,
              origen: 'registro_web',
              creadoPorId: auth.usuario.id,
            },
          });
      await this.auditoria.registrar(
        {
          actorId: auth.usuario.id,
          accion: 'cliente.acceso_quitado',
          entidad: 'cliente',
          entidadId: id,
          antes: { usuarioId },
          despues: { usuarioId: null, pasaA: destino.id },
          cliente,
        },
        tx,
      );
      return { clienteId: destino.id, suscripciones: 0 };
    });
  }

  /**
   * Une otra ficha del mismo cliente (sin acceso al panel) a esta: pasan sus
   * suscripciones, facturas, pagos y demás movimientos, y esa ficha queda
   * archivada. No se borra nada.
   */
  async unirFicha(
    auth: ContextoAuth,
    id: string,
    origenId: string,
    cliente: InfoCliente,
  ): Promise<ResultadoTraerCuentas> {
    if (id === origenId) throw new ErrorApp(409, 'MISMA_FICHA', 'Elige otra ficha.');
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM clientes WHERE id IN (${id}::uuid, ${origenId}::uuid) FOR UPDATE`;
      const destino = await this.exigirAlcance(auth, id, tx);
      const origen = await this.exigirAlcance(auth, origenId, tx);
      if (destino.estado !== 'activo') {
        throw new ErrorApp(409, 'CLIENTE_ARCHIVADO', 'Esta ficha está archivada.');
      }
      if (origen.usuarioId) {
        throw new ErrorApp(
          409,
          'CLIENTE_CON_ACCESO',
          'Esa ficha ya tiene su propio acceso al panel.',
        );
      }
      if (origen.estado !== 'activo') {
        throw new ErrorApp(
          409,
          'CLIENTE_ARCHIVADO',
          'Esa ficha está archivada. Reactívala primero.',
        );
      }
      // Choques que no se pueden unir solos (mismo cupón usado en las dos fichas).
      const cuponesDestino = await tx.canjeCupon.findMany({
        where: { clienteId: id },
        select: { cuponId: true },
      });
      const choqueCupon = await tx.canjeCupon.count({
        where: { clienteId: origenId, cuponId: { in: cuponesDestino.map((c) => c.cuponId) } },
      });
      if (choqueCupon > 0) {
        throw new ErrorApp(
          409,
          'CUPON_EN_LAS_DOS',
          'Las dos fichas usaron el mismo cupón: no se pueden unir solas. Escríbenos para revisarlas.',
        );
      }
      const pedidosDestino = await tx.pedido.findMany({
        where: { clienteId: id, claveIdempotencia: { not: null } },
        select: { claveIdempotencia: true },
      });
      const choquePedido = await tx.pedido.count({
        where: {
          clienteId: origenId,
          claveIdempotencia: {
            in: pedidosDestino.flatMap((p) => (p.claveIdempotencia ? [p.claveIdempotencia] : [])),
          },
        },
      });
      if (choquePedido > 0) {
        throw new ErrorApp(
          409,
          'PEDIDO_EN_LAS_DOS',
          'Las dos fichas tienen el mismo pedido: no se pueden unir solas. Escríbenos para revisarlas.',
        );
      }
      const donde = { clienteId: origenId };
      const a = { clienteId: id };
      const movidas = {
        suscripciones: (await tx.suscripcion.updateMany({ where: donde, data: a })).count,
        facturas: (await tx.factura.updateMany({ where: donde, data: a })).count,
        pagos: (await tx.pago.updateMany({ where: donde, data: a })).count,
        pedidos: (await tx.pedido.updateMany({ where: donde, data: a })).count,
        entregas: (await tx.entrega.updateMany({ where: donde, data: a })).count,
        recargas: (await tx.recargaBilletera.updateMany({ where: donde, data: a })).count,
        movimientos: (await tx.movimientoBilletera.updateMany({ where: donde, data: a })).count,
        comprasRevendedor: (await tx.compraRevendedor.updateMany({ where: donde, data: a })).count,
        intentosPago: (await tx.intentoPago.updateMany({ where: donde, data: a })).count,
        cupones: (await tx.canjeCupon.updateMany({ where: donde, data: a })).count,
        metodosPago: (await tx.metodoPagoAutorizado.updateMany({ where: donde, data: a })).count,
        tickets: (await tx.ticket.updateMany({ where: donde, data: a })).count,
        notas: (await tx.notaInterna.updateMany({ where: donde, data: a })).count,
        notificaciones: (await tx.notificacion.updateMany({ where: donde, data: a })).count,
        conversaciones: (await tx.conversacionWhatsApp.updateMany({ where: donde, data: a })).count,
      };
      // Cada ficha tiene un solo Telegram: si las dos tienen, queda el de la que se conserva.
      if (!(await tx.vinculoTelegram.findUnique({ where: a }))) {
        await tx.vinculoTelegram.updateMany({ where: donde, data: a });
      }
      // Contactos: se copian los que faltan (la ficha vieja conserva los suyos).
      const yaTiene = await tx.contactoCliente.findMany({
        where: { clienteId: id },
        select: { tipo: true, valor: true },
      });
      const clave = (t: string, v: string) => `${t}|${v.trim().toLowerCase()}`;
      const existentes = new Set(yaTiene.map((c) => clave(c.tipo, c.valor)));
      const suyos = await tx.contactoCliente.findMany({ where: donde });
      const copiar = suyos.filter((c) => !existentes.has(clave(c.tipo, c.valor)));
      if (copiar.length) {
        await tx.contactoCliente.createMany({
          data: copiar.map((c) => ({
            clienteId: id,
            tipo: c.tipo,
            valor: c.valor,
            consentimientoEn: c.consentimientoEn,
          })),
          skipDuplicates: true,
        });
      }
      const saldo = destino.saldoUsd.add(origen.saldoUsd);
      const responsable = destino.responsable ?? origen.responsable;
      // «Cliente» = venta directa: nunca pasa a un revendedor.
      const ventaDirecta = responsable?.trim().toLowerCase() === 'cliente';
      // Solo se llenan datos vacíos: no se cambia nada que el equipo ya puso.
      await tx.cliente.update({
        where: { id },
        data: {
          saldoUsd: saldo,
          correo: destino.correo ?? origen.correo,
          documento: destino.documento ?? origen.documento,
          pais: destino.pais ?? origen.pais,
          responsable,
          revendedorId: destino.revendedorId ?? (ventaDirecta ? null : origen.revendedorId),
        },
      });
      await tx.cliente.update({
        where: { id: origenId },
        data: { estado: 'archivado', saldoUsd: 0 },
      });
      await this.auditoria.registrar(
        {
          actorId: auth.usuario.id,
          accion: 'cliente.ficha_unida',
          entidad: 'cliente',
          entidadId: id,
          antes: { saldoUsd: destino.saldoUsd.toString() },
          despues: {
            fichaUnida: origenId,
            saldoUsd: saldo.toString(),
            contactosCopiados: copiar.length,
            ...movidas,
          },
          cliente,
        },
        tx,
      );
      await this.auditoria.registrar(
        {
          actorId: auth.usuario.id,
          accion: 'cliente.archivado',
          entidad: 'cliente',
          entidadId: origenId,
          antes: { estado: origen.estado, saldoUsd: origen.saldoUsd.toString() },
          despues: { estado: 'archivado', saldoUsd: '0', unidaA: id },
          cliente,
        },
        tx,
      );
      const suscripciones = await tx.suscripcion.count({ where: { clienteId: id } });
      return { clienteId: id, suscripciones };
    });
  }

  async traerCuentas(
    auth: ContextoAuth,
    id: string,
    origenId: string,
    cliente: InfoCliente,
  ): Promise<ResultadoTraerCuentas> {
    if (id === origenId) throw new ErrorApp(409, 'MISMA_FICHA', 'Elige otra ficha.');
    return this.prisma.$transaction(async (tx) => {
      // Bloquea las dos fichas para que no cambien mientras tanto.
      await tx.$queryRaw`SELECT id FROM clientes WHERE id IN (${id}::uuid, ${origenId}::uuid) FOR UPDATE`;
      const destino = await this.exigirAlcance(auth, id, tx);
      const origen = await this.exigirAlcance(auth, origenId, tx);
      if (!destino.usuarioId) {
        throw new ErrorApp(
          409,
          'CLIENTE_SIN_ACCESO',
          'Este cliente todavía no tiene acceso a su panel.',
        );
      }
      if (origen.usuarioId) {
        throw new ErrorApp(
          409,
          'CLIENTE_CON_ACCESO',
          'Esa ficha ya tiene su propio acceso al panel.',
        );
      }
      if (origen.estado !== 'activo') {
        throw new ErrorApp(
          409,
          'CLIENTE_ARCHIVADO',
          'Esa ficha está archivada. Reactívala primero.',
        );
      }
      const donde = { clienteId: id };
      const usos = await Promise.all([
        tx.suscripcion.count({ where: donde }),
        tx.factura.count({ where: donde }),
        tx.pago.count({ where: donde }),
        tx.pedido.count({ where: donde }),
        tx.entrega.count({ where: donde }),
        tx.recargaBilletera.count({ where: donde }),
        tx.movimientoBilletera.count({ where: donde }),
        tx.compraRevendedor.count({ where: donde }),
        tx.intentoPago.count({ where: donde }),
        tx.canjeCupon.count({ where: donde }),
        tx.metodoPagoAutorizado.count({ where: donde }),
      ]);
      if (usos.some((n) => n > 0) || !destino.saldoUsd.isZero()) {
        throw new ErrorApp(
          409,
          'REGISTRO_CON_MOVIMIENTOS',
          'Esta ficha ya tiene compras, pagos o saldo propios: no se puede unir sola. Escríbenos para revisarla.',
        );
      }
      const usuarioId = destino.usuarioId;
      // Primero se libera el acceso (es único) y se archiva la ficha del registro.
      await tx.cliente.update({ where: { id }, data: { usuarioId: null, estado: 'archivado' } });
      await tx.cliente.update({
        where: { id: origenId },
        data: {
          usuarioId,
          // Solo se llenan datos vacíos: no se cambia nada que el equipo ya puso.
          correo: origen.correo ?? destino.correo,
          documento: origen.documento ?? destino.documento,
          pais: origen.pais ?? destino.pais,
        },
      });
      const yaTiene = await tx.contactoCliente.findMany({
        where: { clienteId: origenId },
        select: { tipo: true, valor: true },
      });
      const clave = (t: string, v: string) => `${t}|${v.trim().toLowerCase()}`;
      const existentes = new Set(yaTiene.map((c) => clave(c.tipo, c.valor)));
      const nuevos = await tx.contactoCliente.findMany({ where: donde });
      const copiar = nuevos.filter((c) => !existentes.has(clave(c.tipo, c.valor)));
      if (copiar.length) {
        await tx.contactoCliente.createMany({
          data: copiar.map((c) => ({
            clienteId: origenId,
            tipo: c.tipo,
            valor: c.valor,
            consentimientoEn: c.consentimientoEn,
          })),
          skipDuplicates: true,
        });
      }
      await tx.ticket.updateMany({ where: donde, data: { clienteId: origenId } });
      await tx.notaInterna.updateMany({ where: donde, data: { clienteId: origenId } });
      await tx.notificacion.updateMany({ where: donde, data: { clienteId: origenId } });
      const suscripciones = await tx.suscripcion.count({ where: { clienteId: origenId } });
      await this.auditoria.registrar(
        {
          actorId: auth.usuario.id,
          accion: 'cliente.cuentas_traidas',
          entidad: 'cliente',
          entidadId: origenId,
          antes: { usuarioId: null, fichaRegistro: id },
          despues: { usuarioId, suscripciones, contactosCopiados: copiar.length },
          cliente,
        },
        tx,
      );
      await this.auditoria.registrar(
        {
          actorId: auth.usuario.id,
          accion: 'cliente.archivado',
          entidad: 'cliente',
          entidadId: id,
          antes: { estado: destino.estado, usuarioId },
          despues: { estado: 'archivado', usuarioId: null, unidaA: origenId },
          cliente,
        },
        tx,
      );
      return { clienteId: origenId, suscripciones };
    });
  }

  /**
   * Ficha de cliente de una cuenta con rol cliente. Se crea al registrarse; si
   * la cuenta es anterior o cambió de rol, se crea aquí la primera vez.
   */
  async deUsuario(usuario: Usuario, tx: Tx | PrismaClient = this.prisma) {
    const existente = await tx.cliente.findUnique({ where: { usuarioId: usuario.id } });
    if (existente) return existente;
    return tx.cliente.upsert({
      where: { usuarioId: usuario.id },
      update: {},
      create: {
        usuarioId: usuario.id,
        nombre: usuario.nombre,
        correo: usuario.correo,
        origen: 'registro_web',
      },
    });
  }

  /**
   * Menú de la cuenta del propio cliente: su revendedor, si tiene, y cuántas
   * cosas esperan algo de él (accesos sin ver, facturas que le toca pagar y
   * solicitudes que esperan su respuesta). Solo cuenta lo suyo.
   */
  async panelPropio(usuario: Usuario): Promise<PanelCliente> {
    const propio = await this.deUsuario(usuario);
    const [revendedor, accesosSinVer, facturasPorPagar, ticketsPorResponder] = await Promise.all([
      propio.revendedorId
        ? this.prisma.revendedor.findUnique({
            where: { id: propio.revendedorId },
            select: { nombreComercial: true },
          })
        : null,
      this.prisma.entrega.count({
        where: {
          clienteId: propio.id,
          estado: 'entregada',
          vistaEn: null,
          datosCifrados: { not: null },
        },
      }),
      this.prisma.factura.count({
        where: {
          clienteId: propio.id,
          estado: 'emitida',
          pagos: { none: { estado: 'en_revision' } },
          // Las de un servicio que gestiona su revendedor no las paga él.
          OR: [{ suscripcionId: null }, { suscripcion: { revendedorId: null } }],
        },
      }),
      this.prisma.ticket.count({ where: { clienteId: propio.id, estado: 'esperando_cliente' } }),
    ]);
    return {
      revendedor: revendedor ? { nombre: revendedor.nombreComercial } : null,
      pendientes: { accesosSinVer, facturasPorPagar, ticketsPorResponder },
    };
  }

  /** El cliente activa o apaga los recordatorios (los avisos de pago y suspensión siguen llegando). */
  async guardarPreferenciasAvisos(
    clienteId: string,
    recibirRecordatorios: boolean,
    e: { actorId: string; antes: boolean; cliente: InfoCliente },
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await tx.cliente.update({ where: { id: clienteId }, data: { recibirRecordatorios } });
      await this.auditoria.registrar(
        {
          actorId: e.actorId,
          accion: 'cliente.preferencias_avisos',
          entidad: 'cliente',
          entidadId: clienteId,
          antes: { recibirRecordatorios: e.antes },
          despues: { recibirRecordatorios },
          cliente: e.cliente,
        },
        tx,
      );
    });
  }

  async actualizarPerfil(
    auth: ContextoAuth,
    entrada: PerfilClienteEntrada,
    cliente: InfoCliente,
  ): Promise<ClienteDetalle> {
    const propio = await this.deUsuario(auth.usuario);
    await this.prisma.$transaction(async (tx) => {
      await tx.cliente.update({
        where: { id: propio.id },
        data: {
          ...(entrada.documento !== undefined ? { documento: entrada.documento } : {}),
          ...(entrada.pais !== undefined ? { pais: entrada.pais } : {}),
          ...(entrada.monedaPreferida ? { monedaPreferida: entrada.monedaPreferida } : {}),
        },
      });
      // La moneda que elige en su perfil es también la de la tienda.
      if (entrada.monedaPreferida) {
        await tx.usuario.update({
          where: { id: auth.usuario.id },
          data: { monedaTienda: entrada.monedaPreferida },
        });
      }
      await this.fijarWhatsapp(tx, propio.id, entrada.whatsapp, entrada.aceptaWhatsapp);
      await this.auditoria.registrar(
        {
          actorId: auth.usuario.id,
          accion: 'cliente.perfil_actualizado',
          entidad: 'cliente',
          entidadId: propio.id,
          despues: entrada as Prisma.InputJsonObject,
          cliente,
        },
        tx,
      );
    });
    return this.obtener(auth, propio.id);
  }

  /**
   * Número de WhatsApp y consentimiento. `undefined` deja cada dato como está;
   * el consentimiento conserva su fecha original mientras siga dado.
   */
  private async fijarWhatsapp(
    tx: Tx,
    clienteId: string,
    numero: string | null | undefined,
    acepta: boolean | undefined,
  ) {
    if (numero === undefined && acepta === undefined) return;
    const actual = await tx.contactoCliente.findFirst({ where: { clienteId, tipo: 'whatsapp' } });
    if (numero === null || (numero === undefined && !actual)) {
      await tx.contactoCliente.deleteMany({ where: { clienteId, tipo: 'whatsapp' } });
      return;
    }
    const valor = numero ?? actual!.valor;
    const quiere = acepta ?? (valor === actual?.valor && actual.consentimientoEn !== null);
    const consentimientoEn = !quiere
      ? null
      : valor === actual?.valor && actual.consentimientoEn
        ? actual.consentimientoEn
        : new Date();
    if (actual) {
      await tx.contactoCliente.update({
        where: { id: actual.id },
        data: { valor, consentimientoEn },
      });
    } else {
      await tx.contactoCliente.create({
        data: { clienteId, tipo: 'whatsapp', valor, consentimientoEn },
      });
    }
  }

  /** Usuario de Telegram: `undefined` no cambia, `null` lo quita. */
  private async fijarTelegram(tx: Tx, clienteId: string, usuario: string | null | undefined) {
    if (usuario === undefined) return;
    await tx.contactoCliente.deleteMany({ where: { clienteId, tipo: 'telegram' } });
    if (usuario) {
      await tx.contactoCliente.create({ data: { clienteId, tipo: 'telegram', valor: usuario } });
    }
  }

  private async exigirVendedor(tx: Tx, usuarioId: string): Promise<void> {
    const u = await tx.usuario.findUnique({ where: { id: usuarioId } });
    if (!u || u.estado !== 'activo' || !['admin', 'operador', 'ventas'].includes(u.rol)) {
      throw new ErrorApp(400, 'DATOS_INVALIDOS', 'Revisa los datos del formulario.', {
        asignadoAId: ['Elige a una persona activa del equipo.'],
      });
    }
  }

  private async exigirCorreoLibre(tx: Tx, correo: string | undefined, excepto?: string) {
    if (!correo) return;
    const otro = await tx.cliente.findFirst({
      where: { correo, ...(excepto ? { id: { not: excepto } } : {}) },
      select: { id: true },
    });
    if (otro) {
      throw new ErrorApp(409, 'CORREO_EN_USO', 'Ya hay un cliente con ese correo.', {
        correo: ['Ya hay un cliente con ese correo.'],
      });
    }
  }
}
