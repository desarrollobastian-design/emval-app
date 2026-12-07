/* MEDICION (no es prueba de regresion): que hace el SDK REAL de Firebase 9.23.0 cuando App Check se cuelga.
   07-12-2026, caso «con señal me dice sin señal» (AGENTS-detalle.md, «Con señal, la entrada no dice "sin señal"»).

   Carga los tres SDK reales desde gstatic (necesita internet SOLO para eso) en una pagina servida con
   page.route en el dominio de Pages, con config FALSA (proyecto "probe-falso") y TODO lo demas interceptado:
   reCAPTCHA Enterprise, el canje de App Check e Identity Toolkit. No toca Firebase ni la cuenta de EMVAL.
   Escenarios (resultado del 07-dic, Chromium de Playwright):
     A control      : reCAPTCHA carga, App Check canjea, Identity Toolkit responde  -> error de clave en ms
     B rc-no-carga  : el script de reCAPTCHA Enterprise falla al cargar               -> COLGADO a los 20 s, 0 pedidos a Auth
     C canje-cuelga : reCAPTCHA carga pero el canje de App Check no responde          -> COLGADO a los 20 s, 0 pedidos a Auth
     D canje-403    : App Check rechaza el canje (403)                                -> Auth sigue, error de clave en ms
     E red-cortada  : Identity Toolkit corta la conexion                              -> auth/network-request-failed en ms
     F recuperacion : reCAPTCHA falla la 1a vez; a los 3 s se corre _recargarRecaptcha DE index.html
                      (la funcion real de la app)                                     -> 'ok' y el signIn colgado TERMINA
   Uso:
     export NODE_PATH="C:/Users/corex/AppData/Roaming/npm/node_modules"
     node tests/offline/medir-sdk-app-check.js */
const { chromium } = require('playwright');
const path = require('path');
const fsApp = require('fs');
const mRecargar = fsApp.readFileSync(path.join(__dirname, '..', '..', 'index.html'), 'utf8').match(/function _recargarRecaptcha\(ms\) \{[\s\S]*?\n\}/);

const ORIGEN = 'https://desarrollobastian-design.github.io';
const HTML = `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body>
<script src="https://www.gstatic.com/firebasejs/9.23.0/firebase-app-compat.js"></script>
<script src="https://www.gstatic.com/firebasejs/9.23.0/firebase-app-check-compat.js"></script>
<script src="https://www.gstatic.com/firebasejs/9.23.0/firebase-auth-compat.js"></script>
<script>
firebase.initializeApp({ apiKey: 'AIza-FALSA-solo-prueba', authDomain: 'probe-falso.firebaseapp.com',
  projectId: 'probe-falso', appId: '1:1:web:probefalso' });
firebase.appCheck().activate(new firebase.appCheck.ReCaptchaEnterpriseProvider('sitekey-falsa'), true);
window.__probar = function(ms) {
  const t0 = Date.now();
  const p = firebase.auth().signInWithEmailAndPassword('nadie@probe-falso.invalid', 'x')
    .then(function(){ return { fin: 'ok', ms: Date.now() - t0 }; },
          function(e){ return { fin: 'error', code: e && e.code, ms: Date.now() - t0 }; });
  const plazo = new Promise(function(res){ setTimeout(function(){ res({ fin: 'SIGUE COLGADO', ms: ms }); }, ms); });
  return Promise.race([p, plazo]);
};
</script></body></html>`;

const FAKE_RC = `(function(){ var cb = null; window.grecaptcha = { enterprise: {
  ready: function(f){ setTimeout(f, 0); },
  render: function(el, p){ cb = p && p.callback; return 0; },
  execute: function(){ if (cb) cb(); return Promise.resolve('token-recaptcha-falso'); } } }; })();`;

async function escenario(browser, nombre, op) {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const vistos = { identitytoolkit: 0, canje: 0, recaptcha: 0, fuga: [] };
  await page.route('**/*', async route => {
    const u = route.request().url();
    if (u === ORIGEN + '/probe.html') return route.fulfill({ status: 200, contentType: 'text/html', body: HTML });
    if (u.startsWith('https://www.gstatic.com/firebasejs/9.23.0/')) return route.continue();   // el SDK real
    if (u.startsWith('https://www.google.com/recaptcha/enterprise.js')) {
      vistos.recaptcha++;
      if (op.rcNoCarga || (op.rcFallaPrimera && vistos.recaptcha === 1)) return route.abort('failed');
      return route.fulfill({ status: 200, contentType: 'application/javascript', body: FAKE_RC });
    }
    if (u.includes('content-firebaseappcheck.googleapis.com')) {
      vistos.canje++;
      if (op.canjeCuelga) return;                       // nunca responde
      if (op.canje403) return route.fulfill({ status: 403, contentType: 'application/json', body: '{"error":{"code":403,"message":"App attestation failed.","status":"PERMISSION_DENIED"}}' });
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ token: 'tok-appcheck-falso', ttl: '3600s' }) });
    }
    if (u.includes('identitytoolkit.googleapis.com')) {
      vistos.identitytoolkit++;
      if (op.redCortada) return route.abort('internetdisconnected');
      return route.fulfill({ status: 400, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' },
        body: JSON.stringify({ error: { code: 400, message: 'INVALID_LOGIN_CREDENTIALS', errors: [] } }) });
    }
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' } });
    vistos.fuga.push(u);
    return route.abort('blockedbyclient');              // nada mas sale a internet
  });
  await page.goto(ORIGEN + '/probe.html');
  await page.waitForFunction(() => typeof window.__probar === 'function');
  let r;
  if (op.recuperar) {
    if (!mRecargar) throw new Error('no se encontro _recargarRecaptcha en index.html');
    await page.addScriptTag({ content: mRecargar[0] + '\nwindow.__recargar = _recargarRecaptcha;' });
    r = await page.evaluate(async () => {
      const t0 = Date.now();
      const p = firebase.auth().signInWithEmailAndPassword('nadie@probe-falso.invalid', 'x').then(() => 'ok', e => e && e.code);
      await new Promise(res => setTimeout(res, 3000));
      const rec = await window.__recargar(8000);
      const fin = await Promise.race([p, new Promise(res => setTimeout(() => res('SIGUE COLGADO'), 10000))]);
      return { recuperacion: rec, signIn: fin, ms: Date.now() - t0 };
    });
  } else r = await page.evaluate(ms => window.__probar(ms), 20000);
  console.log(nombre.padEnd(14) + ' -> ' + JSON.stringify(r) + '  | pedidos: reCAPTCHA ' + vistos.recaptcha +
    ', canje App Check ' + vistos.canje + ', Identity Toolkit ' + vistos.identitytoolkit + (vistos.fuga.length ? ', OTROS bloqueados: ' + vistos.fuga.join(' ') : ''));
  await ctx.close();
  return r;
}

(async () => {
  const browser = await chromium.launch();
  console.log('Firebase 9.23.0 real, config falsa, servicios interceptados. Plazo de observacion: 20 s.\n');
  await escenario(browser, 'A control', {});
  await escenario(browser, 'B rc-no-carga', { rcNoCarga: true });
  await escenario(browser, 'C canje-cuelga', { canjeCuelga: true });
  await escenario(browser, 'D canje-403', { canje403: true });
  await escenario(browser, 'E red-cortada', { redCortada: true });
  await escenario(browser, 'F recuperacion', { rcFallaPrimera: true, recuperar: true });
  await browser.close();
})().catch(e => { console.error('FALLO LA REPRODUCCION:', e); process.exit(1); });
