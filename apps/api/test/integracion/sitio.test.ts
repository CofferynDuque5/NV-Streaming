import {
  AUTOMATIZACIONES,
  ID_BLOQUE_HISTORIA,
  MEDIO_MAX_MB,
  MEDIOS_ZIP_MAX_MB,
  PLANTILLAS_PAGINA,
} from '@nv/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { armarZip } from '../armar-zip.js';
import { conectar, type Contexto, crearContexto, limpiar, Navegador, PNG_1X1 } from './ayudas.js';

let ctx: Contexto;
beforeAll(async () => {
  ctx = await crearContexto();
});
afterAll(async () => {
  await ctx.app.close();
});
beforeEach(async () => {
  await limpiar(ctx.prisma);
});

const portada = (titulo: string) => ({
  id: 'portada1',
  tipo: 'portada',
  titulo,
  subtitulo: 'Planes autorizados.',
  botonPrimario: { texto: 'Crear mi cuenta', enlace: '/registro' },
  ilustracion: true,
});

async function escenario() {
  const admin = await conectar(ctx, 'admin');
  const operador = await conectar(ctx, 'operador');
  const ventas = await conectar(ctx, 'ventas');
  const cliente = await conectar(ctx, 'cliente');
  const creada = await admin.n.post('/sitio/paginas', {
    ruta: 'nosotros',
    titulo: 'Quiénes somos',
    descripcion: 'La historia de NV.',
  });
  expect(creada.estado).toBe(201);
  return {
    admin: admin.n,
    operador: operador.n,
    ventas: ventas.n,
    cliente: cliente.n,
    pagina: creada.cuerpo as { id: string; ruta: string; borradorActualizadoEn: string },
  };
}

async function guardar(n: Navegador, id: string, titulo: string, fecha: string | null) {
  return n.pedir('PUT', `/sitio/paginas/${id}/borrador`, {
    titulo: 'Quiénes somos',
    descripcion: 'La historia de NV.',
    bloques: [portada(titulo)],
    borradorActualizadoEn: fecha,
  });
}

describe('editor visual: permisos', () => {
  it('operación guarda borradores pero no publica; ventas y clientes no entran', async () => {
    const e = await escenario();
    expect(e.pagina.ruta).toBe('/nosotros');

    const g = await guardar(e.operador, e.pagina.id, 'Hola', e.pagina.borradorActualizadoEn);
    expect(g.estado).toBe(200);
    expect(g.cuerpo.bloques[0].titulo).toBe('Hola');
    expect(g.cuerpo.cambiosSinPublicar).toBe(true);

    expect((await e.operador.post(`/sitio/paginas/${e.pagina.id}/publicar`)).estado).toBe(403);
    expect(
      (await e.operador.post(`/sitio/paginas/${e.pagina.id}/restaurar`, { numero: 1 })).estado,
    ).toBe(403);
    expect((await e.operador.post(`/sitio/paginas/${e.pagina.id}/archivar`)).estado).toBe(403);
    expect((await e.operador.pedir('PUT', '/sitio/tema', { paleta: 'violeta' })).estado).toBe(403);

    for (const n of [e.ventas, e.cliente]) {
      expect((await n.get('/sitio/paginas')).estado).toBe(403);
      expect((await n.get(`/sitio/paginas/${e.pagina.id}`)).estado).toBe(403);
      expect((await guardar(n, e.pagina.id, 'X', null)).estado).toBe(403);
      expect((await n.post(`/sitio/paginas/${e.pagina.id}/publicar`)).estado).toBe(403);
      expect((await n.get('/sitio/medios')).estado).toBe(403);
    }
    expect((await new Navegador(ctx.app).get('/sitio/paginas')).estado).toBe(401);
  });

  it('valida la ruta, los enlaces y el límite de bloques', async () => {
    const e = await escenario();
    const reservada = await e.admin.post('/sitio/paginas', { ruta: '/admin/x', titulo: 'X' });
    expect(reservada.estado).toBe(400);
    expect(reservada.cuerpo.error.campos.ruta).toBeDefined();
    const repetida = await e.admin.post('/sitio/paginas', { ruta: '/nosotros', titulo: 'X' });
    expect(repetida.estado).toBe(409);

    const peligrosa = await e.admin.pedir('PUT', `/sitio/paginas/${e.pagina.id}/borrador`, {
      titulo: 'X',
      bloques: [{ ...portada('X'), botonPrimario: { texto: 'Ir', enlace: 'javascript:alert(1)' } }],
      borradorActualizadoEn: e.pagina.borradorActualizadoEn,
    });
    expect(peligrosa.estado).toBe(400);
    expect(Object.keys(peligrosa.cuerpo.error.campos)).toContain('bloques.0.botonPrimario.enlace');

    const muchos = Array.from({ length: 41 }, (_, i) => ({
      id: `banner${i}`,
      tipo: 'banner',
      texto: 'Aviso',
    }));
    const r = await e.admin.pedir('PUT', `/sitio/paginas/${e.pagina.id}/borrador`, {
      titulo: 'X',
      bloques: muchos,
      borradorActualizadoEn: e.pagina.borradorActualizadoEn,
    });
    expect(r.estado).toBe(400);
  });
});

