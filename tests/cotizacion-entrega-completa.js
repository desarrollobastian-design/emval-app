/* Regresión: una cotización sin folio o sin una HS requerida no sale al cliente.
   Ejecuta las funciones de index.html con Firestore, Cloudinary y correo simulados.
   Uso: node tests/cotizacion-entrega-completa.js index.html */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const src = fs.readFileSync(process.argv[2] || 'index.html', 'utf8').replace(/\r\n/g, '\n');

function codigo(nombre) {
  const inicio = new RegExp('^(?:async )?function ' + nombre + '\\(', 'm').exec(src);
  if (!inicio) return '';
  return src.slice(inicio.index, src.indexOf('\n}', inicio.index) + 2);
}

function montar(nombres, salida, entorno) {
  return new Function(...Object.keys(entorno), nombres.map(codigo).join('\n') + '\nreturn ' + salida)(...Object.values(entorno));
}

const cot = { id: 'ct1', local: 'LOCAL PRUEBA', fecha: '24-11-2026', total: 50000,
  numeroCotizacion: '1122605', pdfUrl: 'https://archivos.ejemplo.cl/ct1.pdf' };
const hoja = { url: 'https://archivos.ejemplo.cl/hs1.pdf', nombre: 'HS - 912345.pdf' };
const esPDF = url => /^https:\/\/archivos\.ejemplo\.cl\//.test(url || '');

function correo() {
  const enviados = [], avisos = [];
  const enviar = montar(['_validarFoliosCotizaciones', '_prepararEntregaCotizaciones', '_procesarEnvioCotizaciones'],
    '_procesarEnvioCotizaciones', {
      _avisar: async msg => avisos.push(msg), toast() {}, console, emailjs: {},
      _asegurarPDFCotizacion: async c => c.pdfUrl,
      _pdfCotObsoleto: () => false, generarPDFCotizacionGuardada: async () => '',
      _esPDFCompartible: esPDF, _obtenerHojaDeCot: async c => c.hoja || null,
      _fechaCortaCot: () => '', _estadoReemisionCot: () => ({}), _urlDescargaCot: c => c.pdfUrl,
      _urlPDFDescarga: url => url, _escaparHtmlCorreo: s => s, _asuntoCotizaciones: () => 'Cotización de prueba',
      _pesoCorreo: () => 1, _tramosPorPeso: n => [[0, n]], _CORREOS_TRAMO_BYTES: 50000,
      _CORREOS_ESPACIO_MS: 0, window: {}, _enviarCorreoConDetalle: async (p, opts) => {
        enviados.push({ p, post: opts.post }); return { ok: true };
      }, document: { querySelectorAll: () => [] }, actualizarBarraAcciones() {}, cargarCarpetas: async () => {},
      _error() {}
    });
  return { enviar: cots => enviar(cots, ['destino@ejemplo.cl'], ''), enviados, avisos };
}

function dbFalsa(docs) {
  const escrituras = [];
  const ref = (col, id) => ({ path: `${col}/${id}` });
  const snapshot = path => ({ id: path.split('/').at(-1), exists: !!docs[path], data: () => docs[path] });
  let pendientes = Promise.resolve();
  const db = {
    collection: col => ({
      doc: id => ({ ...ref(col, id), get: async () => snapshot(ref(col, id).path) }),
      where: (campo, op, valor) => ({ limit: () => ({ get: async () => ({
        docs: Object.keys(docs).filter(p => p.startsWith(col + '/') && docs[p][campo] === valor).map(snapshot)
      }) }) })
    }),
    runTransaction(fn) {
      const turno = pendientes.then(async () => {
        const cambios = [];
        const r = await fn({ get: async r => snapshot(r.path),
          set: (r, d) => cambios.push([r.path, d]),
          update: (r, d) => { assert.ok(docs[r.path]); cambios.push([r.path, d]); } });
        for (const [p, d] of cambios) { docs[p] = { ...docs[p], ...d }; escrituras.push([p, d]); }
        return r;
      });
      pendientes = turno.catch(() => {});
      return turno;
    }
  };
  return { db, escrituras };
}

