/* Prueba de regresion — con señal, la entrada no dice «sin señal» (07-12-2026).

   Caso: Pedro (Administrador), con 5G y 4G a full, recibio «Sin señal no se puede entrar como
   administrador o supervisor. Entra con señal.» (captura y audio del 07-dic). La app decia «sin señal»
   ante CUALQUIER cosa que no fuera un rechazo de Firebase. Medido con el SDK real 9.23.0 (config falsa,
   servicios interceptados): Auth pide el token de App Check antes de cada pedido; si reCAPTCHA no carga
   o el canje no responde, signInWithEmailAndPassword se cuelga sin llegar al servidor. Un corte de la
   conexion da auth/network-request-failed al instante.

   Ejecuta el bloque REAL de index.html (desde `const AUTH_ETAPA` hasta la navegacion) con un
   firebase.auth() y un App Check falsos. Que se exige:
   1. Pedro en linea, App Check colgado y el inicio de sesion colgado: dice que la verificacion de
      seguridad no respondio y que cierre y abra la app; no «sin señal». No pasa del plazo.
   2. Pedro en linea, la conexion se corta una vez al instante: se reintenta solo y entra.
   3. Se corta dos veces: dice que se corto la conexion (no «sin señal»).
   4. Sin respuesta en el plazo con App Check sano: dice que el servidor no respondio a tiempo.
   5. Otro codigo de Firebase: lo nombra, para que la captura diga cual fue.
   6. Sin el SDK de Auth y sin poder recargarlo, en linea: dice que no cargo la entrada.
   7. SIN señal de verdad (navigator.onLine === false): sigue diciendo «sin señal», y no reintenta.
   8. Tecnico en linea, sin verificador, sin respuesta: dice la causa, no «la primera vez… con señal».
   9. Tecnico con verificador y el servidor colgado: entra con el verificador, como antes.
   10. Confirmar una accion como Administrador con App Check colgado: dice la causa, no «sin señal».
   11. Cada mensaje cabe en el toast de 9 s (15 caracteres por segundo, 0,8 s para notarlo).
   12. (Revisor, obs. 2) App Check sin responder con reCAPTCHA YA cargado (puede ser la señal): la
       referencia es otra y el texto no promete que cerrar la app lo arregle.
   13. (Revisor, obs. 3) Tecnico en linea con el verificador vencido (14 dias) o borrado (5 PIN): el aviso
       dice eso, ademas de que el servidor no respondio.
   14. (Revisor, obs. 6) Un error sin codigo no se atribuye al servidor.
   15. (Revisor, 2a vuelta) Piso de 3 s del segundo intento cuando la pausa se atrasa.
   16. (Revisor, 2a vuelta) Verificador vencido y error del servidor: no dice «no hubo respuesta».

   Contraprueba (medida el 07-12): contra ce4c41e (antes del arreglo) fallan todos menos el 7 y el 9; contra
   073a921, del 12 al 15; contra 0e24ee0 y 2728ac6 (produccion v82), el 16.

   Uso:  node tests/con-senal-no-dice-sin-senal.js index.html
   Sale 0 si todo se cumple; 1 si no. */

const fs = require('fs');
const src = fs.readFileSync(process.argv[2] || 'index.html', 'utf8');

const fallos = [];
let tramos = 0;
function chequear(ok, detalle) { tramos++; if (!ok) fallos.push('  ✗ ' + detalle); return !!ok; }
function extraer(desde, hasta, nombre) {
  const i = src.indexOf(desde);
  if (i < 0) { chequear(false, 'no se encontro ' + nombre + ' (¿se renombro?)'); return null; }
  const j = src.indexOf(hasta, i);
  if (j < 0) { chequear(false, 'no se encontro el final de ' + nombre); return null; }
  return src.slice(i, j);
}
const bloque = extraer('const AUTH_ETAPA = 1;', '// =========== NAVEGACION', 'el bloque de Firebase Auth');
const mTimeout = src.match(/function _conTimeout\(promise, ms, etiqueta\) \{[\s\S]*?\n\}/);
const mSalir = src.match(/function cerrarSesion\(\) \{[\s\S]*?\n\}/);
if (!mTimeout) chequear(false, 'no se encontro _conTimeout');
if (!mSalir) chequear(false, 'no se encontro cerrarSesion');

