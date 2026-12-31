/* Prueba de regresion — un aviso no se pierde si la app muere a mitad del cierre.

   EL CASO (OT #411801, 30-12-2026, en un iPhone). Medido en el panel de EmailJS: el
   correo al local salio OK y la copia a administracion nunca llego a EmailJS. Habia cuota y el
   PDF subio. HIPOTESIS, no confirmada: el tecnico cerro la app entre un envio y el otro. El hueco
   si se ve en el codigo: la cola solo guardaba lo que FALLABA.

   Corre TAL CUAL el `guardarYEnviarPDF` y la cola de index.html, con reloj falso. Cada "pagina"
   es una carga nueva del codigo sobre el mismo localStorage; la que muere se abandona con su
   promesa colgada.

   Uso:  node tests/aviso-no-se-pierde-al-cerrar-la-app.js index.html   (desde la raiz del repo)
   Sale 0 si ningun aviso se pierde ni se duplica; 1 si alguna garantia se cayo. */

const fs = require('fs');
const src = fs.readFileSync(process.argv[2] || 'index.html', 'utf8').replace(/\r\n/g, '\n');

function extraer(desde, hasta) {
  const i = src.indexOf(desde);
  if (i < 0) throw new Error('No se encontro: ' + desde);
  const j = src.indexOf(hasta, i);
  if (j < 0) throw new Error('No se encontro el fin de: ' + desde);
  return src.slice(i, j);
}

const codCola = extraer('const _CORREOS_KEY =', '// Reintento manual desde la barra');
const codAdmin = extraer('async function _notificarOTCompletada(', '\nasync function guardarEnFirebase');
const codCierre = extraer('function _nombreArchivoPDF(', '\nasync function verCotizacionDirecta(');

const PEDRO = 'administracion@ejemplo.cl';
const LOCAL = 'local@ejemplo.cl';
const URL_PDF = 'https://res.cloudinary.com/prueba/raw/upload/emval/pdfs/x.pdf';
const COLA = 'emval_correos_pendientes';
const RESERVAS = 'emval_correos_reservas';
const MIN = 60 * 1000;

/* El mundo sobrevive a las recargas: reloj, localStorage, la casilla y como se porta la red. */
function mundo() {
  const w = {
    ahora: Date.parse('2026-12-30T21:33:00Z'),
    store: {}, enviados: [], reservasEscritas: 0,
    onLine: true,
    post: () => 'ok',          // (params) => 'ok' | 'cuelga' | 'cuota'
    colgarOrden: false, soltarOrden: [], colgarPdfs: false,
    discoRoto: false
  };
  return w;
}

