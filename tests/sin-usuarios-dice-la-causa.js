/* Prueba de regresion — la lista de personal vacia dice POR QUE quedo vacia.

   Caso real, 03-12-2026. Se abrio la app publicada (v80) en un navegador que App Check rechazo
   (HTTP 403 al canjear el token de reCAPTCHA Enterprise). Desde ahi Firestore respondio
   `permission-denied` a todo, aunque habia internet, y la pantalla de entrada decia:
   "Sin conexión. Abre la app con internet al menos una vez." — mandaba a buscar senal a quien ya
   la tenia (AGENTS.md §3, regla 11: el mensaje dice la causa).

   Se corre la funcion REAL `cargarUsuariosApp` (y sus ayudantes, si existen) con Firestore falso.
   Uso:  node tests/sin-usuarios-dice-la-causa.js index.html
   Sale 0 si cada causa tiene su mensaje; 1 si no. Contra el codigo anterior al arreglo, falla. */

const fs = require('fs');
const src = fs.readFileSync(process.argv[2] || 'index.html', 'utf8');

// Extrae una funcion por su nombre contando llaves (las de estas funciones no tienen llaves en strings sueltas).
function extraer(cabecera) {
  const i = src.indexOf(cabecera);
  if (i < 0) return '';
  const a = src.indexOf('{', i);
  let n = 0;
  for (let k = a; k < src.length; k++) {
    if (src[k] === '{') n++;
    else if (src[k] === '}' && --n === 0) return src.slice(i, k + 1);
  }
  return '';
}

const cargar = extraer('async function cargarUsuariosApp');
if (!cargar) { console.error('No se encontro cargarUsuariosApp en index.html'); process.exit(1); }
const ayudantes = extraer('function _motivoSinUsuarios') + '\n' + extraer('function _escHtml');

const fallos = [];
let pasan = 0;
function chequear(ok, detalle) { if (ok) pasan++; else fallos.push('  ✗ ' + detalle); }

async function correr({ onLine, error, cache }) {
  const lista = { innerHTML: '' };
  const window = {
    _firebaseReady: true,
    firebase: { firestore: () => ({ collection: () => ({ get: () => Promise.reject(error) }) }) },
  };
  const deps = {
    window,
    navigator: { onLine },
    document: { getElementById: (id) => (id === 'lista-usuarios' ? lista : null) },
    console: { warn() {}, log() {}, error() {} },
    setTimeout: () => {},
    _getUsuariosCached: () => (cache ? [{ nombre: 'Lucas' }] : null),
    _renderListaUsuarios: () => {},
    _cacheUsuarios: () => {},
  };
  const nombres = Object.keys(deps);
  const fn = new Function(...nombres, ayudantes + '\n' + cargar + '\nreturn cargarUsuariosApp;')(...nombres.map(k => deps[k]));
  await fn();
  return lista.innerHTML;
}

const SIN_CONEXION = 'Sin conexión';
const VERIFICACION = 'verificación de seguridad';

(async () => {
  // 1. Hay internet y el servidor rechaza (App Check / reglas): NO es falta de senal.
  const r1 = await correr({ onLine: true, error: { code: 'permission-denied', message: 'Missing or insufficient permissions.' } });
  chequear(r1.includes(VERIFICACION), 'con internet y permission-denied debe decir que no paso la verificacion; dijo: ' + JSON.stringify(r1));
  chequear(!r1.includes(SIN_CONEXION), 'con internet y permission-denied NO debe decir "Sin conexión"; dijo: ' + JSON.stringify(r1));

  // 2. El telefono sabe que no tiene red: sigue siendo "Sin conexión", aunque el codigo diga permission-denied.
  const r2 = await correr({ onLine: false, error: { code: 'permission-denied' } });
  chequear(r2.includes(SIN_CONEXION), 'sin red debe decir "Sin conexión"; dijo: ' + JSON.stringify(r2));

  // 3. Error de red (Firestore `unavailable`) con onLine mintiendo: "Sin conexión".
  const r3 = await correr({ onLine: true, error: { code: 'unavailable', message: 'Failed to get document because the client is offline.' } });
  chequear(r3.includes(SIN_CONEXION), 'con `unavailable` debe decir "Sin conexión"; dijo: ' + JSON.stringify(r3));

  // 4. Error sin codigo (null): no se cae y dice "Sin conexión".
  const r4 = await correr({ onLine: true, error: null });
  chequear(r4.includes(SIN_CONEXION), 'con un error sin codigo debe decir "Sin conexión"; dijo: ' + JSON.stringify(r4));

  // 5. Con la lista ya pintada desde el cache, no se pisa con ningun aviso.
  const r5 = await correr({ onLine: true, error: { code: 'permission-denied' }, cache: true });
  chequear(r5 === '', 'con cache la lista no se reemplaza por un aviso; quedo: ' + JSON.stringify(r5));

  const total = pasan + fallos.length;
  if (fallos.length) {
    console.log('FALLA: ' + fallos.length + ' de ' + total + '\n' + fallos.join('\n'));
    process.exit(1);
  }
  console.log('Todo OK: ' + pasan + ' de ' + total + ' — la lista vacia dice si falta senal o si el servidor rechazo la verificacion.');
})().catch(e => { console.log('FALLA: la prueba se cayo: ' + (e && e.stack || e)); process.exit(1); });
