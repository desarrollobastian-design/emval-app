/* Prueba de regresion — la cola de correos no puede quemar la cuota de EmailJS.

   El 03-08-2026 la app dejo de mandar correos: ni avisos de OT ni cotizaciones. La causa no fue
   una regresion de codigo sino el DISEÑO de la cola — reintentaba todos los pendientes cada 90 s,
   sin backoff y sin mirar que error era. Son 40 intentos por aviso por hora contra un plan de
   200 correos AL MES: unos pocos avisos atascados queman la cuota mensual en menos de una hora,
   y desde ahi muere todo el correo de la app.

   Extrae la cola TAL CUAL esta en index.html (constantes incluidas, y el intervalo real del
   setInterval) y le corre una hora simulada con un reloj falso.

   Uso:  node tests/cola-correos-no-quema-cuota.js index.html   (desde la raiz del repo)
   Sale 0 si la cola se contiene y no pierde avisos; 1 si vuelve a martillar. */

const fs = require('fs');
const src = fs.readFileSync(process.argv[2] || 'index.html', 'utf8');

function extraer(desde, hasta) {
  const i = src.indexOf(desde);
  if (i < 0) throw new Error('No se encontro: ' + desde);
  const j = src.indexOf(hasta, i);
  if (j < 0) throw new Error('No se encontro el fin de: ' + desde);
  return src.slice(i, j);
}

// Toda la cola: constantes, backoff, clasificacion de error, bloqueo, encolar, enviar, sincronizar.
const codCola = extraer('const _CORREOS_KEY =', '// Reintento manual desde la barra');

// El intervalo sale del propio index.html: si alguien lo baja a 30 s, la prueba lo refleja.
const mIntervalo = src.match(/setInterval\(sincronizarCorreosPendientes,\s*(\d+)\)/);
if (!mIntervalo) throw new Error('No se encontro el setInterval de sincronizarCorreosPendientes');
const INTERVALO_MS = parseInt(mIntervalo[1], 10);

// EmailJS v4: un fallo HTTP rechaza con EmailJSResponseStatus{status,text}; un fallo de red deja
// que `fetch` rechace con TypeError, SIN .status. Esa diferencia es la que decide todo.
class EmailJSResponseStatus { constructor(status, text) { this.status = status; this.text = text; } }
const ERR_RED       = new TypeError('Failed to fetch');
const ERR_CUOTA     = new EmailJSResponseStatus(429, 'Too Many Requests');
const ERR_CUENTA    = new EmailJSResponseStatus(403, 'Forbidden');
const ERR_PROVEEDOR = new EmailJSResponseStatus(503, 'Service Unavailable');

function montar(errorDelServidor) {
  let AHORA = Date.parse('2026-08-03T12:00:00Z');
  const store = {};
  let requests = 0;

  class DateFalso extends Date {
    constructor(...a) { if (!a.length) super(AHORA); else super(...a); }
    static now() { return AHORA; }
  }

  const enviadosPor = [];   // [service, template] de cada request que SI se despacho

  const sandbox = {
    Date: DateFalso,
    localStorage: {
      getItem: k => (k in store ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); },
      removeItem: k => { delete store[k]; }
    },
    navigator: { onLine: true },
    emailjs: {
      async send(service, template) {
        requests++;
        enviadosPor.push([service, template]);
        const e = typeof errorDelServidor === 'function' ? errorDelServidor(requests) : errorDelServidor;
        if (e) throw e;
        return { status: 200, text: 'OK' };
      }
    },
    console: { log(){}, warn(){}, error(){} },
    toast(){},
    actualizarIndicadorPendientes(){},
    _reportarEstadoCorreos(){},
    _tecnicoActual: () => 'Jose Quiroz',
    // Firestore falso: registra los `update` para poder comprobar que una cotizacion despachada
    // DESDE LA COLA tambien queda marcada como enviada. Si no, el correo sale y la cotizacion
    // sigue figurando como pendiente de envio.
    window: {
      _firebaseReady: true,
      _updates: [],
      firebase: {
        firestore: Object.assign(function() {
          return {
            collection: col => ({
              doc: id => ({
                update: async data => { sandbox.window._updates.push({ col, id, data }); }
              })
            })
          };
        }, { FieldValue: { arrayUnion: function() { return { arrayUnion: Array.from(arguments) }; } } })
      }
    }
  };

  const nombres = Object.keys(sandbox);
  const api = new Function(...nombres, codCola + `
    return {
      encolar: _encolarCorreo,
      enviar: _enviarCorreo,
      sincronizar: sincronizarCorreosPendientes,
      cola: _cargarCorreosPendientes,
      bloqueo: _cargarBloqueoCorreos,
      bloqueoVigente: _bloqueoCorreosVigente,
      clasificar: _clasificarErrorCorreo,
      backoff: _backoffCorreo,
      desencolar: _desencolarCorreo,
      clave: _claveCorreo
    };
  `)(...nombres.map(n => sandbox[n]));

  return {
    api,
    reqs: () => requests,
    reset: () => { requests = 0; enviadosPor.length = 0; },
    despachos: () => enviadosPor,
    updates: () => sandbox.window._updates,
    avanzar: ms => { AHORA += ms; },
    ahora: () => AHORA
  };
}