describe('editor visual: borradores y versiones', () => {
  it('el mapa del sitio solo recibe las páginas publicadas y visibles', async () => {
    const e = await escenario();
    const publico = new Navegador(ctx.app, null);
    const rutas = async () => {
      const r = await publico.get('/sitio/publico/paginas');
      expect(r.estado).toBe(200);
      return (r.cuerpo as { ruta: string }[]).map((p) => p.ruta);
    };
    expect(await rutas()).not.toContain('/nosotros');

    const g = await guardar(e.operador, e.pagina.id, 'Primera', e.pagina.borradorActualizadoEn);
    await e.admin.post(`/sitio/paginas/${e.pagina.id}/publicar`, {
      borradorActualizadoEn: g.cuerpo.borradorActualizadoEn,
    });
    expect(await rutas()).toContain('/nosotros');

    await ctx.prisma.pagina.update({ where: { id: e.pagina.id }, data: { archivada: true } });
    expect(await rutas()).not.toContain('/nosotros');
  });

  it('publica versiones 1, 2… y el público solo ve la vigente, nunca el borrador', async () => {
    const e = await escenario();
    const publico = new Navegador(ctx.app, null);
    const ver = () => publico.get('/sitio/publico/pagina?ruta=/nosotros');

    expect((await ver()).estado).toBe(404);

    const g1 = await guardar(e.operador, e.pagina.id, 'Primera', e.pagina.borradorActualizadoEn);
    const p1 = await e.admin.post(`/sitio/paginas/${e.pagina.id}/publicar`, {
      nota: 'Lanzamiento',
      borradorActualizadoEn: g1.cuerpo.borradorActualizadoEn,
    });
    expect(p1.estado).toBe(200);
    expect(p1.cuerpo.versionPublicada.numero).toBe(1);
    expect(p1.cuerpo.cambiosSinPublicar).toBe(false);
    expect((await ver()).cuerpo).toMatchObject({
      ruta: '/nosotros',
      titulo: 'Quiénes somos',
      numero: 1,
      bloques: [{ tipo: 'portada', titulo: 'Primera' }],
    });

    // Un borrador nuevo no cambia lo que ve el público.
    const g2 = await guardar(e.admin, e.pagina.id, 'Segunda', g1.cuerpo.borradorActualizadoEn);
    expect(g2.cuerpo.cambiosSinPublicar).toBe(true);
    expect((await ver()).cuerpo.bloques[0].titulo).toBe('Primera');

    const p2 = await e.admin.post(`/sitio/paginas/${e.pagina.id}/publicar`, {});
    expect(p2.cuerpo.versionPublicada.numero).toBe(2);
    expect((await ver()).cuerpo).toMatchObject({ numero: 2, bloques: [{ titulo: 'Segunda' }] });

    const detalle = await e.admin.get(`/sitio/paginas/${e.pagina.id}`);
    expect(detalle.cuerpo.versiones.map((v: { numero: number }) => v.numero)).toEqual([2, 1]);
    expect(detalle.cuerpo.versiones[1]).toMatchObject({ nota: 'Lanzamiento', vigente: false });
    expect(detalle.cuerpo.versiones[0].vigente).toBe(true);

    // Las versiones publicadas no se pueden cambiar ni borrar.
    await expect(
      ctx.prisma.versionPagina.updateMany({ data: { nota: 'x' }, where: {} }),
    ).rejects.toThrow();

    const auditoria = await ctx.prisma.auditoria.findMany({
      where: { entidad: 'pagina', entidadId: e.pagina.id },
      orderBy: { fecha: 'asc' },
    });
    expect(auditoria.map((a) => a.accion)).toEqual([
      'pagina.creada',
      'pagina.borrador_guardado',
      'pagina.publicada',
      'pagina.borrador_guardado',
      'pagina.publicada',
    ]);
  });

  it('la lista dice quién guardó cada borrador e incluye las archivadas; el detalle trae lo publicado', async () => {
    const e = await escenario();
    const otra = await e.admin.post('/sitio/paginas', { ruta: '/promo', titulo: 'Promo' });
    await e.admin.post(`/sitio/paginas/${otra.cuerpo.id}/archivar`);
    const g = await guardar(e.operador, e.pagina.id, 'Primera', e.pagina.borradorActualizadoEn);
    expect(g.cuerpo.publicada).toBeNull();

    const lista = await e.operador.get('/sitio/paginas');
    expect(lista.estado).toBe(200);
    const nosotros = lista.cuerpo.find((p: { ruta: string }) => p.ruta === '/nosotros');
    const promo = lista.cuerpo.find((p: { ruta: string }) => p.ruta === '/promo');
    expect(nosotros.borradorPor.nombre).toBe(g.cuerpo.borradorPor.nombre);
    expect(nosotros.borradorPor.id).not.toBe(promo.borradorPor.id);
    expect(promo).toMatchObject({ archivada: true });

    await e.admin.post(`/sitio/paginas/${e.pagina.id}/publicar`, { nota: 'Uno' });
    const g2 = await guardar(e.admin, e.pagina.id, 'Segunda', g.cuerpo.borradorActualizadoEn);
    expect(g2.estado).toBe(200);
    expect(g2.cuerpo.bloques[0].titulo).toBe('Segunda');
    expect(g2.cuerpo.publicada).toMatchObject({
      titulo: 'Quiénes somos',
      descripcion: 'La historia de NV.',
      bloques: [{ id: 'portada1', tipo: 'portada', titulo: 'Primera' }],
    });
  });

  it('volver a una versión anterior la copia al borrador sin publicarla', async () => {
    const e = await escenario();
    const g1 = await guardar(e.admin, e.pagina.id, 'Primera', e.pagina.borradorActualizadoEn);
    await e.admin.post(`/sitio/paginas/${e.pagina.id}/publicar`, {});
    await guardar(e.admin, e.pagina.id, 'Segunda', g1.cuerpo.borradorActualizadoEn);
    await e.admin.post(`/sitio/paginas/${e.pagina.id}/publicar`, {});

    const r = await e.admin.post(`/sitio/paginas/${e.pagina.id}/restaurar`, { numero: 1 });
    expect(r.estado).toBe(200);
    expect(r.cuerpo.bloques[0].titulo).toBe('Primera');
    expect(r.cuerpo.versionPublicada.numero).toBe(2);
    expect(r.cuerpo.cambiosSinPublicar).toBe(true);
    const publico = await new Navegador(ctx.app).get('/sitio/publico/pagina?ruta=/nosotros');
    expect(publico.cuerpo.bloques[0].titulo).toBe('Segunda');

    const p3 = await e.admin.post(`/sitio/paginas/${e.pagina.id}/publicar`, {});
    expect(p3.cuerpo.versionPublicada.numero).toBe(3);
    expect(
      (await e.admin.post(`/sitio/paginas/${e.pagina.id}/restaurar`, { numero: 9 })).estado,
    ).toBe(404);
  });

  it('si otra persona guardó antes, responde 409 con un mensaje claro', async () => {
    const e = await escenario();
    const base = e.pagina.borradorActualizadoEn;
    expect((await guardar(e.operador, e.pagina.id, 'De operación', base)).estado).toBe(200);
    const tarde = await guardar(e.admin, e.pagina.id, 'De administración', base);
    expect(tarde.estado).toBe(409);
    expect(tarde.cuerpo.error.codigo).toBe('BORRADOR_DESACTUALIZADO');
    expect(tarde.cuerpo.error.mensaje).toMatch(
      /guardó cambios en esta página mientras la editabas/,
    );
    const actual = await e.admin.get(`/sitio/paginas/${e.pagina.id}`);
    expect(actual.cuerpo.bloques[0].titulo).toBe('De operación');

    // Publicar sobre un borrador que cambió también se detiene.
    const p = await e.admin.post(`/sitio/paginas/${e.pagina.id}/publicar`, {
      borradorActualizadoEn: base,
    });
    expect(p.estado).toBe(409);
  });

  it('una página archivada deja de verse y vuelve al desarchivarla', async () => {
    const e = await escenario();
    await guardar(e.admin, e.pagina.id, 'Hola', e.pagina.borradorActualizadoEn);
    await e.admin.post(`/sitio/paginas/${e.pagina.id}/publicar`, {});
    const publico = new Navegador(ctx.app);
    const ver = () => publico.get('/sitio/publico/pagina?ruta=/nosotros');
    expect((await ver()).estado).toBe(200);

    expect((await e.admin.post(`/sitio/paginas/${e.pagina.id}/archivar`)).cuerpo.archivada).toBe(
      true,
    );
    expect((await ver()).estado).toBe(404);
    await e.admin.post(`/sitio/paginas/${e.pagina.id}/desarchivar`);
    expect((await ver()).estado).toBe(200);
    expect((await publico.get('/sitio/publico/pagina?ruta=javascript:x')).estado).toBe(400);
  });
});