// Valores SOLO de prueba.
const PIN_ANA = '4821', CLAVE_PEDRO = 'clave-solo-de-prueba-admin';
const PLAZO_MS = 600;
const SIN_SENAL = /sin señal/i;
const TOAST_CABE = Math.floor((9000 - 800) / 1000 * 15);   // 123 caracteres

function montar(op) {
  op = op || {};
  const mem = op.mem || {};
  const localStorage = { getItem: k => (k in mem ? mem[k] : null), setItem: (k, v) => { mem[k] = String(v); }, removeItem: k => { delete mem[k]; } };
  const cuentas = {};
  // fallas: lista de lo que hace cada intento, en orden; cuando se acaba, responde normal.
  const modo = { red: true, fallas: [], cuelgaSiempre: false, intentos: 0 };
  let actual = null;
  const auth = {
    get currentUser() { return actual; },
    onAuthStateChanged(cb) { setTimeout(() => cb(actual), 0); return () => {}; },
    signOut() { actual = null; return Promise.resolve(); },
    signInWithEmailAndPassword(correo, clave) {
      modo.intentos++;
      const f = modo.cuelgaSiempre ? 'cuelga' : modo.fallas.shift();
      if (!modo.red) return Promise.reject(Object.assign(new Error('red'), { code: 'auth/network-request-failed' }));
      if (f === 'cuelga') return new Promise(() => {});
      if (f && f.indexOf('auth/') === 0) return Promise.reject(Object.assign(new Error('x'), { code: f }));
      if (f === 'sin-codigo') return Promise.reject(new TypeError('algo raro'));
      const responder = () => {
        if (cuentas[correo] !== undefined && cuentas[correo] === clave) { actual = { uid: correo.split('@')[0] }; return { user: actual }; }
        throw Object.assign(new Error('x'), { code: 'auth/invalid-credential' });
      };
      if (f === 'lento') return new Promise(res => setTimeout(res, 200)).then(responder);   // responde bien, en 200 ms
      return Promise.resolve().then(responder);
    }
  };
  const appCheck = { getToken() { return op.appCheckColgado ? new Promise(() => {}) : Promise.resolve({ token: 'tok' }); } };
  const window = { _appCheckActivo: true, grecaptcha: op.recaptchaCargado ? { enterprise: {} } : undefined, firebase: op.sinSdk ? { appCheck: () => appCheck } : { auth: () => auth, appCheck: () => appCheck } };
  const document = { head: { appendChild(s) { if (op.alCargarScript) op.alCargarScript(s); } }, createElement: () => ({}) };
  const navigator = { get onLine() { return modo.red; } };
  const toasts = [];
  const estado = { usuario: null, cargo: null };
  let respuestaPedir = null;
  const codigo = mTimeout[0] + '\n' +
    bloque.replace('const AUTH_MS_INICIO = 15000;', 'const AUTH_MS_INICIO = ' + PLAZO_MS + ';')
          .replace('const AUTH_REINTENTO_RED_MS = 1500;', 'const AUTH_REINTENTO_RED_MS = 50;') + '\n' + mSalir[0] +
    '\nreturn { _entrarConCuenta, verificarPasswordAdmin, _correoDeCuenta, _claveFirebaseDePin, FICHAS: _FICHAS,' +
    ' SIN_SENAL_PRIVILEGIADO, PRIMERA_VEZ_CON_SENAL,' +
    ' textos: typeof _FALLO_ENTRADA !== "undefined" ? _FALLO_ENTRADA : {},' +
    ' textoDe: typeof _textoFalloEntrada === "function" ? _textoFalloEntrada : function(){ return ""; } };';
  // Sin internet de verdad: `fetch` y `sessionStorage` falsos (la recuperacion de la entrada los usa).
  const sesion = {};
  const sessionStorage = { getItem: k => (k in sesion ? sesion[k] : null), setItem: (k, v) => { sesion[k] = String(v); } };
  const fetch = () => Promise.resolve({ ok: true });
  // pausaLenta: la pausa del reintento (50 ms en la prueba) dura 700 ms, mas que el plazo entero
  // (la app paso a segundo plano). Lo que mide: el piso de 3 s del segundo intento (revisor, obs. 6).
  const st = op.pausaLenta ? (fn, ms, ...a) => setTimeout(fn, ms === 50 ? 700 : ms, ...a) : setTimeout;
  const api = new Function('setTimeout', 'fetch', 'sessionStorage', 'window', 'localStorage', 'toast', '_pedirTexto', 'estado', 'document', 'navigator',
    '_obtenerOTsPendientes', 'cargarOTsPausadas', '_cargarCorreosPendientes', '_leerEnlacesPDFPendientes',
    '_leerCierresPausadaPendientes', '_leerBajasPendientes', 'guardarBorradorOTActual', 'go',
    'sincronizarOTsPendientes', 'sincronizarEnlacesPDFPendientes', codigo)(
    st, fetch, sessionStorage, window, localStorage, m => toasts.push(m), async () => respuestaPedir, estado, document, navigator,
    async () => [], () => [], () => [], () => [], () => [], () => [], () => {}, () => {}, () => {}, () => {});
  api.FICHAS['Ana Prueba'] = { uid: 'u_ana', correo: api._correoDeCuenta('u_ana'), cargo: 'Tecnico en terreno' };
  api.FICHAS['Beto Prueba'] = { uid: 'u_beto', correo: api._correoDeCuenta('u_beto'), cargo: 'Tecnico en terreno' };
  api.FICHAS['Pedro Prueba'] = { uid: 'u_pedro', correo: api._correoDeCuenta('u_pedro'), cargo: 'Administrador' };
  cuentas[api._correoDeCuenta('u_ana')] = api._claveFirebaseDePin(PIN_ANA);
  cuentas[api._correoDeCuenta('u_beto')] = api._claveFirebaseDePin('7305');
  cuentas[api._correoDeCuenta('u_pedro')] = CLAVE_PEDRO;
  return { api, mem, modo, toasts, estado, setPedir: v => { respuestaPedir = v; } };
}
const DIA = 86400000;
async function tecnicoConLapida(lapida) {
  const t = montar();
  await t.api._entrarConCuenta('Ana Prueba', PIN_ANA, false);              // con señal: deja su verificador
  const k = Object.keys(t.mem).find(x => x.indexOf('emval_verif_') === 0);
  if (lapida === 'vencido' && k) { const v = JSON.parse(t.mem[k]); v.en = Date.now() - 15 * DIA; t.mem[k] = JSON.stringify(v); }
  if (lapida === 'fallos' && k) t.mem[k] = JSON.stringify({ fin: 'fallos', en: Date.now() });
  const t2 = montar({ mem: t.mem }); t2.modo.cuelgaSiempre = true;
  return { k, r: await t2.api._entrarConCuenta('Ana Prueba', PIN_ANA, false) };
}
const cronometro = async fn => { const t0 = Date.now(); const r = await fn(); return { r, ms: Date.now() - t0 }; };
const linea = (n, txt, ok) => console.log((n + ')').padEnd(4) + txt + ' ' + (ok ? '✓' : '✗'));

