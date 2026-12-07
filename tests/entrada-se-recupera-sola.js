/* Prueba de regresion — la entrada se recupera sola cuando App Check se cuelga (07-12-2026).

   Caso: Pedro, con 5G/4G a full, «no me deja» entrar (audio del 07-dic). Medido con el SDK real 9.23.0:
   si el script de reCAPTCHA no carga, App Check queda esperando para siempre en esa carga de la pagina, y
   Auth con el. Volver a pedir el script y pasarle a App Check su aviso de «cargo» lo destraba
   (tests/offline/medir-sdk-app-check.js, escenario F). Bastián pidió que la app lo haga sola.

   Ejecuta el bloque REAL de index.html (desde `const AUTH_ETAPA` hasta la navegacion) con firebase.auth(),
   App Check, reCAPTCHA, `fetch`, sessionStorage y el DOM falsos. Que se exige:
   1.  Pedro, reCAPTCHA no cargo, hay internet: la app vuelve a pedir el script, App Check se destraba y
       Pedro ENTRA sin hacer nada (un solo toque de «Ingresar»).
   1b. Con UN solo inicio de sesion (se retoma el colgado) y sin que la respuesta tardia cierre la sesion.
   1c. Si App Check se destraba solo mientras se mira la red, tambien se retoma ese intento y entra.
   2.  El script tampoco carga la segunda vez: no entra y pide recargar la pagina.
   3.  Sin internet aunque el telefono diga que si (HEAD a gstatic falla): lo dice; no recarga.
   4.  Ya se recargo hace menos de 3 min y sigue colgado: no recarga otra vez (sin bucles) y lo dice.
   5.  El canje de App Check colgado con reCAPTCHA cargado: no se puede destrabar en la pagina; pide recargar.
   6.  Tecnico con verificador vigente: entra sin señal como antes, sin esperar la recuperacion.
   7.  Confirmar una accion como Administrador: se destraba en la pagina, pero NUNCA recarga (esta en el panel).
   7b. Un intento reservado y no retomado vuelve a su revision tardia: si responde despues, esa sesion se cierra.
   7c. El intento retomado NO pasa por la revision tardia: tras confirmar, la sesion sigue abierta (hoy tambien
       la protege _uidEnLaApp; esto vigila la reserva por si un dia falta).
   1d. Si respondio MIENTRAS estaba reservado y despues se suelta («sin internet»), se revisa igual: no queda
       una sesion abierta que nadie reviso.
   9.  Todo texto nuevo cabe en el toast de 9 s.
   Tercera revision de Fable (07-12, 18:55):
   10. Pedro toca dos veces (el 1er toque termina en «sin internet»; el 2o se destraba): los DOS intentos
       colgados salen juntos al servidor y Pedro queda dentro CON su sesion (obs. 1).
   11. El intento colgado es de Ana y responde DESPUES de que Pedro entro: la sesion final es la de Pedro.
   12. El reintento respeta su plazo (AUTH_MS_RETOMAR), no el de 15 s.
   13. App Check recibe el aviso de «cargo» UNA vez, aunque el script llegue tarde y corra dos veces (obs. 3).
   14. El script de App Check sigue cargando: no se pide otro; se espera al primero y Pedro entra (obs. 3).
       14b: si ese primero falla mientras se espera, se pide otro y entra.
   15. Tras la recarga vuelve a la pantalla de esa persona, con la letra del directorio, una sola vez y
       solo dentro de 3 min.
   16. Un tecnico sin verificador (validarPin) tambien recarga; si volvio a la lista con la flecha, no.
   8.  Control del arnes: la sonda de internet uso el `fetch` falso (no salio a internet de verdad).

   Contraprueba (medida el 07-12): contra 2728ac6 (produccion v82) fallan todos menos el 6 y el 7b, que
   vigilan lo que ya funcionaba. Sin retomar cuando reCAPTCHA ya estaba, falla el 1c.
   Tras la 3a vuelta (medido el 07-12): contra b60190f fallan 3, 4, 7b, 10, 11, 13, 14, 15 y 16 (9 de 22);
   contra 2728ac6, todos menos el 6 y el 7b. Mutantes, uno por arreglo: sin esperar la entrada en curso
   fallan 10 y 11; sin _asegurarSesionPropia, 11; aviso sin «una vez», 13; pidiendo otro script mientras el
   primero carga, 14; ignorando AUTH_MS_RETOMAR, 12; sin `vuelto` ni tope de 3 min, 15; recargando sin mirar
   la pantalla, 16; revisando dos veces (o nunca) la respuesta reservada, 1d; sin reservar, 7c; sin soltar,
   1d y 7b.

   Uso:  node tests/entrada-se-recupera-sola.js index.html
   Sale 0 si todo se cumple; 1 si no. */