describe('editor visual: plantillas', () => {
  const plantilla = PLANTILLAS_PAGINA['quienes-somos'];
  const crear = (n: Navegador, extra: Record<string, unknown> = {}) =>
    n.post('/sitio/paginas', {
      ruta: plantilla.ruta,
      titulo: plantilla.titulo,
      descripcion: plantilla.descripcion,
      plantilla: 'quienes-somos',
      ...extra,
    });

  it('crea «Quiénes somos» con los bloques de la plantilla como borrador, sin publicarla', async () => {
    const operador = (await conectar(ctx, 'operador')).n;
    const admin = (await conectar(ctx, 'admin')).n;
    const publico = new Navegador(ctx.app, null);
    const ver = () => publico.get('/sitio/publico/pagina?ruta=/quienes-somos');

    const r = await crear(operador);
    expect(r.estado).toBe(201);
    expect(r.cuerpo).toMatchObject({
      ruta: '/quienes-somos',
      titulo: 'Quiénes somos',
      versionPublicada: null,
      cambiosSinPublicar: true,
    });
    expect(r.cuerpo.bloques).toEqual(plantilla.bloques);
    expect((await ver()).estado).toBe(404);

    // Se reescribe la historia y administración publica.
    const bloques = structuredClone(plantilla.bloques).map((b) =>
      b.id === ID_BLOQUE_HISTORIA && b.tipo === 'texto'
        ? { ...b, contenido: 'Nuestra historia, escrita por nosotros.' }
        : b,
    );
    const g = await admin.pedir('PUT', `/sitio/paginas/${r.cuerpo.id}/borrador`, {
      titulo: plantilla.titulo,
      descripcion: plantilla.descripcion,
      bloques,
      borradorActualizadoEn: r.cuerpo.borradorActualizadoEn,
    });
    expect(g.estado).toBe(200);
    expect((await admin.post(`/sitio/paginas/${r.cuerpo.id}/publicar`, {})).estado).toBe(200);
    const pub = await ver();
    expect(pub.estado).toBe(200);
    expect(pub.cuerpo).toMatchObject({
      titulo: 'Quiénes somos',
      descripcion: plantilla.descripcion,
    });
    expect(pub.cuerpo.bloques).toHaveLength(plantilla.bloques.length);
    expect(pub.cuerpo.bloques[1].contenido).toBe('Nuestra historia, escrita por nosotros.');

    const auditoria = await ctx.prisma.auditoria.findFirst({
      where: { entidad: 'pagina', entidadId: r.cuerpo.id, accion: 'pagina.creada' },
    });
    expect(auditoria?.despues).toMatchObject({ plantilla: 'quienes-somos' });
  });

  it('sin plantilla empieza vacía; una plantilla desconocida o sin permiso no crea nada', async () => {
    const admin = (await conectar(ctx, 'admin')).n;
    const ventas = (await conectar(ctx, 'ventas')).n;
    const vacia = await admin.post('/sitio/paginas', { ruta: '/vacia', titulo: 'Vacía' });
    expect(vacia.estado).toBe(201);
    expect(vacia.cuerpo.bloques).toEqual([]);

    const mala = await crear(admin, { plantilla: 'contacto' });
    expect(mala.estado).toBe(400);
    expect(mala.cuerpo.error.campos.plantilla).toBeDefined();
    expect((await crear(ventas)).estado).toBe(403);
    expect(await ctx.prisma.pagina.count({ where: { ruta: '/quienes-somos' } })).toBe(0);

    // La ruta sigue siendo única aunque se use la plantilla.
    expect((await crear(admin)).estado).toBe(201);
    expect((await crear(admin)).estado).toBe(409);
  });
});

