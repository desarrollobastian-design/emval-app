/* PRUEBA REAL — el aviso a administracion no se pierde si la app muere a mitad del cierre.
   Chromium, telefono emulado, app entera.

   node tests/offline/prueba-app-cerrada-entre-correos.js <index.html|prefix.html>

   EL CASO (OT #411801, 30-12-2026). El correo al local salio y la copia a administracion nunca
   llego a EmailJS. HIPOTESIS, no confirmada: se cerro la app entre un envio y el otro.

     A  el correo al local sale y el enlace en `ordenes` se queda colgado; se recarga la pagina
        (la app muere) y la reserva se envejece → la copia sale UNA vez, con el PDF y sin marca
     B  muere a mitad del POST de administracion → la copia sale MARCADA como reenvio
     C  cierre normal → 2 correos, nada mas tras otro ciclo, 0 reservas y sin barra de avisos

   CONTRAPRUEBA OBLIGATORIA contra `prefix.html` (version anterior): A y B tienen que fallar
   porque la copia se pierde.

   Se sirve sola desde tests/offline/sitio (antes: `node tests/offline/preparar.js <ref>`).
   Firestore y EmailJS son espias y Cloudinary se intercepta: no toca produccion. */

const { chromium, devices } = require('playwright');
const http = require('http');
const fs = require('fs');
const path = require('path');

const ARCHIVO = process.argv[2] || 'index.html';
const SITIO = path.join(__dirname, 'sitio');
const PUERTO = Number(process.env.EMVAL_PUERTO || 8797);
const TIPOS = { '.html': 'text/html', '.json': 'application/json', '.png': 'image/png', '.js': 'application/javascript' };
const log = (...a) => console.log(...a);
const fallos = [];
const chequear = (ok, detalle) => { if (!ok) fallos.push('  ✗ ' + detalle); };

function servir() {
  return new Promise(function (ok, mal) {
    const s = http.createServer(function (req, res) {
      const rel = decodeURIComponent(req.url.split('?')[0]).replace(/^\/+/, '') || 'index.html';
      const f = path.join(SITIO, rel);
      if (!f.startsWith(SITIO) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end('no'); }
      res.writeHead(200, { 'Content-Type': TIPOS[path.extname(f)] || 'application/octet-stream' });
      res.end(fs.readFileSync(f));
    });
    s.on('error', mal);
    s.listen(PUERTO, function () { ok(s); });
  });
}

// Lo que se ve desde afuera. Los destinatarios se nombran por su papel: no se imprime ninguna casilla.
const mirar = page => page.evaluate(() => {
  const barra = document.getElementById('correos-bar');
  return {
    correos: window.__CORREOS.map(c => ({
      a: c.params.email_admin === window.PEDRO_NOTIF_EMAIL ? 'admin' : 'local',
      ot: String(c.params.ot_numero), url: String(c.params.pdf_url || '')
    })),
    reservas: JSON.parse(localStorage.getItem('emval_correos_reservas') || '[]').length,
    cola: JSON.parse(localStorage.getItem('emval_correos_pendientes') || '[]').length,
    barra: !!barra && getComputedStyle(barra).display !== 'none'
  };
});
const resumen = s => JSON.stringify(s.correos.map(c => c.a + ' ' + c.ot)) + ' · reservas ' + s.reservas + ' · cola ' + s.cola;