const fs = require('fs');
const src = fs.readFileSync(process.argv[2] || 'index.html', 'utf8');

const fallos = [];
let tramos = 0;
function chequear(ok, detalle) { tramos++; if (!ok) fallos.push('  ✗ ' + detalle); return !!ok; }
function extraer(desde, hasta, nombre) {
  const i = src.indexOf(desde);
  if (i < 0) { chequear(false, 'no se encontro ' + nombre); return null; }
  const j = src.indexOf(hasta, i);
  if (j < 0) { chequear(false, 'no se encontro el final de ' + nombre); return null; }
  return src.slice(i, j);
}
const bloque = extraer('const AUTH_ETAPA = 1;', '// =========== NAVEGACION', 'el bloque de Firebase Auth');
const mTimeout = src.match(/function _conTimeout\(promise, ms, etiqueta\) \{[\s\S]*?\n\}/);
const mSalir = src.match(/function cerrarSesion\(\) \{[\s\S]*?\n\}/);
const mPin = extraer('let _entrando = false;', 'async function validarPassword', 'validarPin');

const PIN_ANA = '4821', CLAVE_PEDRO = 'clave-solo-de-prueba-admin';
const PLAZO_MS = 400;

function montar(op) {
  op = op || {};
  const mem = op.mem || {};
  const localStorage = { getItem: k => (k in mem ? mem[k] : null), setItem: (k, v) => { mem[k] = String(v); }, removeItem: k => { delete mem[k]; } };
  const sesion = op.sesion || {};
  const sessionStorage = { getItem: k => (k in sesion ? sesion[k] : null), setItem: (k, v) => { sesion[k] = String(v); } };
  const cuentas = {};
  // estado de lo falso: App Check colgado hasta que alguien lo destrabe
  const mundo = { colgado: !!op.colgado, internet: op.internet !== false, pedidosRed: 0, scriptsNuevos: 0, intentos: 0,
    rcCargaAlReintentar: op.rcCargaAlReintentar !== false, red: true, avisos: 0, recargas: 0, enPin: op.enPin !== false, elegidos: [] };
  let actual = null;
  const auth = {
    get currentUser() { return actual; },
    onAuthStateChanged(cb) { setTimeout(() => cb(actual), 0); return () => {}; },
    // Como el SDK real: currentUser se vacia DESPUES (signOut es asincrono).
    signOut() { mundo.salidas = (mundo.salidas || 0) + 1; return new Promise(res => setTimeout(() => { actual = null; res(); }, 0)); },
    // Como el SDK real: si App Check esta colgado, el inicio de sesion espera; al destrabarse, sigue.
    signInWithEmailAndPassword(correo, clave) {
      mundo.intentos++;
      const responder = () => {
        if (cuentas[correo] !== undefined && cuentas[correo] === clave) { actual = { uid: correo.split('@')[0] }; return { user: actual }; }
        throw Object.assign(new Error('x'), { code: 'auth/invalid-credential' });
      };
      if (!mundo.colgado) return Promise.resolve().then(responder);
      // retrasoDe: ese intento llega al servidor `ms` despues que los demas al destrabarse
      const ms = (op.retrasoDe || {})[correo.split('@')[0]];
      return new Promise((res, rej) => { mundo.alDestrabar = mundo.alDestrabar || []; mundo.alDestrabar.push(() => {
        const ir = () => { try { res(responder()); } catch (e) { rej(e); } };
        if (ms) setTimeout(ir, ms); else ir(); }); });
    }
  };
  mundo.auth = auth;
  const destrabar = () => { mundo.colgado = false; (mundo.alDestrabar || []).splice(0).forEach(f => f()); };
  mundo.destrabar = destrabar;
  const appCheck = { getToken() { return mundo.colgado ? new Promise(res => { mundo.alDestrabar = mundo.alDestrabar || []; mundo.alDestrabar.push(() => res({ token: 't' })); }) : Promise.resolve({ token: 't' }); } };
  const window = { _appCheckActivo: true, firebase: { auth: () => auth, appCheck: () => appCheck } };
  if (op.recaptchaCargado) window.grecaptcha = { enterprise: {} };
  if (op.estadoRc) window._estadoRecaptcha = op.estadoRc;   // lo que anota la activacion de App Check
  // El <script> que App Check dejo en el DOM con su `onload` (el aviso de «cargo»). avisoNoDestraba: el
  // aviso llega pero el canje sigue colgado.
  const scriptViejo = { src: 'https://www.google.com/recaptcha/enterprise.js', _l: { load: [], error: [] },
    onload: function(){ mundo.avisos++; if (!op.avisoNoDestraba) destrabar(); },
    addEventListener(t, f) { (this._l[t] = this._l[t] || []).push(f); } };
  mundo.scriptViejo = scriptViejo;
  // El primer script llega (o falla) por su cuenta: primero su `onload`, despues los demas oyentes.
  mundo.cargaViejo = () => { window.grecaptcha = { enterprise: {} }; if (typeof scriptViejo.onload === 'function') scriptViejo.onload(); scriptViejo._l.load.forEach(f => f()); };
  mundo.fallaViejo = () => scriptViejo._l.error.forEach(f => f());
  if (op.viejoCargaEn) setTimeout(mundo.cargaViejo, op.viejoCargaEn);
  if (op.viejoFallaEn) setTimeout(mundo.fallaViejo, op.viejoFallaEn);
  const elementos = {
    's-pin': { classList: { contains: c => c === 'active' && mundo.enPin } },
    'admin-pass-error': { style: {}, textContent: '' },
  };
  const document = {
    querySelectorAll: () => op.sinScriptViejo ? [] : [scriptViejo],
    createElement: () => ({}),
    getElementById: id => elementos[id] || null,
    head: { appendChild(s) {
      if (!/recaptcha\/enterprise\.js/.test(s.src || '')) return;   // (el SDK de Auth no se recarga en esta prueba)
      mundo.scriptsNuevos++;
      setTimeout(() => {
        if (mundo.rcCargaAlReintentar) {
          window.grecaptcha = { enterprise: {} }; s.onload && s.onload();
          // dobleEjecucion: la misma respuesta corre tambien en el script viejo (el navegador junto los dos pedidos)
          if (op.dobleEjecucion && typeof scriptViejo.onload === 'function') scriptViejo.onload();
        }
        else s.onerror && s.onerror();
      }, op.rcTardaMs || 10);
    } }
  };
  mundo.elementos = elementos;
  const navigator = { get onLine() { return mundo.red; } };
  const location = { reload() { mundo.recargas++; } };
  const fetch = () => { mundo.pedidosRed++;
    if (op.internetFallaPrimeras && mundo.pedidosRed <= op.internetFallaPrimeras) return Promise.reject(new TypeError('Failed to fetch'));
    // tardeSola: reCAPTCHA llega por su cuenta justo mientras se mira si hay internet (App Check se destraba solo)
    if (op.tardeSola && mundo.colgado) { window.grecaptcha = { enterprise: {} }; destrabar(); }
    return mundo.internet ? Promise.resolve({ ok: true }) : Promise.reject(new TypeError('Failed to fetch')); };
  const toasts = [];
  const estado = { usuario: null, cargo: null };
  let respuestaPedir = null;
  const codigo = mTimeout[0] + '\n' +
    bloque.replace('const AUTH_MS_INICIO = 15000;', 'const AUTH_MS_INICIO = ' + PLAZO_MS + ';')
          .replace('const AUTH_REINTENTO_RED_MS = 1500;', 'const AUTH_REINTENTO_RED_MS = 50;')
          .replace('const AUTH_MS_SONDA_RED = 5000;', 'const AUTH_MS_SONDA_RED = 200;')
          .replace('const AUTH_MS_RECAPTCHA = 8000;', 'const AUTH_MS_RECAPTCHA = 300;')
          .replace('const AUTH_MS_RETOMAR = 8000;', 'const AUTH_MS_RETOMAR = 100;')
          .replace('const AUTH_MS_COLGADOS = 3000;', 'const AUTH_MS_COLGADOS = 300;') + '\n' + mSalir[0] + '\n' + (mPin || '') +
    '\nreturn { _entrarConCuenta, verificarPasswordAdmin, _correoDeCuenta, _claveFirebaseDePin, FICHAS: _FICHAS,' +
    ' validarPin: typeof validarPin === "function" ? validarPin : null, setPin: function(p){ pinActual = p; },' +
    ' volver: typeof _volverTrasRecarga === "function" ? _volverTrasRecarga : function(){},' +
    ' clave: typeof RECARGA_ENTRADA_KEY !== "undefined" ? RECARGA_ENTRADA_KEY : "emval_recarga_entrada",' +
    ' recargando: typeof RECARGANDO_ENTRADA !== "undefined" ? RECARGANDO_ENTRADA : "" };';
  const api = new Function('fetch', 'sessionStorage', 'window', 'localStorage', 'toast', '_pedirTexto', 'estado', 'document', 'navigator',
    '_obtenerOTsPendientes', 'cargarOTsPausadas', '_cargarCorreosPendientes', '_leerEnlacesPDFPendientes',
    '_leerCierresPausadaPendientes', '_leerBajasPendientes', 'guardarBorradorOTActual', 'go',
    'sincronizarOTsPendientes', 'sincronizarEnlacesPDFPendientes', 'location', 'seleccionarUsuario', 'loginExitoso', 'actualizarDots', codigo)(
    fetch, sessionStorage, window, localStorage, m => toasts.push(m), async () => respuestaPedir, estado, document, navigator,
    async () => [], () => [], () => [], () => [], () => [], () => [], () => {}, () => {}, () => {}, () => {},
    location, (n, c, l) => mundo.elegidos.push([n, c, l]), () => { mundo.adentro = true; }, () => {});
  api.FICHAS['Ana Prueba'] = { uid: 'u_ana', correo: api._correoDeCuenta('u_ana'), cargo: 'Tecnico en terreno' };
  api.FICHAS['Pedro Prueba'] = { uid: 'u_pedro', correo: api._correoDeCuenta('u_pedro'), cargo: 'Administrador', letra: 'PA' };
  cuentas[api._correoDeCuenta('u_ana')] = api._claveFirebaseDePin(PIN_ANA);
  cuentas[api._correoDeCuenta('u_pedro')] = CLAVE_PEDRO;
  return { api, mem, sesion, mundo, toasts, estado, setPedir: v => { respuestaPedir = v; } };
}
const linea = (n, txt, ok) => console.log((n + ')').padEnd(4) + txt + ' ' + (ok ? '✓' : '✗'));
const entrarPedro = t => t.api._entrarConCuenta('Pedro Prueba', CLAVE_PEDRO, true);