describe('editor visual: imágenes y tema', () => {
  it('las imágenes del sitio tienen su propio límite aunque el de comprobantes sea menor', async () => {
    const pequeno = await crearContexto({ COMPROBANTE_MAX_MB: '1' });
    try {
      const { n } = await conectar(pequeno, 'operador');
      const png = (mb: number) =>
        Buffer.concat([PNG_1X1.subarray(0, 8), Buffer.alloc(mb * 1024 * 1024)]);
      const subir = (contenido: Buffer) =>
        n.formulario(
          '/sitio/medios',
          { textoAlternativo: 'Foto grande' },
          { campo: 'archivo', nombre: 'grande.png', tipo: 'image/png', contenido },
        );
      expect((await subir(png(2))).estado).toBe(201);
      expect((await subir(png(MEDIO_MAX_MB))).estado).toBe(413);
    } finally {
      await pequeno.app.close();
    }
  });

  it('sube un ZIP de imágenes de hasta 30 MB y dice cuáles no entraron', async () => {
    const { n } = await conectar(ctx, 'operador');
    // 8 imágenes de ~3,6 MB sin comprimir: el ZIP queda cerca de 30 MB.
    const png = (relleno: number) =>
      Buffer.concat([PNG_1X1.subarray(0, 8), Buffer.alloc(3.6 * 1024 * 1024, relleno)]);
    const imagenes = Array.from({ length: 8 }, (_, i) => ({
      ruta: `fotos/portada_${i + 1}.png`,
      datos: png(i),
    }));
    const zip = armarZip([
      ...imagenes,
      { ruta: 'fotos/notas.txt', datos: Buffer.from('no es imagen') },
      { ruta: 'fotos/enorme.png', datos: Buffer.concat([png(9), png(9)]), deflate: true },
    ]);
    expect(zip.length).toBeGreaterThan(28 * 1024 * 1024);
    expect(zip.length).toBeLessThan(MEDIOS_ZIP_MAX_MB * 1024 * 1024);
    const subir = (contenido: Buffer, quien = n) =>
      quien.formulario(
        '/sitio/medios/zip',
        {},
        {
          campo: 'archivo',
          nombre: 'imagenes.zip',
          tipo: 'application/zip',
          contenido,
        },
      );

    const r = await subir(zip);
    expect(r.estado).toBe(201);
    expect(r.cuerpo.subidas).toHaveLength(8);
    expect(r.cuerpo.subidas[0].textoAlternativo).toBe('Portada 1');
    expect(r.cuerpo.omitidas.map((o: { nombre: string }) => o.nombre).sort()).toEqual([
      'enorme.png',
      'notas.txt',
    ]);
    expect((await n.get('/sitio/medios')).cuerpo).toHaveLength(8);
    const auditado = await ctx.prisma.auditoria.findFirst({
      where: { accion: 'medio.zip_subido' },
    });
    expect(auditado).not.toBeNull();

    // Más de 30 MB no entra, y quien no edita el sitio no puede subir.
    const grande = armarZip([
      ...imagenes,
      { ruta: 'extra.png', datos: Buffer.concat([png(1), png(2)]) },
    ]);
    expect((await subir(grande)).estado).toBe(413);
    const { n: ventas } = await conectar(ctx, 'ventas');
    expect((await subir(armarZip([imagenes[0]!]), ventas)).estado).toBe(403);
    expect((await subir(Buffer.from('no soy un zip'))).estado).toBe(400);
  });

  it('solo acepta imágenes y las sirve públicamente con caché larga', async () => {
    const e = await escenario();
    const pdf = await e.operador.formulario(
      '/sitio/medios',
      { textoAlternativo: 'Documento' },
      {
        campo: 'archivo',
        nombre: 'doc.png',
        tipo: 'image/png',
        contenido: Buffer.from('%PDF-1.7\n'),
      },
    );
    expect(pdf.estado).toBe(415);
    const svg = await e.operador.formulario(
      '/sitio/medios',
      { textoAlternativo: 'Logo' },
      {
        campo: 'archivo',
        nombre: 'logo.svg',
        tipo: 'image/svg+xml',
        contenido: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>'),
      },
    );
    expect(svg.estado).toBe(415);
    const sinAlt = await e.operador.formulario(
      '/sitio/medios',
      {},
      { campo: 'archivo', nombre: 'a.png', tipo: 'image/png', contenido: PNG_1X1 },
    );
    expect(sinAlt.estado).toBe(400);
    expect(
      (
        await e.ventas.formulario(
          '/sitio/medios',
          { textoAlternativo: 'x' },
          { campo: 'archivo', nombre: 'a.png', tipo: 'image/png', contenido: PNG_1X1 },
        )
      ).estado,
    ).toBe(403);

    const ok = await e.operador.formulario(
      '/sitio/medios',
      { textoAlternativo: 'Panel de NV en un teléfono' },
      { campo: 'archivo', nombre: 'panel.png', tipo: 'image/png', contenido: PNG_1X1 },
    );
    expect(ok.estado).toBe(201);
    expect(ok.cuerpo.url).toBe(`/api/v1/sitio/publico/medios/${ok.cuerpo.id}`);
    expect((await e.operador.get('/sitio/medios')).cuerpo).toHaveLength(1);

    const imagen = await new Navegador(ctx.app, null).descargar(
      `/sitio/publico/medios/${ok.cuerpo.id}`,
    );
    expect(imagen.estado).toBe(200);
    expect(imagen.cabeceras['content-type']).toBe('image/png');
    expect(imagen.cabeceras['cache-control']).toBe('public, max-age=31536000, immutable');
    expect(Buffer.compare(imagen.cuerpo, PNG_1X1)).toBe(0);

    // Un comprobante u otro archivo que no sea de la biblioteca no se sirve.
    const archivo = await ctx.prisma.medio.findUniqueOrThrow({ where: { id: ok.cuerpo.id } });
    expect(
      (await new Navegador(ctx.app).descargar(`/sitio/publico/medios/${archivo.archivoId}`)).estado,
    ).toBe(404);

    // Un bloque de imagen debe apuntar a una imagen de la biblioteca.
    const conImagen = (medioId: string) =>
      e.operador.pedir('PUT', `/sitio/paginas/${e.pagina.id}/borrador`, {
        titulo: 'Con imagen',
        bloques: [{ id: 'imagen1', tipo: 'imagen', medioId, alt: 'Panel de NV' }],
        borradorActualizadoEn: null,
      });
    expect((await conImagen('0b6f7c1e-2a3b-4c5d-8e9f-0a1b2c3d4e5f')).estado).toBe(400);
  });

  it('administración cambia la paleta y el público la ve', async () => {
    const e = await escenario();
    const publico = new Navegador(ctx.app, null);
    expect((await publico.get('/sitio/publico/tema')).cuerpo.paleta).toBe('nv');
    expect((await e.operador.get('/sitio/tema')).cuerpo.paleta).toBe('nv');
    expect((await e.admin.pedir('PUT', '/sitio/tema', { paleta: 'neon' })).estado).toBe(400);
    const r = await e.admin.pedir('PUT', '/sitio/tema', { paleta: 'esmeralda' });
    expect(r.estado).toBe(200);
    expect(r.cuerpo.actualizadoPor.nombre).toBeTruthy();
    expect((await publico.get('/sitio/publico/tema')).cuerpo.paleta).toBe('esmeralda');
    const a = await ctx.prisma.auditoria.findFirst({ where: { accion: 'tema_sitio.cambiado' } });
    expect(a?.despues).toEqual({ paleta: 'esmeralda' });
  });

  it('la temporada se ve hasta su fecha de fin y quitarla vuelve al diseño original', async () => {
    const e = await escenario();
    const publico = new Navegador(ctx.app, null);
    await e.admin.pedir('PUT', '/sitio/tema', { paleta: 'violeta' });
    expect((await publico.get('/sitio/publico/tema')).cuerpo.temporada).toBeNull();

    const hasta = new Date(Date.now() + 7 * 86_400_000).toISOString();
    const activar = { temporada: 'halloween', hasta };
    // Operación edita borradores pero no cambia el aspecto del sitio.
    expect((await e.operador.pedir('PUT', '/sitio/temporada', activar)).estado).toBe(403);
    expect(
      (await e.admin.pedir('PUT', '/sitio/temporada', { temporada: 'halloween' })).estado,
    ).toBe(400);
    expect(
      (await e.admin.pedir('PUT', '/sitio/temporada', { temporada: 'carnaval', hasta })).estado,
    ).toBe(400);
    const r = await e.admin.pedir('PUT', '/sitio/temporada', activar);
    expect(r.estado).toBe(200);
    expect(r.cuerpo.temporada).toEqual({ temporada: 'halloween', hasta, vigente: true });
    // La paleta guardada no cambia: es la que vuelve al terminar.
    expect(r.cuerpo.paleta).toBe('violeta');
    const visto = (await publico.get('/sitio/publico/tema')).cuerpo;
    expect(visto.temporada).toBe('halloween');
    expect(visto.paleta).toBe('violeta');

    // Pasada la fecha de fin, el público deja de verla sin que nadie haga nada.
    await ctx.prisma.temaSitio.update({
      where: { id: 1 },
      data: { temporadaHasta: new Date(Date.now() - 1000) },
    });
    expect((await publico.get('/sitio/publico/tema')).cuerpo.temporada).toBeNull();
    expect((await e.operador.get('/sitio/tema')).cuerpo.temporada.vigente).toBe(false);

    // «Volver al diseño original» la quita del todo.
    const q = await e.admin.pedir('PUT', '/sitio/temporada', { temporada: null });
    expect(q.estado).toBe(200);
    expect(q.cuerpo.temporada).toBeNull();
    expect(q.cuerpo.paleta).toBe('violeta');
    const acciones = await ctx.prisma.auditoria.findMany({
      where: { accion: { startsWith: 'temporada_sitio.' } },
      orderBy: { fecha: 'asc' },
      select: { accion: true },
    });
    expect(acciones.map((x) => x.accion)).toEqual([
      'temporada_sitio.activada',
      'temporada_sitio.quitada',
    ]);
  });
});

