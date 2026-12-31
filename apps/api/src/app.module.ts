import { CajaController } from './caja/caja.controller.js';
import { NotasController } from './clientes/notas.controller.js';
import { NotasService } from './clientes/notas.service.js';
import { InicioGestorService } from './metricas/inicio-gestor.service.js';
import { PapeleraController } from './papelera/papelera.controller.js';
import { PapeleraService } from './papelera/papelera.service.js';
import { CajaService } from './caja/caja.service.js';
import {
  ComentariosPublicosController,
  MisComentariosController,
  ModerarComentariosController,
} from './comentarios/comentarios.controller.js';
import { ComentariosService } from './comentarios/comentarios.service.js';
import { type DynamicModule, Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { AuditoriaController } from './auditoria/auditoria.controller.js';
import { AlmacenService } from './almacen/almacen.service.js';
import { CONTROLADORES_ASISTENTE, PROVEEDORES_ASISTENTE } from './asistente/asistente.js';
import { AuthModule } from './auth/auth.module.js';
import { BalanceController, PagosCuentaController } from './costos/costos.controller.js';
import { CostosService } from './costos/costos.service.js';
import {
  CuentasController,
  ImportarCuentasController,
  ImportarGestorController,
  MisPerfilesController,
  PerfilesRevendedorController,
} from './cuentas/cuentas.controller.js';
import { AltaPerfilService } from './cuentas/alta-perfil.service.js';
import { RenovacionPagadaService } from './suscripciones/renovacion-pagada.service.js';
import { CuentasService } from './cuentas/cuentas.service.js';
import { AsignacionPerfilesService } from './cuentas/asignacion-perfiles.service.js';
import { ReposicionPerfilesService } from './cuentas/reposicion-perfiles.service.js';
import { ImportarCuentasService } from './cuentas/importar-cuentas.service.js';
import { ImportarGestorService } from './cuentas/importar-gestor.service.js';
import {
  CodigosController,
  CodigosRevendedorController,
  MisCodigosController,
} from './codigos/codigos.controller.js';
import { CodigosService } from './codigos/codigos.service.js';
import { ConectorCodigosService } from './codigos/conector.service.js';
import { LectorImap } from './codigos/lector-imap.js';
import { RobotProveedor } from './codigos/robot-proveedor.js';
import { GestionAutomaticaController } from './robot/gestion-automatica.controller.js';
import { RobotPcController } from './robot/robot-pc.controller.js';
import {
  MiCambioClaveController,
  RevendedorCambioClaveController,
} from './robot/cambio-clave.controller.js';
import { GestionAutomaticaService } from './robot/gestion-automatica.service.js';
import { PcsRobotService } from './robot/pcs-robot.service.js';
import { CambioClaveService } from './robot/cambio-clave.service.js';
import { DespachoPlataformasService } from './robot/despacho-plataformas.service.js';
import { TareasPcService } from './robot/tareas-pc.service.js';
import { ResultadoTareasService } from './robot/resultado-tareas.service.js';
import { PanelPcService } from './robot/panel-pc.service.js';
import { InventarioCuentasService } from './cuentas/inventario-cuentas.service.js';
import { ReporteCaidasService } from './cuentas/reporte-caidas.service.js';
import { PerfilesClienteService } from './cuentas/perfiles-cliente.service.js';
import {
  CONTROLADORES_AUTOMATIZACIONES,
  PROVEEDORES_AUTOMATIZACIONES,
} from './automatizaciones/automatizaciones.js';
import { AutoservicioController } from './autoservicio/autoservicio.controller.js';
import { CatalogoController } from './catalogo/catalogo.controller.js';
import { CatalogoService } from './catalogo/catalogo.service.js';
import { CombosService } from './catalogo/combos.service.js';
import { ClientesController } from './clientes/clientes.controller.js';
import { ClientesService } from './clientes/clientes.service.js';
import {
  CuponesController,
  FacturasController,
  PagosController,
} from './cobros/cobros.controller.js';
import { CuponesService } from './cobros/cupones.service.js';
import { FacturacionService } from './cobros/facturacion.service.js';
import { FacturasService } from './cobros/facturas.service.js';
import { PagosService } from './cobros/pagos.service.js';
import { FinanzasController } from './dinero/finanzas.controller.js';
import { MetodosCobroService } from './dinero/metodos-cobro.service.js';
import { TasasService } from './dinero/tasas.service.js';
import { CentroService } from './metricas/centro.service.js';
import { MetricasController } from './metricas/metricas.controller.js';
import { MetricasService } from './metricas/metricas.service.js';
import { TicketsController } from './soporte/tickets.controller.js';
import { TicketsService } from './soporte/tickets.service.js';
import { WhatsAppBandejaController } from './soporte/whatsapp-bandeja.controller.js';
import { CobroChatService } from './soporte/cobro-chat.service.js';
import { TelegramChatService } from './soporte/telegram-chat.service.js';
import { WhatsAppBandejaService } from './soporte/whatsapp-bandeja.service.js';
import { WhatsAppQrService } from './soporte/whatsapp-qr.service.js';
import { LectorController } from './lector/lector.controller.js';
import { LectorService } from './lector/lector.service.js';
import { SuscripcionesController } from './suscripciones/suscripciones.controller.js';
import { SuscripcionesService } from './suscripciones/suscripciones.service.js';
import { ContratacionService } from './suscripciones/contratacion.service.js';
import { CorteAutomaticoService } from './suscripciones/corte-automatico.service.js';
import { CortesService } from './suscripciones/cortes.service.js';
import { VencimientosService } from './suscripciones/vencimientos.service.js';
import { FiltroErrores } from './comun/errores.js';
import { CONTROLADORES_ENTREGAS, PROVEEDORES_ENTREGAS } from './entregas/entregas.js';
import type { Entorno } from './config/entorno.js';
import { CuentaController } from './cuenta/cuenta.controller.js';
import { CuentaService } from './cuenta/cuenta.service.js';
import { OrigenGuard } from './guardias/origen.guard.js';
import { PermisosGuard } from './guardias/permisos.guard.js';
import { SesionGuard } from './guardias/sesion.guard.js';
import { LicenciaGuard } from './guardias/licencia.guard.js';
import { LicenciaController } from './licencia/licencia.controller.js';
import { LicenciaService } from './licencia/licencia.service.js';
import { NucleoModule } from './nucleo/nucleo.module.js';
import {
  CONTROLADORES_PAGOS_EN_LINEA,
  PROVEEDORES_PAGOS_EN_LINEA,
} from './pagos-en-linea/pagos-en-linea.js';
import { CONTROLADORES_BILLETERA, PROVEEDORES_BILLETERA } from './billetera/billetera.js';
import {
  CONTROLADORES_REVENDEDORES,
  PROVEEDORES_REVENDEDORES,
} from './revendedores/revendedores.js';
import { CONTROLADORES_SITIO, PROVEEDORES_SITIO } from './sitio/sitio.js';
import { ProteccionDatosService } from './seguridad/proteccion-datos.service.js';
import { SaludController } from './salud/salud.controller.js';
import { UbicacionController } from './ubicacion/ubicacion.controller.js';
import { UsuariosController } from './usuarios/usuarios.controller.js';
import { UsuariosService } from './usuarios/usuarios.service.js';

@Module({})
export class AppModule {
  static con(entorno: Entorno): DynamicModule {
    return {
      module: AppModule,
      imports: [NucleoModule.con(entorno), AuthModule],
      controllers: [
        SaludController,
        UbicacionController,
        CuentaController,
        UsuariosController,
        AuditoriaController,
        FinanzasController,
        CatalogoController,
        ClientesController,
        SuscripcionesController,
        LectorController,
        FacturasController,
        PagosController,
        CuponesController,
        ImportarCuentasController,
        ImportarGestorController,
        CuentasController,
        MisPerfilesController,
        PerfilesRevendedorController,
        CodigosController,
        GestionAutomaticaController,
        RobotPcController,
        MiCambioClaveController,
        RevendedorCambioClaveController,
        MisCodigosController,
        CodigosRevendedorController,
        PagosCuentaController,
        BalanceController,
        TicketsController,
        WhatsAppBandejaController,
        MetricasController,
        CajaController,
        ComentariosPublicosController,
        MisComentariosController,
        ModerarComentariosController,
        NotasController,
        PapeleraController,
        AutoservicioController,
        ...CONTROLADORES_REVENDEDORES,
        ...CONTROLADORES_BILLETERA,
        ...CONTROLADORES_SITIO,
        ...CONTROLADORES_AUTOMATIZACIONES,
        ...CONTROLADORES_PAGOS_EN_LINEA,
        ...CONTROLADORES_ASISTENTE,
        ...CONTROLADORES_ENTREGAS,
        LicenciaController,
      ],
      providers: [
        CuentaService,
        UsuariosService,
        AlmacenService,
        TasasService,
        MetodosCobroService,
        CatalogoService,
        CombosService,
        ClientesService,
        FacturacionService,
        SuscripcionesService,
        ContratacionService,
        CortesService,
        CorteAutomaticoService,
        LectorService,
        VencimientosService,
        FacturasService,
        PagosService,
        CuponesService,
        CuentasService,
        AsignacionPerfilesService,
        ReposicionPerfilesService,
        AltaPerfilService,
        RenovacionPagadaService,
        PerfilesClienteService,
        InventarioCuentasService,
        ReporteCaidasService,
        LectorImap,
        CodigosService,
        RobotProveedor,
        ConectorCodigosService,
        GestionAutomaticaService,
        PcsRobotService,
        CambioClaveService,
        DespachoPlataformasService,
        TareasPcService,
        ResultadoTareasService,
        PanelPcService,
        ImportarCuentasService,
        ImportarGestorService,
        CostosService,
        TicketsService,
        CobroChatService,
        WhatsAppBandejaService,
        TelegramChatService,
        WhatsAppQrService,
        MetricasService,
        CentroService,
        CajaService,
        ComentariosService,
        NotasService,
        PapeleraService,
        InicioGestorService,
        ...PROVEEDORES_REVENDEDORES,
        ...PROVEEDORES_BILLETERA,
        ...PROVEEDORES_SITIO,
        ...PROVEEDORES_AUTOMATIZACIONES,
        ...PROVEEDORES_PAGOS_EN_LINEA,
        ...PROVEEDORES_ASISTENTE,
        ...PROVEEDORES_ENTREGAS,
        LicenciaService,
        ProteccionDatosService,
        { provide: APP_FILTER, useClass: FiltroErrores },
        // El orden importa: origen → sesión → permisos → licencia.
        { provide: APP_GUARD, useClass: OrigenGuard },
        { provide: APP_GUARD, useClass: SesionGuard },
        { provide: APP_GUARD, useClass: PermisosGuard },
        { provide: APP_GUARD, useClass: LicenciaGuard },
      ],
    };
  }
}
