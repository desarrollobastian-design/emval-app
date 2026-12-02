/* Prueba de regresion — un correo demasiado grande no es "se acabó la cuota".

   Caso Pedro, 01-12-2026, 14:08: marco 34 cotizaciones, apreto "Enviar email" y la app le dijo
   "El correo está caído: se acabó la cuota de correos del servicio". La cuota tenia margen (panel
   de EmailJS revisado el 24-11). La app armaba UN correo con las 34 tarjetas: medido
   con el codigo real, 53-62 KB, contra el tope de 50 KB que publica EmailJS. El rechazo de tamaño
   dice "limit"/"exceed", y `_clasificarErrorCorreo` lo tomaba por cuota: detenia 6 h la cola del
   telefono y mandaba a Pedro a esperar a un servicio que no estaba caido.

   Ejecuta el codigo REAL de index.html (la cola completa, el clasificador y
   `_procesarEnvioCotizaciones`) contra un EmailJS simulado que rechaza lo que pasa de 50 KB.

   ⚠️ SUPUESTO: el texto con que EmailJS rechaza un correo grande NO esta documentado (01-12-2026).
   Se usa uno plausible con "limit" y "exceed" —las palabras que disparaban el error—. El arreglo
   no depende de el: la guardia de `_emailjsSend` ataja el correo grande antes de la red.

   Uso:  node tests/correo-grande-no-es-cuota.js index.html   (desde la raiz del repo)
   Sale 0 si pasa; 1 si un correo grande vuelve a detener la cola o a quedar sin enviar. */

const fs = require('fs');
const src = fs.readFileSync(process.argv[2] || 'index.html', 'utf8').split('\r\n').join('\n');

function extraer(desde, hasta) {
  const i = src.indexOf(desde);
  if (i < 0) throw new Error('No se encontro: ' + desde);
  const j = src.indexOf(hasta, i);
  if (j < 0) throw new Error('No se encontro el fin de: ' + desde);
  return src.slice(i, j);
}
function funcion(nombre) {
  const m = new RegExp('\\n(async )?function ' + nombre + '\\(').exec(src);
  if (!m) throw new Error('No se encontro ' + nombre);
  const fin = src.indexOf('\n}\n', m.index + 1);
  return src.slice(m.index + 1, fin + 2);
}

const codCola = extraer('const _CORREOS_KEY =', '// Reintento manual desde la barra');
const helpers = ['_fechaCortaCot', '_estadoReemisionCot', '_urlDescargaCot', '_urlPDFDescarga',
  '_nombreAdjuntoSeguro', '_urlPDFSinNombre', '_nombrePDFCot', '_nombreDocumento', '_cecoDocumento',
  '_trabajoDocumento', '_recortarPalabras', '_escaparHtmlCorreo', '_asuntoCotizaciones',
  '_procesarEnvioCotizaciones'].concat(src.includes('async function _prepararEntregaCotizaciones(')
    ? ['_prepararEntregaCotizaciones', '_validarFoliosCotizaciones', '_asegurarPDFCotizacion', '_esPDFCompartible']
    : []).map(funcion).join('\n');

// ── EmailJS simulado ────────────────────────────────────────────────────────────────────────────
class EmailJSResponseStatus { constructor(status, text) { this.status = status; this.text = text; } }
const LIMITE_SERVIDOR = 50 * 1024;
const TEXTO_TAMANO = 'Variables size limit exceeded. The maximum allowed variables size is 50Kb';  // SUPUESTO
const TEXTO_CUOTA = 'Monthly request quota exceeded';   // el real, verificado el 04-08-2026