describe('contacto del sitio y métodos de pago públicos', () => {
  it('sin configurar no hay contacto; administración lo guarda y el público lo ve', async () => {
    const e = await escenario();
    const publico = new Navegador(ctx.app, null);
    expect((await publico.get('/sitio/publico/tema')).cuerpo.contacto).toEqual({
      whatsapp: null,
      canalWhatsapp: null,
      instagram: null,
      tiktok: null,
      correo: null,
    });

    const contacto = {
      whatsapp: '+58 (414) 123-4567',
      canalWhatsapp: 'https://whatsapp.com/channel/0029VaNvStreaming',
      instagram: 'https://www.instagram.com/nvstreaming',
      tiktok: '',
      correo: ' Soporte@NV-Streaming.com ',
    };
    // Operación edita borradores pero no cambia el contacto del sitio.
    expect((await e.operador.pedir('PUT', '/sitio/contacto', contacto)).estado).toBe(403);
    const r = await e.admin.pedir('PUT', '/sitio/contacto', contacto);
    expect(r.estado).toBe(200);
    const esperado = {
      whatsapp: '584141234567',
      canalWhatsapp: 'https://whatsapp.com/channel/0029VaNvStreaming',
      instagram: 'https://www.instagram.com/nvstreaming',
      tiktok: null,
      correo: 'soporte@nv-streaming.com',
    };
    expect(r.cuerpo.contacto).toEqual(esperado);
    expect((await publico.get('/sitio/publico/tema')).cuerpo.contacto).toEqual(esperado);
    const a = await ctx.prisma.auditoria.findFirst({
      where: { accion: 'contacto_sitio.cambiado' },
    });
    expect(a?.despues).toEqual(esperado);
  });

  it('valida cada campo con un mensaje claro', async () => {
    const e = await escenario();
    const r = await e.admin.pedir('PUT', '/sitio/contacto', {
      whatsapp: '0414-123',
      canalWhatsapp: 'https://evil.example/whatsapp.com',
      instagram: 'http://instagram.com/nv',
      tiktok: 'javascript:alert(1)',
      correo: 'no-es-correo',
    });
    expect(r.estado).toBe(400);
    expect(Object.keys(r.cuerpo.error.campos).sort()).toEqual([
      'canalWhatsapp',
      'correo',
      'instagram',
      'tiktok',
      'whatsapp',
    ]);
    expect(r.cuerpo.error.campos.whatsapp[0]).toMatch(/código de país/);
  });

  it('nombra los métodos de cobro activos sin sus datos de pago', async () => {
    const e = await escenario();
    const crear = (nombre: string, moneda: string, extra: Record<string, unknown> = {}) =>
      e.admin.post('/finanzas/metodos-cobro', {
        nombre,
        moneda,
        instrucciones: 'Cuenta 0102-0000-00 a nombre de NV',
        ...extra,
      });
    expect((await crear('Pago Móvil', 'VES', { orden: 1 })).estado).toBe(201);
    expect((await crear('Zelle', 'USD', { orden: 2 })).estado).toBe(201);
    expect((await crear('Pago Móvil', 'VES', { orden: 3 })).estado).toBe(201);
    const inactivo = await crear('Efectivo', 'USD', { orden: 4 });
    await e.admin.patch(`/finanzas/metodos-cobro/${inactivo.cuerpo.id}`, { activo: false });

    const r = await new Navegador(ctx.app, null).get('/sitio/publico/tema');
    expect(r.cuerpo.metodosPago).toEqual([
      { nombre: 'Pago Móvil', moneda: 'VES' },
      { nombre: 'Zelle', moneda: 'USD' },
    ]);
    expect(JSON.stringify(r.cuerpo)).not.toContain('0102');
  });
});