// El cierre de una OT por la interfaz (mismo recorrido que prueba-duplicado.js).
async function cerrarOTPorInterfaz(browser, preparar) {
  const ctx = await browser.newContext(Object.assign({}, devices['Pixel 7']));
  const page = await ctx.newPage();
  page.on('pageerror', e => log('  [error de pagina] ' + e.message.slice(0, 120)));
  await page.route('**api.cloudinary.com/**', route => route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({ secure_url: 'https://res.cloudinary.com/dcrf29tna/raw/upload/emval/pdfs/PRUEBA_ARNES.pdf' })
  }));
  await page.goto('http://localhost:' + PUERTO + '/' + ARCHIVO);
  await page.waitForTimeout(2500);
  await page.locator('.usuario-item').first().click();
  await page.waitForTimeout(500);
  for (const d of '1111') await page.locator('button.pin-btn', { hasText: new RegExp('^' + d + '$') }).first().click();
  await page.waitForTimeout(1200);
  await page.locator('text=UNIMARC').first().click();
  await page.waitForTimeout(800);
  await page.locator('text=PRUEBA ARNES 1').first().click();
  await page.waitForTimeout(800);
  await page.locator('#t-corr').click();
  await page.locator('#desc-problema').fill('Transpaleta no levanta carga (PRUEBA ARNES)');
  await page.locator('button.btn', { hasText: 'Continuar' }).first().click();
  await page.waitForTimeout(800);
  await page.evaluate(() => { estado.fotoActualId = 'foto-antes-0'; estado.fotoActualTipo = 'antes'; estado.fotoActualIdx = 0; });
  await page.locator('#input-foto-galeria').setInputFiles(__dirname + '/foto-prueba.png');
  await page.waitForTimeout(1800);
  await page.locator('button.btn', { hasText: 'Iniciar trabajo' }).first().click();
  await page.waitForTimeout(900);
  await page.locator('#desc-trabajo').fill('Reparacion de prueba (PRUEBA ARNES)');
  await page.locator('#email-admin').fill('local.prueba@ejemplo.cl');
  for (const tipo of ['despues', 'timbre']) {
    await page.evaluate(t => { estado.fotoActualId = 'foto-' + t + '-0'; estado.fotoActualTipo = t; estado.fotoActualIdx = 0; }, tipo);
    await page.locator('#input-foto-galeria').setInputFiles(__dirname + '/foto-prueba.png');
    await page.waitForTimeout(1600);
  }
  const b = await page.locator('#firma-canvas').boundingBox();
  await page.mouse.move(b.x + 20, b.y + b.height * 0.6);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width * 0.5, b.y + b.height * 0.3, { steps: 10 });
  await page.mouse.move(b.x + b.width - 25, b.y + b.height * 0.7, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(300);
  await page.locator('button.btn', { hasText: 'Confirmar firma' }).click();
  await page.waitForTimeout(600);
  const listo = await page.evaluate(() => ({ firmada: estado.firmada, num: estado.otNumero }));
  if (!listo.firmada) throw new Error('la firma no quedo registrada');
  await page.evaluate(preparar);
  await page.locator('#btn-cerrar-ot').click();
  return { ctx, page, num: String(listo.num) };
}

async function esperarCorreos(page, n) {
  const t0 = Date.now();
  while (Date.now() - t0 < 40000) {
    if (await page.evaluate(() => window.__CORREOS.length) >= n) return;
    await page.waitForTimeout(250);
  }
}

// La app muere (recarga) y se abre mas tarde: la reserva se envejece en localStorage.
async function morirYReabrir(page) {
  await page.evaluate(() => {
    const k = 'emval_correos_reservas';
    const l = JSON.parse(localStorage.getItem(k) || '[]');
    l.forEach(r => { r.creadoEn -= 5 * 60 * 1000; if (r.enVuelo) r.enVuelo -= 5 * 60 * 1000; });
    if (l.length) localStorage.setItem(k, JSON.stringify(l));
  });
  await page.reload();
  await page.waitForTimeout(6000);        // gatillos de arranque de la cola
  await page.evaluate(() => sincronizarCorreosPendientes());
  await page.waitForTimeout(1500);
}