function montar() {
  const store = {};
  const requests = [];     // params de cada request que llego al "servidor"
  const aceptados = [];    // params de cada correo que el "servidor" acepto
  const avisos = [];       // lo que se le mostro a la persona (_avisar / _error / toast)
  let esperas = 0;
  const sandbox = {
    localStorage: {
      getItem: k => (k in store ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); },
      removeItem: k => { delete store[k]; }
    },
    navigator: { onLine: true },
    emailjs: {
      async send(service, template, params) {
        requests.push(params);
        if (Buffer.byteLength(JSON.stringify(params), 'utf8') > LIMITE_SERVIDOR) {
          throw new EmailJSResponseStatus(400, TEXTO_TAMANO);
        }
        aceptados.push(params);
        return { status: 200, text: 'OK' };
      }
    },
    // La espera entre correos (1,1 s) se cuenta y se acorta; la guardia de 20 s queda como es.
    setTimeout: (fn, ms) => { if (ms > 0 && ms < 5000) { esperas++; return setTimeout(fn, 0); } return setTimeout(fn, ms); },
    clearTimeout: id => clearTimeout(id),
    console: { log() {}, warn() {}, error() {} },
    toast: m => avisos.push(String(m)),
    _avisar: (m, o) => avisos.push(((o && o.titulo) ? o.titulo + ': ' : '') + String(m)),
    _error: (q, e, m) => avisos.push('ERROR ' + q + ': ' + (m || '')),
    actualizarIndicadorPendientes() {},
    _reportarEstadoCorreos() {},
    _tecnicoActual: () => 'Pedro Arce M',
    document: { querySelectorAll: () => [] },
    actualizarBarraAcciones() {},
    cargarCarpetas: async () => {},
    _pdfCotObsoleto: () => false,
    generarPDFCotizacionGuardada: async () => '',
    _camposPDFCot: () => ({}),
    _obtenerHojaDeCot: async c => c._hs || null,
    _cecoDe: d => String((d && (d.ceco || d.centro)) || ''),
    _MESES_DOC: ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'],
    window: {
      _firebaseReady: true,
      _updates: [],
      EMAILJS_COT_SERVICE: 'service_cot', EMAILJS_COT_TEMPLATE: 'template_cot',
      firebase: {
        firestore: Object.assign(function () {
          return { collection: col => ({ doc: id => ({ update: async data => { sandbox.window._updates.push({ col, id, data }); } }) }) };
        }, { FieldValue: { arrayUnion: function () { return { arrayUnion: Array.from(arguments) }; } } })
      }
    }
  };
  const nombres = Object.keys(sandbox);
  const api = new Function(...nombres, codCola + '\n' + helpers + `
    return {
      clasificar: _clasificarErrorCorreo,
      detalle: _enviarCorreoConDetalle,
      encolar: _encolarCorreo,
      sincronizar: sincronizarCorreosPendientes,
      cola: _cargarCorreosPendientes,
      bloqueo: _cargarBloqueoCorreos,
      bloqueoVigente: _bloqueoCorreosVigente,
      enviarCots: _procesarEnvioCotizaciones,
      BLOQUEO_KEY: _CORREOS_BLOQUEO_KEY,
      MAX: (typeof _CORREOS_MAX_BYTES !== 'undefined') ? _CORREOS_MAX_BYTES : LIMITE_SERVIDOR_SIN_GUARDIA
    };
  `.replace('LIMITE_SERVIDOR_SIN_GUARDIA', String(LIMITE_SERVIDOR)))(...nombres.map(n => sandbox[n]));
  return { api, store, requests, aceptados, avisos, updates: sandbox.window._updates, esperas: () => esperas };
}