// Corre `minutos` de reloj lanzando la sincronizacion cada INTERVALO_MS, como el setInterval real.
async function correrReloj(ctx, minutos) {
  const pasadas = Math.floor((minutos * 60000) / INTERVALO_MS);
  for (let p = 0; p < pasadas; p++) {
    await ctx.api.sincronizar();
    ctx.avanzar(INTERVALO_MS);
  }
  return pasadas;
}

function encolarTres(ctx) {
  for (let i = 1; i <= 3; i++) {
    ctx.api.encolar({ email_admin: 'admin' + i + '@smu.cl', ot_numero: 90000 + i, local: 'UNIMARC ' + i });
  }
}

const fallos = [];
function chequear(ok, detalle) { if (!ok) fallos.push('  ✗ ' + detalle); }

(async () => {
  console.log('Cola de correos — contencion de cuota (intervalo real: ' + (INTERVALO_MS / 1000) + ' s)\n');

  // ── 1. Sin señal: se reintenta, pero con backoff ────────────────────────────────────────────
  {
    const ctx = montar(ERR_RED);
    encolarTres(ctx);
    const pasadas = await correrReloj(ctx, 60);
    const sinBackoff = pasadas * 3;
    console.log('1) 3 avisos, 1 hora sin señal');
    console.log('   requests: ' + ctx.reqs() + '   (sin backoff serian ' + sinBackoff + ')');
    chequear(ctx.reqs() <= 25, 'la cola sigue martillando: ' + ctx.reqs() + ' requests en 1 h (tope 25)');
    chequear(ctx.api.cola().length === 3, 'se perdio un aviso: quedan ' + ctx.api.cola().length + ' de 3');
    chequear(!ctx.api.bloqueoVigente(), 'un error de RED no debe detener la cola (se destraba solo al volver la señal)');
  }

  // ── 2. Cuota agotada: la cola se DETIENE ────────────────────────────────────────────────────
  {
    const ctx = montar(ERR_CUOTA);
    encolarTres(ctx);
    const pasadas = await correrReloj(ctx, 60);
    console.log('2) 3 avisos, 1 hora con la cuota agotada (429)');
    console.log('   requests: ' + ctx.reqs() + '   (antes del fix: ' + (pasadas * 3) + ')');
    chequear(ctx.reqs() <= 2, 'un 429 tiene que cortar la cola de inmediato; hubo ' + ctx.reqs() + ' requests');
    chequear(!!ctx.api.bloqueoVigente(), 'la cola quedo sin bloqueo despues de un 429');
    chequear(ctx.api.cola().length === 3, 'se perdio un aviso al cortar: quedan ' + ctx.api.cola().length + ' de 3');
    // Un envio nuevo con la cola detenida tampoco puede gastar cuota.
    ctx.reset();
    const ok = await ctx.api.enviar({ email_admin: 'nuevo@smu.cl', ot_numero: 99999 });
    chequear(ok === false && ctx.reqs() === 0, 'con la cola detenida, un envio nuevo NO debe pegarle al servidor');
    chequear(ctx.api.cola().length === 4, 'el aviso nuevo tiene que quedar guardado igual (invariante: nunca se pierde)');
  }

  // ── 3. La pausa por cuota se levanta sola; la de cuenta NO ───────────────────────────────────
  {
    const ctx = montar(ERR_CUOTA);
    encolarTres(ctx);
    await ctx.api.sincronizar();
    ctx.reset();
    ctx.avanzar(3 * 60 * 60 * 1000);          // +3 h
    await ctx.api.sincronizar();
    chequear(ctx.reqs() === 0, 'a las 3 h del 429 todavia no debe reintentar (hubo ' + ctx.reqs() + ')');
    ctx.avanzar(4 * 60 * 60 * 1000);          // +7 h en total
    await ctx.api.sincronizar();
    console.log('3) Pausa por cuota: 0 requests a las 3 h, ' + ctx.reqs() + ' a las 7 h');
    chequear(ctx.reqs() > 0, 'pasada la pausa de 6 h la cola tiene que volver a intentar sola');
  }
  {
    const ctx = montar(ERR_CUENTA);
    encolarTres(ctx);
    await ctx.api.sincronizar();
    ctx.reset();
    ctx.avanzar(24 * 60 * 60 * 1000);         // +24 h
    await ctx.api.sincronizar();
    console.log('4) Credencial rechazada (403): ' + ctx.reqs() + ' requests en las 24 h siguientes');
    chequear(ctx.reqs() === 0, 'un problema de cuenta no se arregla solo: no debe reintentar (hubo ' + ctx.reqs() + ')');
    chequear(ctx.api.cola().length === 3, 'se perdio un aviso: quedan ' + ctx.api.cola().length + ' de 3');
  }

  // ── 5. Cuando el correo vuelve, la cola se vacia ─────────────────────────────────────────────
  {
    const ctx = montar(req => (req <= 3 ? ERR_RED : null));   // falla 3 veces y despues anda
    encolarTres(ctx);
    await correrReloj(ctx, 30);
    console.log('5) Falla y se recupera: quedan ' + ctx.api.cola().length + ' avisos en cola');
    chequear(ctx.api.cola().length === 0, 'al volver el servicio la cola tiene que vaciarse sola');
  }

  // ── 6. Clasificacion del error — es lo que decide reintentar o cortar ────────────────────────
  {
    const ctx = montar(null);
    const casos = [
      [ERR_RED,       'red',       'fetch rechazado (sin señal)'],
      [ERR_CUOTA,     'cuota',     '429 Too Many Requests'],
      [ERR_CUENTA,    'cuenta',    '403 Forbidden'],
      [ERR_PROVEEDOR, 'proveedor', '503 del proveedor'],
      // El error REAL de la cuenta de EMVAL, capturado el 04-08-2026 con la cuota ya quemada.
      [new EmailJSResponseStatus(426, 'Monthly request quota exceeded'),      'cuota', '426 de produccion (cuota mensual)'],
      [new EmailJSResponseStatus(400, 'You have exceeded the monthly limit'), 'cuota', '400 con texto de limite'],
      [new EmailJSResponseStatus(400, 'The Public Key is invalid'),           'cuenta', '400 de credencial'],
      [new EmailJSResponseStatus(451, 'Unavailable For Headless Browser'),    'cuenta', '451 headless'],
    ];
    let linea = '6) Clasificacion: ';
    casos.forEach(function(c) {
      const got = ctx.api.clasificar(c[0]).clase;
      chequear(got === c[1], c[2] + ' se clasifico como "' + got + '" (esperado "' + c[1] + '")');
      linea += (got === c[1] ? '✓' : '✗');
    });
    console.log(linea + '  (' + casos.length + ' casos)');
  }

  // ── 7. El backoff crece y tiene tope ─────────────────────────────────────────────────────────
  {
    const ctx = montar(null);
    const b = n => ctx.api.backoff(n) / 60000;
    chequear(b(1) === 1 && b(2) === 2 && b(3) === 4, 'el backoff no duplica: ' + [b(1), b(2), b(3)].join(', ') + ' min');
    chequear(b(50) === b(7) && b(50) <= 60, 'el backoff no tiene tope o desborda: ' + b(50) + ' min al intento 50');
    console.log('7) Backoff: ' + [1,2,3,4,5,6,7,8].map(b).join(', ') + ' min (tope ' + b(50) + ')');
  }

  // ── 8. Una COTIZACION que no sale queda en la cola, con su propio template ──────────────────
  // El 03-08 este camino no tenia red: llamaba a emailjs.send() directo y el correo se perdia
  // con un toast. Y al reintentarlo desde la cola, mandarlo con el template del aviso de OT
  // llegaria con el cuerpo en blanco: el template lo tiene que llevar el aviso, no la funcion.
  {
    const ctx = montar(req => (req === 1 ? ERR_RED : null));
    const COT = { service: 'service_xm6dmxl', template: 'template_63rsw4i',
                  post: { tipo: 'cotizacion', ids: ['cot_abc'], emails: ['czapatap@smu.cl'] } };
    const params = { email_admin: 'czapatap@smu.cl', ot_numero: '597587',
                     asunto: 'Cotización · UNIMARC CARRERA · 05-08-2026',
                     trabajo: '<div style="margin-top:2px;font-size:12px;color:#444;">N° cotización: 5082601</div><a href="https://ejemplo.cl/ct.pdf">Descargar CT</a>' };
    const ok = await ctx.api.enviar(params, COT);
    chequear(ok === false, 'el primer envio debia fallar (sin señal)');
    chequear(ctx.api.cola().length === 1, 'la cotizacion se perdio: no quedo en la cola');
    chequear(ctx.api.cola()[0].template === 'template_63rsw4i', 'el aviso encolado no guardo su template');
    chequear(ctx.updates().length === 0, 'no se puede marcar "enviado" una cotizacion que no salio');

    // Sin reset(): el contador de requests es lo que decide que el 2do intento salga bien.
    ctx.avanzar(2 * 60 * 1000);          // pasa el primer backoff
    await ctx.api.sincronizar();
    const d = ctx.despachos()[1] || [];
    console.log('8) Cotizacion encolada y reintentada con ' + (d[1] || '(ninguno)'));
    chequear(d[1] === 'template_63rsw4i', 'la cola reintento con el template equivocado: ' + d[1]);
    chequear(ctx.api.cola().length === 0, 'la cotizacion no salio de la cola tras enviarse');
    chequear(ctx.updates().length === 1 && ctx.updates()[0].id === 'cot_abc',
      'la cotizacion salio desde la cola pero quedo marcada como NO enviada');
  }

  // Un envío antiguo contiene un aviso de HS ausente. Reintentar no debe despacharlo ni borrarlo.
  {
    const ctx = montar(req => (req === 1 ? ERR_RED : null));
    const opts = { post: { tipo: 'cotizacion', ids: ['ct_sin_hs'], emails: ['destino@ejemplo.cl'] } };
    const params = { email_admin: 'destino@ejemplo.cl', asunto: 'Cotización de prueba',
      trabajo: '<div style="margin-top:2px;font-size:12px;color:#444;">N° cotización: 2122601</div>' +
        '<a href="https://ejemplo.cl/ct.pdf">Descargar CT</a>HS no disponible para adjuntar' };
    await ctx.api.enviar(params, opts);
    ctx.avanzar(2 * 60 * 1000);
    await ctx.api.sincronizar();
    chequear(ctx.despachos().length === 1, 'el correo incompleto consumió otro envío');
    chequear(ctx.api.cola().length === 1 && ctx.api.cola()[0].motivoFallo === 'documentos',
      'el correo incompleto no quedó conservado con aviso para volver a prepararlo');
  }

  // ── 9. Reenvio manual que SI sale: no puede quedar un duplicado esperando en la cola ─────────
  // Los correos repetidos ya fueron un problema con este cliente en julio. Si el usuario
  // reintenta a mano y sale, el encolado de ese mismo aviso ya no corresponde.
  {
    const ctx = montar(req => (req === 1 ? ERR_RED : null));
    const COT = { service: 'service_xm6dmxl', template: 'template_63rsw4i' };
    const params = { email_admin: 'admin@unimarc.cl', ot_numero: '142079', asunto: 'Cotización · LAS VIOLETAS' };
    await ctx.api.enviar(params, COT);
    chequear(ctx.api.cola().length === 1, 'no se encolo el fallo inicial');
    const ok2 = await ctx.api.enviar(params, COT);          // el usuario reintenta a mano y sale
    console.log('9) Reenvio manual exitoso: quedan ' + ctx.api.cola().length + ' en cola (deben ser 0)');
    chequear(ok2 === true, 'el reenvio manual debia salir');
    chequear(ctx.api.cola().length === 0, 'quedo un duplicado en cola: se enviaria dos veces el mismo correo');
  }

  // ── 10. La clave del aviso de OT no cambia (los ya encolados no se duplican al actualizar) ───
  {
    const ctx = montar(null);
    const p = { email_admin: 'pedro@emval.cl', ot_numero: '9429' };
    chequear(ctx.api.clave(p) === 'pedro@emval.cl|9429', 'la clave historica del aviso de OT cambio: los avisos ya encolados se duplicarian');
    chequear(ctx.api.clave(p, 'template_agzfcux') === 'pedro@emval.cl|9429', 'el template del aviso de OT no debe alterar la clave');
    const distinta = ctx.api.clave(p, 'template_63rsw4i') !== ctx.api.clave(p, 'template_agzfcux');
    console.log('10) Claves: OT estable, cotizacion separada → ' + (distinta ? 'ok' : 'COLISION'));
    chequear(distinta, 'una cotizacion y un aviso de OT del mismo destinatario comparten clave: uno se descartaria');
  }

  console.log('');
  if (fallos.length) { console.log('❌ FALLA'); fallos.forEach(f => console.log(f)); }
  else console.log('✅ OK — la cola se contiene, corta ante cuota/credencial y no pierde ningun aviso');
  console.log('');
  process.exit(fallos.length ? 1 : 0);
})();