(async () => {
  const server = await servir();
  const browser = await chromium.launch();
  log('\n══ ' + ARCHIVO + ' · la app muere a mitad del cierre ══');
  try {
    // ── A: muere entre el correo al local y la copia ──────────────────────────────────────────
    {
      const { ctx, page, num } = await cerrarOTPorInterfaz(browser, () => { window.__COLGAR_ENLACE = true; });
      await esperarCorreos(page, 1);
      await page.waitForTimeout(1500);
      const antes = await mirar(page);
      log('A · antes de morir: ' + resumen(antes));
      chequear(antes.correos.length === 1 && antes.correos[0].a === 'local',
        'A · LINEA DE CONTROL: antes de morir solo tiene que haber salido el correo al local: ' + resumen(antes));
      await morirYReabrir(page);
      const s = await mirar(page);
      log('A · al reabrir:     ' + resumen(s));
      const admin = s.correos.filter(c => c.a === 'admin');
      chequear(admin.length === 1, 'A · la copia a administracion SE PERDIO o se duplico: salieron ' + admin.length);
      chequear(s.correos.length === 1, 'A · al reabrir solo sale la copia: ' + resumen(s));
      chequear(!!admin[0] && admin[0].ot === num, 'A · la copia va sin marca (nunca se intento): ' + (admin[0] && admin[0].ot));
      chequear(!!admin[0] && /PRUEBA_ARNES/.test(admin[0].url), 'A · la copia lleva el enlace al PDF: ' + (admin[0] && admin[0].url));
      chequear(s.reservas === 0 && s.cola === 0, 'A · no quedan reservas ni cola: ' + resumen(s));
      await ctx.close();
    }

    // ── B: muere a mitad del POST de administracion ───────────────────────────────────────────
    {
      const { ctx, page, num } = await cerrarOTPorInterfaz(browser, () => { window.__CORREO_MODO = 'cuelga-admin'; });
      await esperarCorreos(page, 2);
      const antes = await mirar(page);
      log('B · antes de morir: ' + resumen(antes));
      chequear(antes.correos.length === 2 && antes.cola === 0,
        'B · LINEA DE CONTROL: el POST de administracion tiene que estar en vuelo y la cola vacia: ' + resumen(antes));
      await morirYReabrir(page);
      const s = await mirar(page);
      log('B · al reabrir:     ' + resumen(s));
      chequear(s.correos.length === 1 && s.correos[0].a === 'admin', 'B · la copia sale UNA vez al reabrir: ' + resumen(s));
      chequear(!!s.correos[0] && s.correos[0].ot === num + ' (REENVIO)',
        'B · pudo haber salido: tiene que ir marcada: ' + (s.correos[0] && s.correos[0].ot));
      chequear(s.reservas === 0 && s.cola === 0, 'B · no quedan reservas ni cola: ' + resumen(s));
      await ctx.close();
    }

    // ── C: cierre normal ──────────────────────────────────────────────────────────────────────
    {
      const { ctx, page } = await cerrarOTPorInterfaz(browser, () => {});
      await esperarCorreos(page, 2);
      await page.waitForTimeout(2500);
      await page.evaluate(() => sincronizarCorreosPendientes());
      await page.waitForTimeout(1500);
      const s = await mirar(page);
      log('C · cierre normal:  ' + resumen(s) + ' · barra de avisos: ' + s.barra);
      chequear(s.correos.length === 2 && s.correos[0].a === 'local' && s.correos[1].a === 'admin',
        'C · un cierre normal manda 2 correos y nada mas: ' + resumen(s));
      chequear(s.reservas === 0 && s.cola === 0, 'C · 0 reservas y 0 en cola: ' + resumen(s));
      chequear(!s.barra, 'C · no puede aparecer la barra de avisos pendientes');
      await ctx.close();
    }
  } finally {
    await browser.close();
    server.close();
  }

  log('');
  if (fallos.length) {
    log('❌ FALLA — un aviso se pierde o se duplica:\n' + fallos.join('\n'));
    process.exit(1);
  }
  log('✅ OK — la copia no se pierde al cerrar la app y un cierre normal no cambia');
})().catch(e => { console.error('✗ el guion no llego al final:', e.message); process.exit(2); });