// 34 cotizaciones como las de la captura (mismo tamaño de tarjeta; datos de prueba), con HS y descripcion.
function cotizaciones(n) {
  const l = [];
  for (let i = 0; i < n; i++) {
    const num = String(1122600 + i);
    l.push({
      id: 'cot_' + i, local: i % 2 ? 'UNIMARC PRUEBA' : 'ALVI PRUEBA', fecha: '25-11-2026', centro: '745',
      nombreServicio: 'Destape piletas y cámara',
      descripcionTrabajo: 'Asistencia por piletas tapadas en sector Venta Asistida. Se realiza destape de cámara, cambio de sifón y prueba de escurrimiento con el encargado del local.',
      numeroCotizacion: num, total: 108800 + i * 1000, otNumero: String(400000 + i), tecnico: 'Supervisor Prueba',
      pdfUrl: 'https://res.cloudinary.com/emvalprueba/raw/upload/v1732551234/emval/cotizaciones/CT_' + num + '_ceco_0745_Destape_piletas_y_camara_mi36ouk.pdf',
      pdfGeneradoEn: Date.parse('2026-11-25T12:00:00Z'),
      _hs: { url: 'https://res.cloudinary.com/emvalprueba/raw/upload/v1732551299/emval/pdfs/0745-HS_' + (400000 + i) + '_mi36ouk.pdf',
             nombre: 'HS - ' + (400000 + i) + ' - CT ' + num + ' - ceco 0745 - Destape piletas y camara.pdf' }
    });
  }
  return l;
}

const fallos = [];
function chequear(ok, detalle) { if (!ok) fallos.push('  ✗ ' + detalle); return ok; }
const peso = p => Buffer.byteLength(JSON.stringify(p), 'utf8');