async function main() {
  const fallos = [];
  async function medir(nombre, prueba) {
    try { await prueba(); console.log('✓ ' + nombre); }
    catch(e) { fallos.push(nombre + ': ' + e.message); console.error('✗ ' + fallos.at(-1)); }
  }

  await medir('Cotización completa y previa sin trabajo llegan al correo', async () => {
    const r = correo();
    await r.enviar([{ ...cot, otNumero: 912345, hoja }, { ...cot, id: 'previa', numeroCotizacion: '1122606', tipoCot: 'previa' }]);
    assert.equal(r.enviados.length, 1, 'control: ningún correo llegó al espía');
    assert.match(r.enviados[0].p.trabajo, /Descargar HS/);
    assert.equal((r.enviados[0].p.trabajo.match(/Descargar HS/g) || []).length, 1);
  });

  await medir('Con folio vacío, repetido o una HS requerida ausente salen cero correos', async () => {
    const pendientes = [
      [{ ...cot, numeroCotizacion: '' }],
      [cot, { ...cot, id: 'duplicada' }],
      [{ ...cot, otNumero: 912345 }],
      [{ ...cot, otCompletadaNumero: '912345', tipoCot: 'previa' }],
      [{ ...cot, pdfUrl: '' }]
    ];
    for (const lote of pendientes) {
      const r = correo();
      await r.enviar(lote);
      assert.equal(r.enviados.length, 0, 'se envió una entrega incompleta');
      assert.equal(r.avisos.length, 1, 'el operador debe recibir la causa');
    }
  });

  await medir('Asignar folio conserva los precios, reusa el folio y rechaza el duplicado de otra CT', async () => {
    const docs = {
      'contadores/cot_021226': { n: 10 },
      'cotizaciones/ct1': { ...cot, otId: 'ot1', numeroCotizacion: '' },
      'cotizaciones/ct2': { ...cot, otId: 'ot1', numeroCotizacion: '' },
      'ordenes/ot1': { cotizacionId: 'ct1', cotizacionNumero: '' }
    };
    const { db } = dbFalsa(docs);
    const reservar = montar(['_asignarNumeroCotizacion', '_cotPdfCaduco'], '_asignarNumeroCotizacion', {
      _fechaCodigoHoy: () => '021226', _conTimeout: p => p, console
    });
    const res = await Promise.all([reservar(db, 'ct1'), reservar(db, 'ct1')]);
    assert.equal(res[0].numeroCotizacion, '2122611');
    assert.equal(res[1].numeroCotizacion, res[0].numeroCotizacion);
    assert.equal(docs['contadores/cot_021226'].n, 11);
    assert.equal(docs['cotizaciones/ct1'].total, cot.total);
    assert.equal(docs['cotizaciones/ct1'].pdfUrl, '', 'la versión anterior debe regenerarse');
    assert.equal(docs['ordenes/ot1'].cotizacionNumero, res[0].numeroCotizacion);
    assert.equal((await reservar(db, 'ct2')).vinculoInvalido, true);
    assert.equal(docs['contadores/cot_021226'].n, 11);
  });

  await medir('Guardar exige un folio y conserva los datos para reintentar', async () => {
    let contadorDisponible = false;
    const guardadas = [], pantallas = [], avisos = [], pdfs = [];
    const firestore = Object.assign(() => ({ collection: () => ({ add: async datos => {
      guardadas.push(datos);
      return { id: 'ct1' };
    } }) }), { FieldValue: { serverTimestamp: () => 1 } });
    const formulario = { local: cot.local, esPrevia: true };
    const guardar = montar(['guardarCotizacion'], 'guardarCotizacion', {
      window: { firebase: { firestore } }, cotizacionActual: formulario, itemsCot: [{ desc: 'Revisión', qty: 1, precio: 50000 }],
      _asignarNumeroCotizacion: async () => ({ fechaCodigo: '021226', numeroCotizacion: contadorDisponible ? '2122611' : '', numeroProvisorio: !contadorDisponible }),
      _conTimeout: p => p, _bloquear: () => () => {}, document: { getElementById: () => ({ value: 'Prueba' }) },
      _localSinCadena: s => s, calcTotalCot: () => ({ total: 50000 }), toast: msg => avisos.push(msg),
      go: pantalla => pantallas.push(pantalla), cargarOTsSupervisor() {},
      generarPDFCotizacionGuardada: async datos => { pdfs.push(datos); return ''; }, console, _esTimeout: () => false
    });
    await guardar();
    assert.equal(guardadas.length, 0, 'se escribió una CT sin folio');
    assert.equal(pdfs.length, 0);
    assert.equal(pantallas.length, 0, 'salió del formulario antes de guardar');
    assert.match(avisos[0], /pendiente de guardar/);

    contadorDisponible = true;
    await guardar();
    assert.equal(guardadas.length, 1, 'el reintento debe guardar una sola CT');
    assert.equal(guardadas[0].numeroCotizacion, '2122611');
    assert.equal(guardadas[0].total, 50000);
    assert.equal(guardadas[0].items[0].desc, 'Revisión');
    assert.equal(pdfs[0].numeroCotizacion, '2122611');
  });

  await medir('Cambiar de formulario durante la reserva no guarda el folio en otra cotización', async () => {
    let liberar;
    const pendiente = new Promise(resolve => { liberar = resolve; });
    const escrituras = [];
    const window = { _editandoCotizacionId: 'ct-a', firebase: { firestore: () => ({ collection: () => ({
      doc: id => ({ update: async datos => escrituras.push([id, datos]) })
    }) }) } };
    const api = montar(['guardarCotizacion'], `{ guardar: guardarCotizacion, cambiar: function() {
      cotizacionActual = { local: 'LOCAL B', esPrevia: true };
      window._editandoCotizacionId = 'ct-b';
    } }`, {
      window, cotizacionActual: { local: 'LOCAL A', esPrevia: true }, itemsCot: [], console,
      _asignarNumeroCotizacion: () => pendiente, _conTimeout: p => p, _bloquear: () => () => {},
      document: { getElementById: () => ({ value: 'Prueba' }) },
      _localSinCadena: s => s, calcTotalCot: () => ({}), toast() {}, go() {}, cargarOTsSupervisor() {},
      generarPDFCotizacionGuardada: async () => ''
    });
    const guardando = api.guardar();
    api.cambiar();
    liberar({ fechaCodigo: '021226', numeroCotizacion: '2122611', numeroProvisorio: false });
    await guardando;
    assert.deepEqual(escrituras, []);
    assert.equal(window._editandoCotizacionId, 'ct-b');
  });

  await medir('Se publica el PDF firmado del respaldo exacto, incluso si el POST pierde su respuesta', async () => {
    const vista = 'https://desarrollobastian-design.github.io/emval-app/?pdf=backup-1';
    const pdfData = 'data:application/pdf;filename=generated.pdf;base64,JVBERi0xLjQKJSVFT0Y=';
    const docs = {
      'ordenes/ot1': { numero: 912345, local: cot.local, firmada: true, tipo: 'correctivo', pdfUrl: vista },
      'pdfs/backup-1': { otClientId: 'ot1', otNumero: 912345, local: cot.local, pdfData },
      'pdfs/backup-viejo': { otClientId: 'ot1', otNumero: 912345, local: cot.local, pdfUrlCloudinary: 'https://archivos.ejemplo.cl/hs-vieja.pdf' }
    };
    const { db, escrituras } = dbFalsa(docs);
    let subidas = 0;
    const obtener = montar(['_numOTComparable', '_urlHojaMasReciente', '_idRespaldoHoja', '_publicarRespaldoHoja', '_obtenerHojaDeCot'], '_obtenerHojaDeCot', {
      window: { _firebaseReady: true, firebase: { firestore: () => db } },
      _conTimeout: p => p, _normTexto: s => String(s || '').toLowerCase(), _localCanonico: s => s,
      _esPDFCompartible: esPDF, _pdfDeOT: o => o.pdfUrlCloudinary || o.pdfUrl || '',
      _datosHojaConCot: o => o, _nombrePDFHoja: () => hoja.nombre, _nombrePublicIdPDF: () => 'HS-prueba.pdf',
      _urlPDFSiYaEsta: async () => subidas ? hoja.url : '', _subirPDFaCloudinary: async data => {
        assert.equal(data, pdfData);
        subidas++;
        return null;
      }, console
    });
    assert.equal((await obtener({ ...cot, otId: 'ot1', otNumero: 912345 }, true))?.url, hoja.url);
    assert.equal(subidas, 1);
    assert.equal(docs['ordenes/ot1'].pdfUrl, vista);
    assert.equal(docs['pdfs/backup-1'].pdfData, pdfData);
    assert.equal(docs['pdfs/backup-1'].pdfUrlCloudinary, hoja.url);
    assert.equal(escrituras.length, 2);
  });

  assert.equal(fallos.length, 0, 'fallaron ' + fallos.length + ' regresiones');
}

main().catch(e => { console.error(e.message); process.exitCode = 1; });