function cargarPagina(w, ot) {
  class DateFalso extends Date {
    constructor(...a) { if (!a.length) super(w.ahora); else super(...a); }
    static now() { return w.ahora; }
  }
  const estado = Object.assign({
    otNumero: 411801, tipo: 'correctivo', ceco: '999', local: 'UNIMARC PRUEBA', usuario: 'TECNICO PRUEBA',
    otClientId: 'ot_prueba_411801', emailSucursal: LOCAL, emailAdmin: '', serviciosPreventivo: [],
    trabajo: 'Reparacion de prueba'
  }, ot || {});
  const db = {
    collection: nombre => ({
      add: () => (nombre === 'pdfs' && w.colgarPdfs) ? new Promise(() => {}) : Promise.resolve({ id: 'pdf1' }),
      doc: () => ({
        set: () => (nombre === 'ordenes' && w.colgarOrden) ? new Promise(r => w.soltarOrden.push(r)) : Promise.resolve(),
        update: () => Promise.resolve()
      }),
      where: () => ({ get: async () => ({ empty: true, docs: [] }) })
    })
  };
  const firestore = Object.assign(() => db, { FieldValue: { serverTimestamp: () => 'ts', arrayUnion: (...a) => a } });
  const sandbox = {
    Date: DateFalso, estado,
    localStorage: {
      getItem: k => (k in w.store ? w.store[k] : null),
      setItem: (k, v) => {
        if (w.discoRoto) throw new Error('QuotaExceededError');
        if (k === RESERVAS) w.reservasEscritas++;
        w.store[k] = String(v);
      },
      removeItem: k => { delete w.store[k]; }
    },
    navigator: { get onLine() { return w.onLine; } },
    setTimeout: () => 0, clearTimeout: () => {},     // las guardias de tiempo no vencen aca
    emailjs: {
      send(service, template, params) {
        const como = w.post(params);
        if (como === 'cuelga') return new Promise(() => {});
        if (como === 'cuota') return Promise.reject({ status: 429, text: 'Too Many Requests' });
        w.enviados.push(JSON.parse(JSON.stringify(params)));
        return Promise.resolve({ status: 200, text: 'OK' });
      }
    },
    console: { log() {}, warn() {}, error() {} },
    toast() {}, _error() {}, async _avisar() {},
    actualizarIndicadorPendientes() {}, _reportarEstadoCorreos() {},
    SERVICIOS_PREVENTIVO: [], _pautaCompleta: () => true,
    _tecnicoActual: () => estado.usuario, _uid: () => 'uid_prueba',
    _agregarPDFaColaPendiente() {}, _encolarEnlacePDF() {},
    CLOUDINARY: { cloudName: 'prueba' },
    async generarPDFRecepcionObra() { return { output: t => t === 'blob' ? { size: 1 } : 'data:application/pdf;base64,AAAA' }; },
    async agregarFotosAlPDF() {},
    document: { getElementById: id => id === 'desc-trabajo' ? { value: estado.trabajo } : null },
    _conTimeout: p => p,
    _fetchConTimeout: async () => ({ ok: true, json: async () => ({ secure_url: URL_PDF }) }),
    FormData: class { append() {} },
    window: { PEDRO_NOTIF_EMAIL: PEDRO, _firebaseReady: true, firebase: { firestore } }
  };
  const nombres = Object.keys(sandbox);
  return new Function(...nombres, [codCola, codAdmin, codCierre,
    'return { cerrar: guardarYEnviarPDF, ciclo: sincronizarCorreosPendientes, encolar: _encolarCorreo };'
  ].join('\n'))(...nombres.map(n => sandbox[n]));
}

const respiro = async () => { for (let i = 0; i < 40; i++) await new Promise(r => setImmediate(r)); };
const lista = (w, k) => JSON.parse(w.store[k] || '[]');
const aAdmin = w => w.enviados.filter(p => p.email_admin === PEDRO);
const aLocal = w => w.enviados.filter(p => p.email_admin === LOCAL);

const fallos = [];
function chequear(ok, detalle) { if (!ok) fallos.push('  ✗ ' + detalle); }

// Linea de control: el guion arranca en falla y solo aprueba si llega al final.
let TERMINO = false;
process.exitCode = 1;
process.on('beforeExit', () => {
  if (!TERMINO) console.log('\n❌ FALLA — el guion no llego al final (quedo una promesa colgada).');
});

// Abre la app otra vez (otra carga de pagina) y corre un ciclo de la cola.
async function reabrir(w, despuesDe) {
  w.ahora += despuesDe;
  w.colgarOrden = false; w.colgarPdfs = false; w.post = () => 'ok';
  const p = cargarPagina(w);
  await p.ciclo(); await respiro();
  return p;
}

