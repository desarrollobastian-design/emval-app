/* Con señal, la entrada de Pedro no dice «sin señal» (07-12-2026), por la interfaz y en un telefono emulado.

   Caso: Pedro, con 5G y 4G a full, recibio «Sin señal no se puede entrar como administrador o
   supervisor. Entra con señal.» (captura y audio del 07-dic). Medido con el SDK real 9.23.0: si App
   Check se cuelga (reCAPTCHA no carga o el canje no responde), signInWithEmailAndPassword espera para
   siempre y no llega al servidor; un corte de la conexion da auth/network-request-failed al instante.
   Recorrido, con el teclado y la pantalla del telefono:

     1. LINEA DE CONTROL: con señal, Pedro entra con su contraseña de siempre.
     2. La conexion se corta UNA vez al instante: la app reintenta sola y Pedro entra (2 intentos).
     3. App Check colgado y Auth colgado, el telefono en linea: a los 15 s el aviso bajo el campo dice
        que la verificacion de seguridad no respondio y que cierre y abra la app; no «sin señal».
        ← aca falla la version anterior: decia «Sin señal no se puede entrar como administrador».
     4. Sin señal de verdad (el telefono sin red): sigue diciendo «Sin señal…».
     5. (Recuperacion automatica, 07-12) App Check colgado y no se puede destrabar en la pagina: la app se
        recarga SOLA, vuelve a la pantalla de Pedro con el aviso, y con la verificacion sana Pedro entra.

   Usa la nube falsa de nube-compartida.js y el Auth falso de stub-auth.js: no toca Firebase.
   Uso:
     export NODE_PATH="C:/Users/corex/AppData/Roaming/npm/node_modules"
     node tests/offline/preparar.js <ref-sin-el-cambio>
     cd tests/offline/sitio && python -m http.server 8765
     node tests/offline/prueba-entrar-con-senal.js http://127.0.0.1:8765/index.html    # 0
     node tests/offline/prueba-entrar-con-senal.js http://127.0.0.1:8765/prefix.html   # CONTRAPRUEBA: 1 */

const { chromium } = require('playwright');
const crypto = require('crypto');
const path = require('path');
const { crearNube, STUB_NUBE } = require('./nube-compartida');

const URL = process.argv[2] || 'http://127.0.0.1:8765/index.html';
const ETIQUETA = /prefix/.test(URL) ? 'prefix' : 'index';
const fallos = [];
const P = (...a) => console.log(...a);
function chequear(ok, detalle) { if (!ok) fallos.push('  ✗ ' + detalle); return !!ok; }

// Valores SOLO de prueba (no son de nadie).
const CLAVE_PRUEBA = 'clave-solo-de-prueba';
const HASH_PEDRO = crypto.createHash('sha256').update(CLAVE_PRUEBA).digest('hex');

const nube = crearNube({
  tecnicos: [
    { _id: 'u_pedro', nombre: 'Pedro Arce', cargo: 'Administrador', letra: 'P', passwordHash: HASH_PEDRO },
    { _id: 'u_ana', nombre: 'Ana Prueba', cargo: 'Tecnico en terreno', pin: '4821', letra: 'A' }
  ],
  cadenas: [{ _id: 'c1', nombre: 'UNIMARC', color: '#DC2626', logo: '', letra: 'U', orden: 0,
    sucursales: [{ nombre: 'UNIMARC PENCO', centro: '720' }] }],
  ordenes: [], cotizaciones: []
});

async function abrirApp(page) {
  await page.goto(URL);
  await page.waitForTimeout(600);
  await page.evaluate(STUB_NUBE);
  await page.evaluate(() => { cargarUsuariosApp(); cargarCadenasApp(); });
  await page.waitForTimeout(700);
}
async function volverALista(page) {
  await page.evaluate(() => { if (typeof cerrarSesion === 'function' && estado.usuario) cerrarSesion(); go('s-usuarios'); });
  await page.waitForTimeout(300);
}
// Entra como Pedro por la interfaz y espera hasta `esperaMs` a que entre o a que aparezca el aviso.
async function entrarPedro(page, esperaMs) {
  await page.locator('.usuario-item', { hasText: 'Pedro Arce' }).first().click();
  await page.waitForTimeout(400);
  await page.fill('#admin-pass-input', CLAVE_PRUEBA);
  const intentos0 = await page.evaluate(() => (window.__AUTH_INTENTOS || []).length);
  const t0 = Date.now();
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => {
    const pant = (document.querySelector('.screen.active') || {}).id;
    const e = document.getElementById('admin-pass-error');
    return pant === 's-supervisor' || (e && e.style.display !== 'none' && e.textContent.trim());
  }, null, { timeout: esperaMs }).catch(() => {});
  const r = await page.evaluate(() => ({ pantalla: (document.querySelector('.screen.active') || {}).id,
    clave: ((document.getElementById('admin-pass-input') || {}).value || ''),
    aviso: (function(){ const e = document.getElementById('admin-pass-error'); return e && e.style.display !== 'none' ? e.textContent.trim() : ''; })(),
    intentos: (window.__AUTH_INTENTOS || []).length }));
  r.ms = Date.now() - t0; r.intentos -= intentos0;
  return r;
}

