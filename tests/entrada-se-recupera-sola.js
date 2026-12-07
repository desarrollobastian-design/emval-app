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
   9.  Todo texto nuevo cabe en el toast de 9 s.
   8.  Control del arnes: la sonda de internet uso el `fetch` falso (no salio a internet de verdad).

   Contraprueba (medida el 07-12): contra 2728ac6 (produccion v82) fallan todos menos el 6 y el 7b, que
   vigilan lo que ya funcionaba. Sin reservar el intento colgado falla el 1b; sin soltarlo, el 7b; sin
   retomar cuando reCAPTCHA ya estaba, el 1c.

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
    rcCargaAlReintentar: op.rcCargaAlReintentar !== false, red: true };
  let actual = null;
  const auth = {
    get currentUser() { return actual; },
    onAuthStateChanged(cb) { setTimeout(() => cb(actual), 0); return () => {}; },
    signOut() { mundo.salidas = (mundo.salidas || 0) + 1; actual = null; return Promise.resolve(); },
    // Como el SDK real: si App Check esta colgado, el inicio de sesion espera; al destrabarse, sigue.
    signInWithEmailAndPassword(correo, clave) {
      mundo.intentos++;
      const responder = () => {
        if (cuentas[correo] !== undefined && cuentas[correo] === clave) { actual = { uid: correo.split('@')[0] }; return { user: actual }; }
        throw Object.assign(new Error('x'), { code: 'auth/invalid-credential' });
      };
      if (!mundo.colgado) return Promise.resolve().then(responder);
      return new Promise((res, rej) => { mundo.alDestrabar = mundo.alDestrabar || []; mundo.alDestrabar.push(() => { try { res(responder()); } catch (e) { rej(e); } }); });
    }
  };
  mundo.auth = auth;
  const destrabar = () => { mundo.colgado = false; (mundo.alDestrabar || []).splice(0).forEach(f => f()); };
  mundo.destrabar = destrabar;
  const appCheck = { getToken() { return mundo.colgado ? new Promise(res => { mundo.alDestrabar = mundo.alDestrabar || []; mundo.alDestrabar.push(() => res({ token: 't' })); }) : Promise.resolve({ token: 't' }); } };
  const window = { _appCheckActivo: true, firebase: { auth: () => auth, appCheck: () => appCheck } };
  if (op.recaptchaCargado) window.grecaptcha = { enterprise: {} };
  // El <script> que App Check dejo en el DOM con su `onload` (el aviso de «cargo»).
  const scriptViejo = { src: 'https://www.google.com/recaptcha/enterprise.js', onload: function(){ destrabar(); } };
  const document = {
    querySelectorAll: () => op.sinScriptViejo ? [] : [scriptViejo],
    createElement: () => ({}),
    head: { appendChild(s) {
      if (!/recaptcha\/enterprise\.js/.test(s.src || '')) return;   // (el SDK de Auth no se recarga en esta prueba)
      mundo.scriptsNuevos++;
      setTimeout(() => {
        if (mundo.rcCargaAlReintentar) { window.grecaptcha = { enterprise: {} }; s.onload && s.onload(); }
        else s.onerror && s.onerror();
      }, 10);
    } }
  };
  const navigator = { get onLine() { return mundo.red; } };
  const fetch = () => { mundo.pedidosRed++;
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
          .replace('const AUTH_MS_RETOMAR = 8000;', 'const AUTH_MS_RETOMAR = 300;') + '\n' + mSalir[0] +
    '\nreturn { _entrarConCuenta, verificarPasswordAdmin, _correoDeCuenta, _claveFirebaseDePin, FICHAS: _FICHAS,' +
    ' clave: typeof RECARGA_ENTRADA_KEY !== "undefined" ? RECARGA_ENTRADA_KEY : "emval_recarga_entrada",' +
    ' recargando: typeof RECARGANDO_ENTRADA !== "undefined" ? RECARGANDO_ENTRADA : "" };';
  const api = new Function('fetch', 'sessionStorage', 'window', 'localStorage', 'toast', '_pedirTexto', 'estado', 'document', 'navigator',
    '_obtenerOTsPendientes', 'cargarOTsPausadas', '_cargarCorreosPendientes', '_leerEnlacesPDFPendientes',
    '_leerCierresPausadaPendientes', '_leerBajasPendientes', 'guardarBorradorOTActual', 'go',
    'sincronizarOTsPendientes', 'sincronizarEnlacesPDFPendientes', codigo)(
    fetch, sessionStorage, window, localStorage, m => toasts.push(m), async () => respuestaPedir, estado, document, navigator,
    async () => [], () => [], () => [], () => [], () => [], () => [], () => {}, () => {}, () => {}, () => {});
  api.FICHAS['Ana Prueba'] = { uid: 'u_ana', correo: api._correoDeCuenta('u_ana'), cargo: 'Tecnico en terreno' };
  api.FICHAS['Pedro Prueba'] = { uid: 'u_pedro', correo: api._correoDeCuenta('u_pedro'), cargo: 'Administrador' };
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

  // 2. Tampoco carga la segunda vez: pide recargar la pagina
  const t2 = montar({ colgado: true, rcCargaAlReintentar: false });
  const r2 = await entrarPedro(t2);
  const ok2 = !r2.ok && r2.recargar === true && /verificación de seguridad/.test(r2.msg || '');
  linea(2, 'Tampoco carga al reintentar → recargar: ' + !!r2.recargar + ' · «' + r2.msg + '»', ok2);
  chequear(ok2, 'si reCAPTCHA no carga ni al reintentar, la app no pide recargar la pagina');

  // 3. Sin internet aunque el telefono diga que si
  const t3 = montar({ colgado: true, internet: false });
  const r3 = await entrarPedro(t3);
  const ok3 = !r3.ok && !r3.recargar && /no tiene internet/.test(r3.msg || '') && t3.mundo.scriptsNuevos === 0;
  linea(3, 'Sin internet → recargar: ' + !!r3.recargar + ' · «' + r3.msg + '»', ok3);
  chequear(ok3, 'sin internet de verdad, la app no lo dice o intenta recargar igual');

  // 4. Ya se recargo hace poco: no otra vez
  const t4 = montar({ colgado: true, rcCargaAlReintentar: false, sesion: {} });
  t4.sesion[t4.api.clave] = JSON.stringify({ nombre: 'Pedro Prueba', en: Date.now() - 60000, vuelto: true });
  const r4 = await entrarPedro(t4);
  const ok4 = !r4.ok && !r4.recargar && /ya se recargó/.test(r4.msg || '');
  linea(4, 'Recargó hace 1 min → recargar: ' + !!r4.recargar + ' · «' + r4.msg + '»', ok4);
  chequear(ok4, 'la app recarga otra vez antes de 3 min (bucle) o no dice que ya recargo');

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

  // 7b. El intento que no se retomo vuelve a su revision tardia: si responde despues, esa sesion se cierra
  t7b.mundo.destrabar();
  await new Promise(res => setTimeout(res, 50));
  const ok7b = t7b.mundo.salidas === 1 && !t7b.mundo.auth.currentUser;
  linea('7b', '   el intento abandonado responde tarde → cierres: ' + (t7b.mundo.salidas || 0) + ', sesión abierta: ' + !!t7b.mundo.auth.currentUser, ok7b);
  chequear(ok7b, 'un intento reservado y no retomado deja abierta una sesion que nadie reviso');

  // 9. Todo lo que ve el tecnico cabe en el toast de 9 s (regla 11: 122 caracteres)
  const vistos = [r2.msg, r3.msg, r4.msg, r5.msg, t1.api.recargando].concat(t1.toasts, t2.toasts, t3.toasts, t4.toasts);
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