(async () => {
  // Linea de control: si el guion muere a medias, no puede parecer que aprobo.
  let llegoAlFinal = false;

  // ── 1 · Clasificacion: tamaño no es cuota, y la cuota sigue siendo cuota ─────────────────────
  {
    const { api } = montar();
    const c = e => api.clasificar(e).clase;
    chequear(c(new EmailJSResponseStatus(400, TEXTO_TAMANO)) === 'tamano',
      '1) un 4xx que habla del TAMAÑO ("size limit exceeded") se clasifica "' + c(new EmailJSResponseStatus(400, TEXTO_TAMANO)) +
      '": "cuota" detiene la cola 6 h y le dice al usuario que el servicio esta caido (caso Pedro 01-12)');
    chequear(c(new EmailJSResponseStatus(413, 'Payload Too Large')) === 'tamano', '1) un 413 no se clasifica "tamano"');
    chequear(c(new EmailJSResponseStatus(426, TEXTO_CUOTA)) === 'cuota', '1) el 426 real de cuota dejo de ser "cuota"');
    chequear(c(new EmailJSResponseStatus(429, 'Too Many Requests')) === 'cuota', '1) el 429 dejo de ser "cuota"');
    chequear(c(new EmailJSResponseStatus(400, 'Monthly limit exceeded')) === 'cuota', '1) un texto de limite MENSUAL dejo de ser "cuota"');
    chequear(c(new EmailJSResponseStatus(403, 'Forbidden')) === 'cuenta', '1) un 403 dejo de ser "cuenta"');
    chequear(c(new TypeError('Failed to fetch')) === 'red', '1) un fallo de red dejo de ser "red"');
    console.log('1) Tamaño no se confunde con cuota: ' + (fallos.length ? '✗' : '✓'));
  }

  // ── 2 · Pedro envia 34 cotizaciones a 2 destinatarios: TODO llega, nada se detiene ────────────
  {
    const n0 = fallos.length;
    const ctx = montar();
    const cots = cotizaciones(34);
    const emails = ['supervisor.prueba@ejemplo.cl', 'copias.prueba@ejemplo.cl'];
    await ctx.api.enviarCots(cots, emails, 'Quedan atentos a la HES de noviembre');
    const b = ctx.api.bloqueo();
    chequear(!b, '2) la cola quedo DETENIDA (' + (b && b.clase) + ') tras enviar 34 cotizaciones: es el "se acabó la cuota" de Pedro');
    chequear(!ctx.avisos.some(a => /cuota|está caído/i.test(a)),
      '2) se le dijo al usuario que el correo esta caido o sin cuota: ' + ctx.avisos.filter(a => /cuota|caído/i.test(a)).join(' | '));
    const porDest = {};
    ctx.aceptados.forEach(p => { (porDest[p.email_admin] = porDest[p.email_admin] || []).push(p); });
    emails.forEach(em => {
      const recibidas = [].concat.apply([], (porDest[em] || []).map(p => (p.trabajo.match(/N° cotización: (\d+)/g) || []).map(x => x.replace(/\D/g, ''))));
      const faltan = cots.filter(c => recibidas.indexOf(c.numeroCotizacion) < 0).map(c => c.numeroCotizacion);
      chequear(!faltan.length, '2) a ' + em + ' no le llegaron ' + faltan.length + ' de 34 cotizaciones');
      chequear(recibidas.length === 34, '2) a ' + em + ' le llegaron ' + recibidas.length + ' tarjetas (se esperaban 34, sin repetir)');
    });
    chequear(ctx.requests.every(p => peso(p) <= LIMITE_SERVIDOR),
      '2) se mando un request de ' + Math.max.apply(null, ctx.requests.map(peso)) + ' bytes: pasa el tope del servidor');
    const partes = (porDest[emails[0]] || []).length;
    chequear(partes >= 2, '2) 34 cotizaciones salieron en ' + partes + ' correo(s): no caben en uno');
    chequear((porDest[emails[0]] || []).every((p, i) => p.asunto.indexOf('correo ' + (i + 1) + ' de ' + partes) > 0),
      '2) el asunto no dice "correo N de M": el supervisor no sabe que le faltan correos');
    chequear((porDest[emails[0]] || []).every(p => p.trabajo.indexOf('Quedan atentos a la HES de noviembre') > 0),
      '2) el comentario del administrador no va en todos los correos');
    chequear((porDest[emails[0]] || []).every(p => p.trabajo.indexOf('son 34 cotizaciones en total') > 0),
      '2) cada correo tiene que decir cuantas son en total');
    chequear(ctx.esperas() >= (partes * emails.length) - 1,
      '2) los correos salen sin espacio entre si: EmailJS acepta 1 por segundo y un 429 detiene la cola');
    // Cada cotizacion queda marcada como enviada una vez por destinatario, por el correo que la llevo.
    const marcadas = {};
    ctx.updates.forEach(u => { marcadas[u.id] = (marcadas[u.id] || 0) + 1; });
    chequear(cots.every(c => marcadas[c.id] === emails.length),
      '2) no todas las cotizaciones quedaron marcadas como enviadas una vez por destinatario: ' +
      cots.filter(c => marcadas[c.id] !== emails.length).length + ' mal marcadas');
    chequear(!ctx.api.cola().length, '2) quedaron ' + ctx.api.cola().length + ' aviso(s) en la cola tras un envio que salio entero');
    console.log('2) 34 cotizaciones llegan enteras, en ' + partes + ' correos por destinatario: ' + (fallos.length === n0 ? '✓' : '✗'));
  }

  // ── 3 · Un correo que no cabe se rinde SOLO: ni gasta request ni detiene a los demas ─────────
  {
    const n0 = fallos.length;
    const ctx = montar();
    const grande = { email_admin: 'supervisor.prueba@ejemplo.cl', asunto: '34 cotizaciones · viejo', ot_numero: '1', trabajo: 'x'.repeat(56 * 1024) };
    const opts = { service: 'service_cot', template: 'template_cot' };
    const r = await ctx.api.detalle(grande, opts);
    chequear(!r.ok && r.err && r.err.clase === 'tamano', '3) el correo grande no volvio como "tamano" (' + (r.err && r.err.clase) + ')');
    chequear(!r.bloqueo && !ctx.api.bloqueo(), '3) el correo grande DETUVO la cola');
    chequear(ctx.requests.length === 0, '3) el correo grande llego al servidor (' + ctx.requests.length + ' request): gasta cuota para un rechazo seguro');
    const item = ctx.api.cola()[0];
    chequear(item && item.fallido === true, '3) el correo grande no quedo guardado y rendido en la cola (ningun aviso se pierde, y no se reintenta solo)');
    chequear(item && /muy grande/i.test(item.ultimoError || '') && String(item.ultimoError).length <= 120,
      '3) la barra no dice por que no salio, o el motivo no cabe en sus 120 caracteres: "' + (item && item.ultimoError) + '"');
    // Despues, un aviso normal sale sin problema.
    const r2 = await ctx.api.detalle({ email_admin: 'local.prueba@ejemplo.cl', ot_numero: '777', trabajo: 'OT completada' }, {});
    chequear(r2.ok, '3) despues del correo grande, un aviso normal no salio');
    console.log('3) El correo grande se rinde solo y el resto sale: ' + (fallos.length === n0 ? '✓' : '✗'));
  }

  // ── 4 · Lo que quedo en el telefono de Pedro: cola con los grandes + bloqueo de "cuota" ───────
  {
    const n0 = fallos.length;
    const ctx = montar();
    const opts = { service: 'service_cot', template: 'template_cot' };
    // Asi lo dejo la version anterior: los avisos grandes encolados y el bloqueo guardado como cuota.
    ctx.api.encolar({ email_admin: 'supervisor.prueba@ejemplo.cl', asunto: '34 cotizaciones · A', ot_numero: '1', trabajo: 'x'.repeat(56 * 1024) }, '400 ' + TEXTO_TAMANO, opts);
    ctx.api.encolar({ email_admin: 'admin.prueba@ejemplo.cl', asunto: '34 cotizaciones · A', ot_numero: '1', trabajo: 'x'.repeat(56 * 1024) }, '400 ' + TEXTO_TAMANO, opts);
    ctx.api.encolar({ email_admin: 'local.prueba@ejemplo.cl', ot_numero: '9001', trabajo: 'OT completada' }, 'sin conexión', {});
    ctx.store[ctx.api.BLOQUEO_KEY] = JSON.stringify({ clase: 'cuota', status: 400, texto: TEXTO_TAMANO, desde: Date.now(), reintentarDespues: Date.now() + 6 * 3600e3 });
    chequear(!ctx.api.bloqueoVigente(), '4) el bloqueo de "cuota" que en realidad era un correo grande sigue deteniendo la cola 6 h');
    await ctx.api.sincronizar();
    const cola = ctx.api.cola();
    chequear(ctx.aceptados.some(p => p.ot_numero === '9001'), '4) el aviso normal que esperaba detras de los grandes no salio');
    chequear(cola.length === 2 && cola.every(c => c.fallido), '4) los 2 correos grandes no quedaron rendidos y visibles (' + JSON.stringify(cola.map(c => c.fallido)) + ')');
    chequear(!ctx.requests.some(p => peso(p) > LIMITE_SERVIDOR), '4) la cola volvio a mandarle al servidor un correo grande');
    chequear(!ctx.api.bloqueo(), '4) la cola quedo detenida de nuevo');
    // Un bloqueo de cuota DE VERDAD no se toca.
    const ctx2 = montar();
    ctx2.store[ctx2.api.BLOQUEO_KEY] = JSON.stringify({ clase: 'cuota', status: 426, texto: TEXTO_CUOTA, desde: Date.now(), reintentarDespues: Date.now() + 6 * 3600e3 });
    chequear(!!ctx2.api.bloqueoVigente(), '4) la migracion borro un bloqueo de cuota REAL (426): la cola volveria a quemar la cuenta');
    console.log('4) El telefono de Pedro se destraba solo y el bloqueo real se respeta: ' + (fallos.length === n0 ? '✓' : '✗'));
  }

  llegoAlFinal = true;
  if (!llegoAlFinal || fallos.length) {
    console.error('\n✗ UN CORREO GRANDE SE SIGUE LEYENDO COMO "SE ACABO LA CUOTA":\n');
    console.error(fallos.join('\n'));
    console.error('\n' + fallos.length + ' fallo(s).');
    process.exit(1);
  }
  console.log('\n✓ Un correo grande se parte o se rinde solo; la cola y la cuota no se tocan.');
})().catch(e => { console.error('✗ La prueba murio a medias: ' + (e && e.stack || e)); process.exit(1); });