(async () => {
  console.log('Un aviso no se pierde si la app muere a mitad del cierre\n');

  // ── a. Muere entre los dos envios ───────────────────────────────────────────────────────────
  {
    const w = mundo(); w.colgarOrden = true;
    cargarPagina(w).cerrar(); await respiro();
    chequear(aLocal(w).length === 1 && aAdmin(w).length === 0,
      'a) CONTROL: antes de morir tiene que haber salido solo el correo al local (' + aLocal(w).length + '/' + aAdmin(w).length + ')');
    const p = await reabrir(w, 3 * MIN);
    chequear(aAdmin(w).length === 1, 'a) la copia a administracion tiene que salir UNA vez: salieron ' + aAdmin(w).length);
    const c = aAdmin(w)[0] || {};
    chequear(String(c.ot_numero) === '411801', 'a) nunca se intento: sale SIN marca ("' + c.ot_numero + '")');
    chequear(c.pdf_url === URL_PDF, 'a) y con el enlace al PDF ("' + c.pdf_url + '")');
    await p.ciclo(); await respiro();
    chequear(w.enviados.length === 2, 'a) otro ciclo no manda nada mas (van ' + w.enviados.length + ')');
    chequear(lista(w, RESERVAS).length === 0 && lista(w, COLA).length === 0, 'a) no quedan reservas ni cola');
  }
  console.log('a) Muere entre los dos envios');

  // ── a2. Muere antes del primer envio (durante pdfs.add) ─────────────────────────────────────
  {
    const w = mundo(); w.colgarPdfs = true;
    cargarPagina(w).cerrar(); await respiro();
    chequear(w.enviados.length === 0, 'a2) CONTROL: no alcanzo a salir ningun correo');
    await reabrir(w, 3 * MIN);
    chequear(aLocal(w).length === 1 && aAdmin(w).length === 1,
      'a2) los dos avisos salen al reabrir (' + aLocal(w).length + '/' + aAdmin(w).length + ')');
    chequear(w.enviados.every(p => !/REENVIO/.test(p.ot_numero)), 'a2) y limpios');
  }
  console.log('a2) Muere con pdfs.add colgado: salen los dos');

  // ── b. Muere a mitad del POST de administracion ─────────────────────────────────────────────
  {
    const w = mundo(); w.post = p => p.email_admin === PEDRO ? 'cuelga' : 'ok';
    cargarPagina(w).cerrar(); await respiro();
    const fechaOriginal = new Date(w.ahora).toLocaleDateString('es-CL');
    chequear(aLocal(w).length === 1 && aAdmin(w).length === 0, 'b) CONTROL: salio el local y la copia quedo en vuelo');
    await reabrir(w, 3 * 24 * 60 * MIN);
    chequear(aAdmin(w).length === 1, 'b) la copia sale UNA vez: ' + aAdmin(w).length);
    const c = aAdmin(w)[0] || {};
    chequear(/411801 \(REENVIO\)/.test(c.ot_numero), 'b) pudo haber salido: va MARCADA ("' + c.ot_numero + '")');
    chequear(String(c.trabajo).indexOf(' del ' + fechaOriginal) >= 0,
      'b) con la fecha del intento original (' + fechaOriginal + '), no la del rescate: "' + String(c.trabajo).slice(0, 90) + '"');
    chequear(lista(w, RESERVAS).length === 0, 'b) sin reservas');
  }
  console.log('b) Muere a mitad del POST: sale marcada con la fecha original');

  // ── c. Cierre normal ────────────────────────────────────────────────────────────────────────
  {
    const w = mundo();
    const p = cargarPagina(w);
    await p.cerrar(); await respiro();
    chequear(w.enviados.length === 2, 'c) un cierre normal manda 2 correos exactos: ' + w.enviados.length);
    chequear(lista(w, RESERVAS).length === 0, 'c) y deja 0 reservas');
    await p.ciclo(); await reabrir(w, 10 * MIN);
    chequear(w.enviados.length === 2, 'c) nada mas despues (van ' + w.enviados.length + ')');
  }
  console.log('c) Cierre normal: 2 envios, 0 reservas');

  // ── d. Un ciclo a mitad del cierre, en la MISMA pagina ──────────────────────────────────────
  {
    const w = mundo(); w.colgarOrden = true;
    const p = cargarPagina(w);
    const cierre = p.cerrar(); await respiro();
    w.ahora += 10 * MIN;                               // iOS congelo la pagina y vuelve
    await p.ciclo(); await respiro();
    chequear(w.enviados.length === 1, 'd) el ciclo no toca las reservas de su propia pagina (van ' + w.enviados.length + ')');
    w.colgarOrden = false; w.soltarOrden.splice(0).forEach(r => r()); await cierre; await respiro();
    await p.ciclo(); await respiro();
    chequear(w.enviados.length === 2 && aAdmin(w).length === 1, 'd) al final 2 correos, sin duplicado: ' + w.enviados.length);
  }
  console.log('d) Ciclo a mitad del cierre en la misma pagina: no duplica');

  // ── e. Otra pestaña con la reserva joven ────────────────────────────────────────────────────
  {
    const w = mundo(); w.colgarOrden = true;
    const cierre = cargarPagina(w).cerrar(); await respiro();
    w.ahora += 1 * MIN;
    await cargarPagina(w).ciclo(); await respiro();
    chequear(w.enviados.length === 1, 'e) otra pestaña no toca una reserva joven (van ' + w.enviados.length + ')');
    w.colgarOrden = false; w.soltarOrden.splice(0).forEach(r => r()); await cierre; await respiro();
    chequear(w.enviados.length === 2, 'e) el cierre termina con 2 correos: ' + w.enviados.length);
  }
  console.log('e) Otra pestaña con reserva joven: no duplica');

  // ── f. Sin señal, cuota y tamaño: a la cola una vez y sin reserva ───────────────────────────
  for (const [nombre, preparar, ot, enCola] of [
    ['sin señal', w => { w.onLine = false; }, {}, 2],
    ['cuota', w => { w.post = () => 'cuota'; }, {}, 2],
    // Solo el correo al local lleva el texto del trabajo: ese no cabe; la copia sale normal.
    ['tamaño', () => {}, { trabajo: 'x'.repeat(50 * 1024) }, 1]
  ]) {
    const w = mundo(); preparar(w);
    await cargarPagina(w, ot).cerrar(); await respiro();
    const cola = lista(w, COLA);
    chequear(cola.length === enCola && new Set(cola.map(c => c.despacho)).size === enCola,
      'f) ' + nombre + ': ' + enCola + ' avisos en cola, una vez cada uno (quedaron ' + cola.length + ')');
    if (nombre === 'tamaño') chequear(cola[0] && cola[0].fallido && aAdmin(w).length === 1, 'f) tamaño: el del local queda rendido y la copia sale');
    chequear(lista(w, RESERVAS).length === 0, 'f) ' + nombre + ': sin reserva (quedaron ' + lista(w, RESERVAS).length + ')');
  }
  console.log('f) Sin señal, cuota y tamaño: en la cola una vez y sin reserva');

  // ── g. Choque de `clave`: dos OT sin numero ─────────────────────────────────────────────────
  {
    const w = mundo(); w.onLine = false;
    const p = cargarPagina(w, { otNumero: null });
    // Ya hay en la cola el aviso de OTRA OT sin numero al mismo destinatario.
    p.encolar({ email_admin: PEDRO, ot_numero: '', local: 'OTRO LOCAL' }, 'sin conexión', { sello: 'ot_otra__admin' }, false);
    await p.cerrar(); await respiro();
    chequear(lista(w, COLA).every(c => c.despacho !== 'ot_ot_prueba_411801__admin'),
      'g) CONTROL: la cola descarta el segundo aviso por compartir clave');
    w.onLine = true;
    const p2 = await reabrir(w, 3 * MIN);               // sale el de la otra OT
    w.ahora += 2 * MIN; await p2.ciclo(); await respiro();
    chequear(aAdmin(w).filter(c => c.local === 'UNIMARC PRUEBA').length === 1,
      'g) el aviso que no cupo en la cola sale despues, una vez (salio ' + aAdmin(w).filter(c => c.local === 'UNIMARC PRUEBA').length + ')');
    chequear(aAdmin(w).filter(c => c.local === 'OTRO LOCAL').length === 1, 'g) y el de la otra OT tambien');
    chequear(lista(w, RESERVAS).length === 0, 'g) sin reservas al final');
  }
  console.log('g) Choque de clave: no se pierde');

  // ── h. Edicion de una OT: no reserva ni manda ───────────────────────────────────────────────
  {
    const w = mundo();
    await cargarPagina(w, { editandoOTId: 'ot_vieja', editandoTecnico: 'TECNICO PRUEBA' }).cerrar(); await respiro();
    chequear(w.reservasEscritas === 0 && w.enviados.length === 0,
      'h) en edicion no se reserva ni se manda (reservas ' + w.reservasEscritas + ', correos ' + w.enviados.length + ')');
  }
  console.log('h) Edicion: no reserva');

  // ── i. localStorage que falla al escribir ───────────────────────────────────────────────────
  {
    const w = mundo(); w.discoRoto = true;
    let error = '';
    try { await cargarPagina(w).cerrar(); } catch (e) { error = e.message; }
    await respiro();
    chequear(!error && w.enviados.length === 2, 'i) sin poder escribir, el cierre igual manda los 2: ' + w.enviados.length + ' ' + error);
  }
  console.log('i) localStorage roto: el cierre igual manda los 2');

  console.log('');
  TERMINO = true;
  if (fallos.length) {
    console.log('❌ FALLA — un aviso se puede perder o duplicar:\n' + fallos.join('\n'));
    process.exit(1);
  }
  console.log('✅ OK — ningun aviso se pierde al cerrar la app, y ninguno sale dos veces sin marca');
  process.exitCode = 0;
})();