(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 412, height: 915 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await nube.conectar(ctx);
  await ctx.route('**/api.cloudinary.com/**', r => r.abort());
  // La sonda de internet de la recuperacion (HEAD a gstatic) responde aca: la prueba no sale a internet.
  await ctx.route('**/firebase-auth-compat.js?sonda=*', r => r.fulfill({ status: 200, body: '' }));
  const page = await ctx.newPage();
  page.on('pageerror', e => P('  [error en el telefono]', String(e).slice(0, 200)));

  // 1. Linea de control
  await abrirApp(page);
  const r1 = await entrarPedro(page, 8000);
  P('1) Con señal      → Pedro ' + (r1.pantalla === 's-supervisor' ? 'entra al panel ✓' : 'NO ENTRA (' + r1.pantalla + ', «' + r1.aviso + '») ✗'));
  chequear(r1.pantalla === 's-supervisor', 'LINEA DE CONTROL: con señal Pedro no entra — el guion no llega a la app');

  // 2. Un corte al instante
  await volverALista(page);
  await page.evaluate(() => { window.__AUTH_CORTES = 1; });
  const r2 = await entrarPedro(page, 8000);
  P('2) Un corte       → ' + (r2.pantalla === 's-supervisor' ? 'entra al panel' : 'NO ENTRA («' + r2.aviso + '»)') + ' en ' + r2.intentos + ' intento(s) ' + (r2.pantalla === 's-supervisor' && r2.intentos === 2 ? '✓' : '✗'));
  chequear(r2.pantalla === 's-supervisor' && r2.intentos === 2, 'con un corte de conexion al instante Pedro no entra (la app no reintenta)');
  await page.evaluate(() => { window.__AUTH_CORTES = 0; });

  // 3. App Check colgado, el telefono en linea
  await volverALista(page);
  await page.evaluate(() => {
    window._appCheckActivo = true;
    window.firebase.appCheck = function(){ return { getToken: function(){ return new Promise(function(){}); } }; };
    window.__AUTH_CUELGA = true;
    // Ya se recargo hace un momento: la recuperacion no vuelve a recargar y el aviso dice la causa.
    try { sessionStorage.setItem('emval_recarga_entrada', JSON.stringify({ nombre: 'Pedro Arce', en: Date.now(), vuelto: true })); } catch (e) {}
  });
  const r3 = await entrarPedro(page, 25000);
  await page.screenshot({ path: path.join(__dirname, 'entrar-con-senal-' + ETIQUETA + '.png') });
  const ok3 = r3.pantalla !== 's-supervisor' && /verificación de seguridad/.test(r3.aviso) && !/sin señal/i.test(r3.aviso);
  P('3) App Check      → a los ' + Math.round(r3.ms / 1000) + ' s: «' + r3.aviso + '» ' + (ok3 ? '✓' : '✗'));
  chequear(ok3, 'con el telefono en linea y App Check colgado, el aviso no dice la causa: «' + r3.aviso + '»');
  chequear(r3.ms < 20000, 'el aviso tarda mas que el plazo de 15 s (' + r3.ms + ' ms)');
  // Tras cualquier fallo el campo se vacia: con el ojo, quien tome el telefono leeria la clave
  // (revisor, 2a vuelta, problema 2; Bastián, 07-12-2026: vaciar siempre).
  P('   y la contraseña ' + (r3.clave === '' ? 'no queda escrita ✓' : 'QUEDÓ ESCRITA en el campo ✗'));
  chequear(r3.clave === '', 'tras un fallo, la contraseña queda escrita en el campo y se puede leer con el ojo');
  await page.evaluate(() => { window.__AUTH_CUELGA = false; window._appCheckActivo = false; });

  // 4. Sin señal de verdad
  await volverALista(page);
  await ctx.setOffline(true);
  await page.waitForTimeout(300);
  const r4 = await entrarPedro(page, 8000);
  const ok4 = r4.pantalla !== 's-supervisor' && /^Sin señal no se puede entrar/.test(r4.aviso);
  P('4) Sin señal      → «' + r4.aviso + '» ' + (ok4 ? '✓' : '✗'));
  chequear(ok4, 'sin señal de verdad no se dice «Sin señal…» (dice «' + r4.aviso + '»)');
  await ctx.setOffline(false);

  // 5. Recuperacion: se recarga sola y vuelve a la pantalla de Pedro
  await volverALista(page);
  await page.evaluate(() => { try { sessionStorage.removeItem('emval_recarga_entrada'); } catch (e) {} });
  await page.evaluate(() => {
    window._appCheckActivo = true;
    window.firebase.appCheck = function(){ return { getToken: function(){ return new Promise(function(){}); } }; };
    window.__AUTH_CUELGA = true;
  });
  const recargo = page.waitForEvent('load', { timeout: 40000 }).then(() => true, () => false);
  await entrarPedro(page, 25000);
  const huboRecarga = await recargo;
  // Tras la recarga el sitio de prueba trae su stub propio (NELSON PRUEBA): se reconecta la nube de esta
  // prueba, como haria Firebase real al leer `directorio`. La app reintenta volver a Pedro hasta 10 s.
  if (huboRecarga) await page.evaluate(STUB_NUBE).then(() => page.evaluate(() => { cargarUsuariosApp(); }));
  await page.waitForTimeout(2500);
  const r5 = await page.evaluate(() => ({ pantalla: (document.querySelector('.screen.active') || {}).id,
    quien: (document.getElementById('pin-nombre-display') || {}).textContent || '',
    aviso: (function(){ const e = document.getElementById('admin-pass-error'); return e && e.style.display !== 'none' ? e.textContent.trim() : ''; })(),
    marca: (function(){ try { return sessionStorage.getItem('emval_recarga_entrada'); } catch (e) { return 'ERR'; } })(),
    fichas: (typeof _FICHAS !== 'undefined') ? Object.keys(_FICHAS) : 'NO', firebase: typeof window.firebase, items: document.querySelectorAll('.usuario-item').length }));
  if (process.env.DIAG) P('   [diag] ' + JSON.stringify(r5));
  await page.screenshot({ path: path.join(__dirname, 'entrar-tras-recarga-' + ETIQUETA + '.png') });
  const ok5a = huboRecarga && r5.pantalla === 's-pin' && /Pedro Arce/.test(r5.quien) && /Se recargó la app/.test(r5.aviso);
  P('5) Recuperación   → ' + (huboRecarga ? 'se recargó sola' : 'NO SE RECARGÓ') + ', vuelve a: ' + r5.pantalla + ' / ' + r5.quien + ' · «' + r5.aviso + '» ' + (ok5a ? '✓' : '✗'));
  chequear(ok5a, 'con App Check colgado la app no se recarga sola o no vuelve a la pantalla de Pedro con el aviso');
  // Tras la recarga la verificacion esta sana (App Check y Auth ya no estan colgados): Pedro entra.
  await page.fill('#admin-pass-input', CLAVE_PRUEBA);
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => (document.querySelector('.screen.active') || {}).id === 's-supervisor', null, { timeout: 8000 }).catch(() => {});
  const p5 = await page.evaluate(() => (document.querySelector('.screen.active') || {}).id);
  P('   y con la verificación sana, Pedro ' + (p5 === 's-supervisor' ? 'entra al panel ✓' : 'NO ENTRA (' + p5 + ') ✗'));
  chequear(p5 === 's-supervisor', 'despues de la recarga automatica Pedro no puede entrar');

  await browser.close();
  if (fallos.length) {
    console.log('\nFALLA — ' + fallos.length + ' problema(s):');
    fallos.forEach(f => console.log(f));
    process.exit(1);
  }
  console.log('\nOK — con el telefono en linea Pedro recibe la causa (y un corte se reintenta solo); «sin señal» queda para sin señal.');
  process.exit(0);
})().catch(e => { console.error('\nFALLA — el guion se cayo:', e); process.exit(1); });