(async () => {
  console.log('La entrada se recupera sola cuando App Check se cuelga\n');
  if (!bloque || !mTimeout || !mSalir) { terminar(); return; }

  // 1. reCAPTCHA no cargo; al volver a pedirlo carga: Pedro entra solo
  const t1 = montar({ colgado: true });
  const r1 = await entrarPedro(t1);
  const ok1 = r1.ok === true && t1.mundo.scriptsNuevos === 1;
  linea(1, 'reCAPTCHA no cargó → ' + (r1.ok ? 'Pedro entra' : 'NO ENTRA («' + r1.msg + '»)') + ', script pedido otra vez: ' + t1.mundo.scriptsNuevos, ok1);
  chequear(ok1, 'con reCAPTCHA sin cargar y con internet, la app no se destraba sola y Pedro no entra');
  // 1b. Un solo inicio de sesion (se retoma el colgado) y la sesion sigue abierta despues
  await new Promise(res => setTimeout(res, 50));      // por si una respuesta tardia cierra la sesion
  const sigue = !!(t1.mundo.auth.currentUser && t1.mundo.auth.currentUser.uid === 'u_pedro');
  const ok1b = t1.mundo.intentos === 1 && !t1.mundo.salidas && sigue;
  linea('1b', '   inicios de sesión: ' + t1.mundo.intentos + ', cierres: ' + (t1.mundo.salidas || 0) + ', sesión abierta: ' + sigue, ok1b);
  chequear(ok1b, 'la recuperacion abre un segundo inicio de sesion o la respuesta tardia cierra la sesion de Pedro');

  // 1c. App Check se destraba solo mientras se mira la red: se retoma el mismo intento, sin recargar nada
  const t1c = montar({ colgado: true, tardeSola: true });
  const r1c = await entrarPedro(t1c);
  await new Promise(res => setTimeout(res, 50));
  const ok1c = r1c.ok === true && t1c.mundo.intentos === 1 && !t1c.mundo.salidas && t1c.mundo.scriptsNuevos === 0;
  linea('1c', 'Se destraba solo → ' + (r1c.ok ? 'Pedro entra' : 'NO ENTRA («' + r1c.msg + '»)') + ', inicios: ' + t1c.mundo.intentos + ', cierres: ' + (t1c.mundo.salidas || 0), ok1c);
  chequear(ok1c, 'si App Check se destraba solo durante la recuperacion, Pedro no entra o la sesion tardia se cierra');

  // 1d. Responde mientras esta reservado (App Check se destraba solo durante la sonda) y la sonda dice que no
  //     hay internet: se suelta con la respuesta ya guardada, y esa sesion se revisa y se cierra
  const t1d = montar({ colgado: true, tardeSola: true, internet: false });
  const r1d = await entrarPedro(t1d);
  await new Promise(res => setTimeout(res, 50));
  const ok1d = !r1d.ok && !t1d.mundo.auth.currentUser && t1d.mundo.salidas === 1;
  linea('1d', 'Respondió reservado y se soltó → cierres: ' + (t1d.mundo.salidas || 0) + ', sesión abierta: ' + !!t1d.mundo.auth.currentUser, ok1d);
  chequear(ok1d, 'una respuesta que llego mientras el intento estaba reservado queda sin revisar al soltarlo (sesion abierta)');

  // 2. Tampoco carga la segunda vez: pide recargar la pagina
  const t2 = montar({ colgado: true, rcCargaAlReintentar: false });
  const r2 = await entrarPedro(t2);
  const ok2 = !r2.ok && r2.recargar === true && /verificación de seguridad/.test(r2.msg || '');
  linea(2, 'Tampoco carga al reintentar → recargar: ' + !!r2.recargar + ' · «' + r2.msg + '»', ok2);
  chequear(ok2, 'si reCAPTCHA no carga ni al reintentar, la app no pide recargar la pagina');

  // 3. Sin internet aunque el telefono diga que si
  const t3 = montar({ colgado: true, internet: false });
  const r3 = await entrarPedro(t3);
  const ok3 = !r3.ok && !r3.recargar && /Internet no respondió/.test(r3.msg || '') && t3.mundo.scriptsNuevos === 0;
  linea(3, 'Sin internet → recargar: ' + !!r3.recargar + ' · «' + r3.msg + '»', ok3);
  chequear(ok3, 'sin internet de verdad, la app no lo dice o intenta recargar igual');

  // 4. Ya se recargo hace poco: no otra vez
  const t4 = montar({ colgado: true, rcCargaAlReintentar: false, sesion: {} });
  t4.sesion[t4.api.clave] = JSON.stringify({ nombre: 'Pedro Prueba', en: Date.now() - 60000, vuelto: true });
  const r4 = await entrarPedro(t4);
  const ok4 = !r4.ok && !r4.recargar && /tras recargar/.test(r4.msg || '') && /Cierra la app/.test(r4.msg || '');
  linea(4, 'Recargó hace 1 min → recargar: ' + !!r4.recargar + ' · «' + r4.msg + '»', ok4);
  chequear(ok4, 'la app recarga otra vez antes de 3 min (bucle), o no dice que ya recargo ni el remedio manual');

  // 5. Canje colgado con reCAPTCHA cargado: pide recargar, sin tocar scripts
  const t5 = montar({ colgado: true, recaptchaCargado: true });
  const r5 = await entrarPedro(t5);
  const ok5 = !r5.ok && r5.recargar === true && t5.mundo.scriptsNuevos === 0;
  linea(5, 'Canje colgado → recargar: ' + !!r5.recargar + ', scripts nuevos: ' + t5.mundo.scriptsNuevos, ok5);
  chequear(ok5, 'con el canje colgado no se pide recargar (o se toco reCAPTCHA sin motivo)');

  // 6. Tecnico con verificador vigente: entra sin esperar la recuperacion
  const t6a = montar();
  await t6a.api._entrarConCuenta('Ana Prueba', PIN_ANA, false);                     // con señal: verificador
  const t6 = montar({ colgado: true, mem: t6a.mem, internet: false });
  const r6 = await t6.api._entrarConCuenta('Ana Prueba', PIN_ANA, false);
  const ok6 = r6.ok && r6.sinSenal && t6.mundo.pedidosRed === 0 && t6.mundo.scriptsNuevos === 0;
  linea(6, 'Técnico con verificador → ' + (r6.ok ? 'entra sin señal' : 'NO ENTRA') + ', sondas: ' + t6.mundo.pedidosRed, ok6);
  chequear(ok6, 'un tecnico con verificador vigente espera la recuperacion o deja de entrar');

  // 7. Confirmar como Administrador: destraba en la pagina; nunca recarga
  const t7 = montar({ colgado: true });
  t7.estado.usuario = 'Pedro Prueba'; t7.setPedir(CLAVE_PEDRO);
  const c7 = await t7.api.verificarPasswordAdmin();
  const t7b = montar({ colgado: true, rcCargaAlReintentar: false });
  t7b.estado.usuario = 'Pedro Prueba'; t7b.setPedir(CLAVE_PEDRO);
  const c7b = await t7b.api.verificarPasswordAdmin();
  const ok7 = c7 === true && c7b === false && !(t7b.api.clave in t7b.sesion);
  linea(7, 'Confirmar acción → destrabado: ' + (c7 ? 'confirma' : 'NO') + '; sin destrabar: ' + (c7b ? 'CONFIRMA' : 'no confirma') + ', sin recarga', ok7);
  chequear(ok7, 'confirmar como Administrador no se destraba en la pagina, o intenta recargar el panel');

  // 7c. El retomado no pasa por la revision tardia: la sesion con que se confirmo sigue abierta
  await new Promise(res => setTimeout(res, 50));
  const ok7c = !!(t7.mundo.auth.currentUser && t7.mundo.auth.currentUser.uid === 'u_pedro') && !t7.mundo.salidas;
  linea('7c', '   tras confirmar → sesión abierta: ' + !!t7.mundo.auth.currentUser + ', cierres: ' + (t7.mundo.salidas || 0), ok7c);
  chequear(ok7c, 'la revision tardia cierra la sesion del intento que se retomo (no se reservo)');

  // 7b. El intento que no se retomo vuelve a su revision tardia: si responde despues, esa sesion se cierra
  t7b.mundo.destrabar();
  await new Promise(res => setTimeout(res, 50));
  const ok7b = t7b.mundo.salidas === 1 && !t7b.mundo.auth.currentUser;
  linea('7b', '   el intento abandonado responde tarde → cierres: ' + (t7b.mundo.salidas || 0) + ', sesión abierta: ' + !!t7b.mundo.auth.currentUser, ok7b);
  chequear(ok7b, 'un intento reservado y no retomado deja abierta una sesion que nadie reviso');

  const espera = ms => new Promise(res => setTimeout(res, ms));
  const sesionDe = t => (t.mundo.auth.currentUser && t.mundo.auth.currentUser.uid) || null;

  // 10. Dos toques de Pedro: el 1o termina en «sin internet», el 2o se destraba y salen los DOS intentos
  const t10 = montar({ colgado: true, internetFallaPrimeras: 1 });
  const r10a = await entrarPedro(t10);
  const r10b = await entrarPedro(t10);
  await espera(80);
  const ok10 = !r10a.ok && r10b.ok === true && sesionDe(t10) === 'u_pedro' && !t10.mundo.salidas;
  linea(10, 'Dos toques → 2o ' + (r10b.ok ? 'entra' : 'NO ENTRA') + ', sesión al final: ' + sesionDe(t10) + ', cierres: ' + (t10.mundo.salidas || 0), ok10);
  chequear(ok10, 'con dos toques, la revision tardia del primer intento le cierra la sesion a Pedro despues de entrar');

  // 11. El intento colgado es de Ana y llega 30 ms DESPUES que el de Pedro: reemplazaria su sesion
  const t11 = montar({ colgado: true, internetFallaPrimeras: 1, retrasoDe: { u_ana: 30 } });
  const r11a = await t11.api._entrarConCuenta('Ana Prueba', PIN_ANA, false);
  const r11b = await entrarPedro(t11);
  await espera(80);
  const ok11 = !r11a.ok && r11b.ok === true && sesionDe(t11) === 'u_pedro';
  linea(11, 'Ana colgada y después Pedro → Pedro ' + (r11b.ok ? 'entra' : 'NO ENTRA') + ', sesión al final: ' + sesionDe(t11) + ', inicios: ' + t11.mundo.intentos, ok11);
  chequear(ok11, 'el intento colgado de otra persona que responde despues deja a Pedro dentro sin su sesion (o con la de otro)');

  // 12. El reintento tiene su propio plazo (100 ms en la prueba), no el de 15 s (400 ms en la prueba)
  const t12 = montar({ colgado: true, avisoNoDestraba: true });
  const c12 = Date.now();
  const r12 = await entrarPedro(t12);
  const ms12 = Date.now() - c12;
  const ok12 = !r12.ok && r12.recargar === true && ms12 < 700;
  linea(12, 'El reintento no responde → recargar: ' + !!r12.recargar + ' en ' + ms12 + ' ms (plazo 400 + reintento 100)', ok12);
  chequear(ok12, 'el reintento no respeta AUTH_MS_RETOMAR (espera el plazo entero otra vez)');

  // 13. El script nuevo llega tarde (despues del plazo) y la misma respuesta corre tambien en el viejo
  const t13 = montar({ colgado: true, rcTardaMs: 500, dobleEjecucion: true });
  const r13 = await entrarPedro(t13);
  await espera(400);
  const ok13 = !r13.ok && r13.recargar === true && t13.mundo.avisos === 1;
  linea(13, 'reCAPTCHA llega tarde y corre dos veces → avisos a App Check: ' + t13.mundo.avisos, ok13);
  chequear(ok13, 'App Check recibe dos veces el aviso de «cargo» (inicializaria dos veces)');

  // 14. El script de App Check sigue cargando: no se pide otro; llega a los 550 ms y Pedro entra
  const t14 = montar({ colgado: true, estadoRc: 'cargando', viejoCargaEn: 550 });
  const r14 = await entrarPedro(t14);
  const ok14 = r14.ok === true && t14.mundo.scriptsNuevos === 0 && t14.mundo.avisos === 1;
  linea(14, 'Sigue cargando → ' + (r14.ok ? 'Pedro entra' : 'NO ENTRA («' + r14.msg + '»)') + ', scripts nuevos: ' + t14.mundo.scriptsNuevos + ', avisos: ' + t14.mundo.avisos, ok14);
  chequear(ok14, 'con el script de App Check todavia cargando, se pide otro (correria dos veces) o Pedro no entra');
  const t14b = montar({ colgado: true, estadoRc: 'cargando', viejoFallaEn: 450 });
  const r14b = await entrarPedro(t14b);
  const ok14b = r14b.ok === true && t14b.mundo.scriptsNuevos === 1;
  linea('14b', '   y si falla mientras se espera → ' + (r14b.ok ? 'Pedro entra' : 'NO ENTRA') + ', scripts nuevos: ' + t14b.mundo.scriptsNuevos, ok14b);
  chequear(ok14b, 'si el script que cargaba falla mientras se espera, no se pide otro');

  // 15. Tras la recarga: vuelve a la pantalla de Pedro con su letra, una sola vez, y solo dentro de 3 min
  const t15 = montar({ sesion: {} });
  t15.sesion[t15.api.clave] = JSON.stringify({ nombre: 'Pedro Prueba', en: Date.now() - 1000 });
  t15.api.volver(); t15.api.volver();
  const t15v = montar({ sesion: {} });
  t15v.sesion[t15v.api.clave] = JSON.stringify({ nombre: 'Pedro Prueba', en: Date.now() - 4 * 60000 });
  t15v.api.volver();
  const e15 = t15.mundo.elegidos;
  const ok15 = e15.length === 1 && e15[0][2] === 'PA' && /otra vez/.test(t15.mundo.elementos['admin-pass-error'].textContent) && !t15v.mundo.elegidos.length;
  linea(15, 'Vuelta tras recargar → veces: ' + e15.length + ', letra: ' + (e15[0] ? e15[0][2] : '-') + '; marca de hace 4 min: ' + t15v.mundo.elegidos.length, ok15);
  chequear(ok15, 'tras recargar no vuelve a la pantalla de Pedro, vuelve mas de una vez, usa otra letra o vuelve pasados 3 min');

  // 16. Tecnico sin verificador por validarPin: recarga; si volvio a la lista con la flecha, no
  const pinAna = async enPin => {
    const t = montar({ colgado: true, rcCargaAlReintentar: false, enPin: true, sesion: {} });
    t.estado.usuario = 'Ana Prueba'; t.estado.cargo = 'Tecnico en terreno'; t.api.setPin(PIN_ANA);
    const p = t.api.validarPin ? t.api.validarPin('Ana Prueba') : Promise.resolve();
    if (!enPin) setTimeout(() => { t.mundo.enPin = false; }, 100);   // toca la flecha mientras espera
    await p;
    return { marca: t.api.clave in t.sesion, recargando: t.toasts.indexOf(t.api.recargando) >= 0 };
  };
  const p16 = await pinAna(true), p16b = await pinAna(false);
  const ok16 = !!t1.api.validarPin && p16.marca && p16.recargando && !p16b.marca && !p16b.recargando;
  linea(16, 'Técnico por PIN → recarga: ' + p16.marca + '; tras volver a la lista: ' + p16b.marca, ok16);
  chequear(ok16, 'un tecnico sin verificador no recarga, o recarga aunque ya volvio a la lista de personas');

  // 9. Todo lo que ve el tecnico cabe en el toast de 9 s (regla 11: 122 caracteres)
  const vistos = [r2.msg, r3.msg, r4.msg, r5.msg, t1.api.recargando].concat(t1.toasts, t2.toasts, t3.toasts, t4.toasts, t5.toasts);
  const largos = vistos.filter(x => !x || x.length > 122);
  const ok9 = vistos.length >= 6 && !largos.length;
  linea(9, vistos.length + ' textos, el más largo de ' + Math.max(0, ...vistos.map(x => (x || '').length)) + ' caracteres', ok9);
  chequear(ok9, 'falta un texto o alguno no cabe en el toast: ' + largos.join(' | '));

  // 8. Control del arnes: la sonda de internet uso el fetch falso
  const ok8 = t1.mundo.pedidosRed >= 1 && t3.mundo.pedidosRed >= 1;
  linea(8, 'Control: sondas de internet al fetch falso (' + t1.mundo.pedidosRed + ', ' + t3.mundo.pedidosRed + ')', ok8);
  chequear(ok8, 'CONTROL: la recuperacion no llamo al fetch del arnes (¿salio a internet de verdad, o no existe?)');

  terminar();
})().catch(e => { console.error('FALLA — la prueba se cayo:', e && e.message); process.exit(1); });

function terminar() {
  console.log('');
  if (fallos.length) { console.log('FALLA (' + fallos.length + ' de ' + tramos + '):'); fallos.forEach(f => console.log(f)); process.exit(1); }
  console.log('OK (' + tramos + '/' + tramos + ') — con App Check colgado la entrada se destraba sola, o recarga una vez, o dice que no hay internet.');
  process.exit(0);
}