(async () => {
  console.log('Con señal, la entrada dice la causa y no «sin señal»\n');
  if (!bloque || !mTimeout || !mSalir) { terminar(); return; }

  // 1. App Check colgado
  const t1 = montar({ appCheckColgado: true }); t1.modo.cuelgaSiempre = true;
  const e1 = await cronometro(() => t1.api._entrarConCuenta('Pedro Prueba', CLAVE_PEDRO, true));
  const ok1 = !e1.r.ok && /verificación de seguridad/.test(e1.r.msg || '') && /ábrela de nuevo/.test(e1.r.msg) && !SIN_SENAL.test(e1.r.msg) && e1.ms < PLAZO_MS + 400;
  linea(1, 'App Check colgado (' + e1.ms + ' ms) → «' + e1.r.msg + '»', ok1);
  chequear(ok1, 'con App Check colgado y el telefono en linea, Pedro no recibe la causa (dice: «' + e1.r.msg + '»)');

  // 2. Un corte al instante: reintenta y entra
  const t2 = montar(); t2.modo.fallas = ['auth/network-request-failed'];
  const r2 = await t2.api._entrarConCuenta('Pedro Prueba', CLAVE_PEDRO, true);
  const ok2 = r2.ok && t2.modo.intentos === 2;
  linea(2, 'Corte de una vez → ' + (r2.ok ? 'entra' : 'no entra («' + r2.msg + '»)') + ' en ' + t2.modo.intentos + ' intento(s)', ok2);
  chequear(ok2, 'un corte de conexion al instante no se reintenta: Pedro no entra (' + t2.modo.intentos + ' intento/s)');

  // 3. Dos cortes
  const t3 = montar(); t3.modo.fallas = ['auth/network-request-failed', 'auth/network-request-failed'];
  const r3 = await t3.api._entrarConCuenta('Pedro Prueba', CLAVE_PEDRO, true);
  const ok3 = !r3.ok && /Se cortó la conexión/.test(r3.msg || '') && !SIN_SENAL.test(r3.msg);
  linea(3, 'Corte dos veces → «' + r3.msg + '»', ok3);
  chequear(ok3, 'con la conexion cortada y el telefono en linea, dice «' + r3.msg + '»');

  // 4. Sin respuesta, App Check sano
  const t4 = montar(); t4.modo.cuelgaSiempre = true;
  const r4 = await t4.api._entrarConCuenta('Pedro Prueba', CLAVE_PEDRO, true);
  const ok4 = !r4.ok && /no respondió a tiempo/.test(r4.msg || '') && !SIN_SENAL.test(r4.msg);
  linea(4, 'Sin respuesta → «' + r4.msg + '»', ok4);
  chequear(ok4, 'sin respuesta en el plazo (App Check sano) dice «' + r4.msg + '»');

  // 5. Otro codigo
  const t5 = montar(); t5.modo.fallas = ['auth/internal-error'];
  const r5 = await t5.api._entrarConCuenta('Pedro Prueba', CLAVE_PEDRO, true);
  const ok5 = !r5.ok && /auth\/internal-error/.test(r5.msg || '') && !SIN_SENAL.test(r5.msg);
  linea(5, 'Otro código → «' + r5.msg + '»', ok5);
  chequear(ok5, 'un error de Firebase sin traducir no se nombra (dice «' + r5.msg + '»)');

  // 6. Sin SDK y sin poder recargarlo
  const t6 = montar({ sinSdk: true, alCargarScript: s => setTimeout(() => s.onerror && s.onerror(), 10) });
  const r6 = await t6.api._entrarConCuenta('Pedro Prueba', CLAVE_PEDRO, true);
  const ok6 = !r6.ok && /No cargó la entrada/.test(r6.msg || '') && !SIN_SENAL.test(r6.msg);
  linea(6, 'Sin SDK de Auth → «' + r6.msg + '»', ok6);
  chequear(ok6, 'sin el SDK de Auth y en linea dice «' + r6.msg + '»');

  // 7. Sin señal de verdad
  const t7 = montar(); t7.modo.red = false;
  const r7 = await t7.api._entrarConCuenta('Pedro Prueba', CLAVE_PEDRO, true);
  const ok7 = !r7.ok && r7.msg === t7.api.SIN_SENAL_PRIVILEGIADO && t7.modo.intentos === 1;
  linea(7, 'Sin señal de verdad → «' + r7.msg + '», ' + t7.modo.intentos + ' intento(s)', ok7);
  chequear(ok7, 'sin señal de verdad, Pedro no recibe «sin señal» o se reintenta igual');

  // 8. Tecnico en linea sin verificador, sin respuesta
  const t8 = montar(); t8.modo.cuelgaSiempre = true;
  const r8 = await t8.api._entrarConCuenta('Beto Prueba', '7305', false);
  const ok8 = !r8.ok && /no respondió a tiempo/.test(r8.msg || '') && r8.msg !== t8.api.PRIMERA_VEZ_CON_SENAL;
  linea(8, 'Técnico, sin respuesta → «' + r8.msg + '»', ok8);
  chequear(ok8, 'un tecnico en linea sin respuesta del servidor recibe «' + r8.msg + '»');

  // 9. Tecnico con verificador: entra como antes
  const t9 = montar();
  const r9a = await t9.api._entrarConCuenta('Ana Prueba', PIN_ANA, false);       // con señal: deja el verificador
  t9.modo.cuelgaSiempre = true;
  const t9b = montar({ mem: t9.mem }); t9b.modo.cuelgaSiempre = true;
  const r9 = await t9b.api._entrarConCuenta('Ana Prueba', PIN_ANA, false);
  const ok9 = r9a.ok && r9.ok && r9.sinSenal;
  linea(9, 'Técnico con verificador y servidor colgado → ' + (r9.ok ? 'entra con el verificador' : 'NO ENTRA («' + r9.msg + '»)'), ok9);
  chequear(ok9, 'con el servidor colgado, un tecnico con verificador ya no entra');

  // 10. Confirmar como Administrador con App Check colgado
  const t10 = montar({ appCheckColgado: true }); t10.modo.cuelgaSiempre = true;
  t10.estado.usuario = 'Pedro Prueba'; t10.setPedir(CLAVE_PEDRO);
  const c10 = await t10.api.verificarPasswordAdmin();
  const m10 = t10.toasts[t10.toasts.length - 1] || '';
  const ok10 = !c10 && /verificación de seguridad/.test(m10) && !SIN_SENAL.test(m10);
  linea(10, 'Confirmar acción → «' + m10 + '»', ok10);
  chequear(ok10, 'confirmar como Administrador con App Check colgado dice «' + m10 + '»');

  // 11. Caben en el toast
  const largo = 'auth/un-codigo-de-firebase-muy-largo-de-verdad';
  const textos = Object.values(t1.api.textos).concat([t1.api.textoDe({ causa: 'error', code: largo }),
    t1.api.textoDe({ causa: 'error', msg: 'un mensaje de error muy largo de algo que no es firebase' }),
    t1.api.textoDe({ causa: 'error', code: largo }, 'vencido'), t1.api.textoDe({ causa: 'app-check' }, 'vencido'),
    t1.api.textoDe({ causa: 'error', code: largo }, 'fallos'), t1.api.textoDe({ causa: 'recaptcha' }, 'fallos')]);
  const largos = textos.filter(x => x.length > TOAST_CABE);
  // Control: cada texto dice su ref (contra la base vienen vacios y el tramo no puede pasar en blanco).
  const ok11 = textos.length >= 5 && !largos.length && textos.every(x => /\(ref: [^)]+\)/.test(x));
  linea(11, textos.length + ' mensajes, el más largo de ' + Math.max(0, ...textos.map(x => x.length)) + ' caracteres (caben ' + TOAST_CABE + ')', ok11);
  chequear(ok11, 'faltan mensajes o alguno no cabe en el toast de 9 s: ' + largos.join(' | '));

  // 12. App Check sin responder con reCAPTCHA ya cargado
  const t12 = montar({ appCheckColgado: true, recaptchaCargado: true }); t12.modo.cuelgaSiempre = true;
  const r12 = await t12.api._entrarConCuenta('Pedro Prueba', CLAVE_PEDRO, true);
  const ok12 = !r12.ok && /ref: app-check/.test(r12.msg || '') && /señal/.test(r12.msg) && !/ref: app-check/.test(e1.r.msg) && !SIN_SENAL.test(r12.msg);
  linea(12, 'Canje sin respuesta (reCAPTCHA cargado) → «' + r12.msg + '»', ok12);
  chequear(ok12, 'con reCAPTCHA cargado y App Check sin responder no se distingue del script que no cargo, o no se menciona la señal («' + r12.msg + '»)');

  // 13. Tecnico en linea con el verificador vencido o borrado
  const v13 = await tecnicoConLapida('vencido'), f13 = await tecnicoConLapida('fallos');
  const ok13 = !!v13.k && !v13.r.ok && /14 días/.test(v13.r.msg || '') && /servidor/.test(v13.r.msg) && !SIN_SENAL.test(v13.r.msg) &&
    !f13.r.ok && /5 PIN/.test(f13.r.msg || '') && /servidor/.test(f13.r.msg) && !SIN_SENAL.test(f13.r.msg);
  linea(13, 'Técnico en línea, verificador vencido → «' + v13.r.msg + '»; borrado → «' + f13.r.msg + '»', ok13);
  chequear(ok13, 'un tecnico en linea con el verificador vencido o borrado no sabe por que no entra');

  // 14. Error sin codigo
  const t14 = montar(); t14.modo.fallas = ['sin-codigo'];
  const r14 = await t14.api._entrarConCuenta('Pedro Prueba', CLAVE_PEDRO, true);
  const ok14 = !r14.ok && /inesperado/.test(r14.msg || '') && !/servidor respondió/.test(r14.msg) && /algo raro/.test(r14.msg);
  linea(14, 'Error sin código → «' + r14.msg + '»', ok14);
  chequear(ok14, 'un error sin codigo se atribuye al servidor o no lleva referencia («' + r14.msg + '»)');

  // 15. (Revisor, 2a vuelta, problema 4) Piso de 3 s: si la pausa del reintento se atrasa mas que el plazo
  // entero, el segundo intento igual tiene 3 s, y uno que responde bien en 200 ms entra.
  const t15 = montar({ pausaLenta: true }); t15.modo.fallas = ['auth/network-request-failed', 'lento'];
  const c15 = await cronometro(() => t15.api._entrarConCuenta('Pedro Prueba', CLAVE_PEDRO, true));
  const ok15 = c15.r.ok === true && t15.modo.intentos === 2;
  linea(15, 'Pausa atrasada (700 ms > plazo de ' + PLAZO_MS + ') → ' + (c15.r.ok ? 'entra' : 'NO ENTRA «' + c15.r.msg + '»') + ' en ' + t15.modo.intentos + ' intentos, ' + c15.ms + ' ms', ok15);
  chequear(ok15, 'con la pausa del reintento atrasada, el segundo intento no tiene su piso de 3 s y una respuesta buena se pierde');

  // 16. (Revisor, 2a vuelta, problema 5) Tecnico con verificador vencido y el servidor SI respondio (con un
  // error): no se dice «no hubo respuesta», y la ref no se corta antes de los 20 caracteres.
  const t16 = montar();
  const r16 = t16.api.textoDe({ causa: 'error', code: 'auth/internal-error' }, 'vencido');
  const ok16 = !/No hubo respuesta/.test(r16) && /\(ref: auth\/internal-error\)/.test(r16) && r16.length <= TOAST_CABE;
  linea(16, 'Verificador vencido y error del servidor → «' + r16 + '» (' + r16.length + ')', ok16);
  chequear(ok16, 'con el verificador vencido y un error del servidor, el aviso dice que no hubo respuesta o corta la ref');

  terminar();
})().catch(e => { console.error('FALLA — la prueba se cayo:', e && e.message); process.exit(1); });

function terminar() {
  console.log('');
  if (fallos.length) { console.log('FALLA (' + fallos.length + ' de ' + tramos + '):'); fallos.forEach(f => console.log(f)); process.exit(1); }
  console.log('OK (' + tramos + '/' + tramos + ') — con el telefono en linea la entrada dice la causa; «sin señal» queda solo para sin señal.');
  process.exit(0);
}