describe('cifras de las Políticas y términos', () => {
  it('dice lo que la API tiene configurado, sin sesión, y calla lo que está apagado', async () => {
    const publico = new Navegador(ctx.app, null);
    const r = await publico.get('/sitio/publico/politicas');
    expect(r.estado).toBe(200);
    expect(r.cuerpo).toEqual({
      // Sin HTTPS la cookie no lleva el prefijo __Host-.
      cookieSesion: 'nv_sesion',
      sesionHoras: ctx.entorno.SESION_DURACION_HORAS,
      sesionInactividadMinutos: ctx.entorno.SESION_INACTIVIDAD_MINUTOS,
      comprobanteMaxMb: ctx.entorno.COMPROBANTE_MAX_MB,
      revelarCodigos: { maximo: 30, ventanaSegundos: 3600 },
      reportarRecargas: { maximo: 10, ventanaSegundos: 3600 },
      recordatorioDias: AUTOMATIZACIONES.recordatorio_vencimiento.parametrosPorDefecto.diasAntes,
      avisoGracia: true,
      avisoSuspension: true,
      avisoReactivacion: true,
      avisoVenceHoy: false,
      corteAutomaticoHora: null,
      creditoRevendedor: null,
      whatsappPropio: false,
      datosPorWhatsApp: false,
      telegram: false,
      datosPorTelegram: false,
      reintentosCobroDias: AUTOMATIZACIONES.cobro_automatico.parametrosPorDefecto.reintentosDias,
    });

    await ctx.prisma.automatizacion.update({
      where: { tipo: 'recordatorio_vencimiento' },
      data: { parametros: { diasAntes: [5, 2], hora: 9 } },
    });
    await ctx.prisma.automatizacion.updateMany({
      where: { tipo: { in: ['cobro_automatico', 'aviso_recuperacion'] } },
      data: { activa: false },
    });
    const cambiado = await publico.get('/sitio/publico/politicas');
    expect(cambiado.cuerpo.recordatorioDias).toEqual([5, 2]);
    expect(cambiado.cuerpo.avisoReactivacion).toBe(false);
    expect(cambiado.cuerpo.reintentosCobroDias).toBeNull();
  });
});
