/* Prueba de flujo real — Pedro manda 34 cotizaciones por correo y llegan todas.

   Caso del 01-12-2026, 14:08 (captura del telefono de Pedro): 34 cotizaciones seleccionadas →
   "Enviar email" → "El correo está caído: se acabó la cuota de correos del servicio", y la barra
   roja "3 aviso(s) SIN ENVIAR — sin cuota de correo". La app armaba UN correo con las 34 tarjetas
   (53-62 KB medidos con el codigo real) contra el tope de 50 KB que publica EmailJS, y tomaba ese
   rechazo por cuota agotada. tests/correo-grande-no-es-cuota.js lo mide con las funciones; este
   guion lo corre en la app entera, por la interfaz, en un telefono emulado:

     Pedro entra → Cotizaciones → abre la carpeta del supervisor → marca las 34 → Enviar email →
     dos correos y un comentario → Enviar.

   EmailJS es el espia del arnes, cambiado para que rechace lo que pase de 50 KB como lo haria el
   servidor. ⚠️ SUPUESTO: ese texto de rechazo no esta documentado; se usa uno con "limit" y
   "exceed", las palabras que disparaban el error.

   Se mide, a los 25 s:
     1. linea de control: Pedro llego a la carpeta, marco 34 y el modal se envio;
     2. ningun mensaje habla de cuota ni de correo caido, y la cola NO quedo detenida;
     3. a cada destinatario le llegaron las 34 cotizaciones, sin repetir, en correos de <= 50 KB;
     4. cada correo dice "correo N de M" y lleva el comentario;
     5. las 34 quedaron marcadas como enviadas, a los dos correos, en la nube;
     6. no quedo nada en la cola de avisos del telefono.

   Firestore es la nube falsa de nube-compartida.js y Cloudinary se corta: no toca produccion.
   Datos de prueba, ninguno del cliente.

   Uso:
     export NODE_PATH="C:/Users/corex/AppData/Roaming/npm/node_modules"
     node tests/offline/preparar.js origin/main      # index.html (rama) y prefix.html (main del 01-12)
     node tests/offline/prueba-correo-grande.js index.html
     node tests/offline/prueba-correo-grande.js prefix.html   # CONTRAPRUEBA: debe fallar */

const fs = require('fs');
const path = require('path');
const http = require('http');
const { chromium } = require('playwright');
const { crearNube, STUB_NUBE } = require('./nube-compartida');

const ARCHIVO = process.argv[2] || 'index.html';
const SITIO = path.join(__dirname, 'sitio');
const PUERTO = 8794;
const fallos = [];
const P = (...a) => console.log(...a);
function chequear(ok, detalle) { if (!ok) fallos.push('  ✗ ' + detalle); return !!ok; }

const CLAVE_PRUEBA = 'clave-solo-de-prueba';   // no es la de nadie: el arnes siembra su hash
const HASH_PEDRO = require('crypto').createHash('sha256').update(CLAVE_PRUEBA).digest('hex');
const N = 34;
const DESTINOS = ['supervisor.prueba@ejemplo.cl', 'copias.prueba@ejemplo.cl'];
const COMENTARIO = 'Quedan atentos a la HES de noviembre';

// Cada cotizacion con su HS, como las de Pedro: el correo lleva "Descargar CT" y "Descargar HS".
// Sin la HS cada tarjeta pesa ~0,4 KB menos y las 34 caben (44 KB): el guion no reproduciria el caso.
const cots = [];
const ordenes = [];
for (let i = 0; i < N; i++) {
  const nOT = 400000 + i;
  ordenes.push({
    _id: 'ot_' + i, numero: nOT, local: i % 2 ? 'UNIMARC PRUEBA' : 'ALVI PRUEBA', tecnico: 'Supervisor Prueba', tipo: 'correctivo',
    fecha: '25-11-2026', firmada: true, estado: 'Terminada', creadoEn: { __ts: Date.now() - 86400000 },
    pdfUrlCloudinary: 'https://res.cloudinary.com/prueba/raw/upload/v1732551299/emval/pdfs/0999-HS_' + nOT + '-Destape_piletas_y_camara_mi36ouk.pdf'
  });
  cots.push({
    _id: 'cot_' + i, otId: 'ot_' + i, otNumero: String(nOT),
    local: i % 2 ? 'UNIMARC PRUEBA' : 'ALVI PRUEBA', fecha: '25-11-2026', centro: '999',
    carpeta: 'Supervisor Prueba', tecnico: 'Supervisor Prueba', nombreServicio: 'Destape piletas y cámara',
    descripcionTrabajo: 'Asistencia por piletas tapadas en sector Venta Asistida. Se realiza destape de cámara, ' +
      'cambio de sifón de PVC de 40 mm y prueba de escurrimiento con el encargado del local. Se deja el sector ' +
      'limpio y operativo; se recomienda mantención preventiva de la cámara desgrasadora cada 30 días.',
    numeroCotizacion: String(1122600 + i), total: 108800 + i * 1000,
    pdfUrl: 'https://res.cloudinary.com/prueba/raw/upload/v1732551234/emval/cotizaciones/CT_' + (1122600 + i) + '_ceco_0999_Destape_piletas_y_camara.pdf',
    pdfGeneradoEn: Date.now() - 3600e3, pdfFormato: 5, enviado: false,
    creadoEn: { __ts: Date.now() - (N - i) * 60000 }
  });
}

const nube = crearNube({
  tecnicos: [{ _id: 'u_pedro', nombre: 'Pedro Arce', cargo: 'Administrador', letra: 'P', passwordHash: HASH_PEDRO }],
  cadenas: [
    { _id: 'c1', nombre: 'UNIMARC', color: '#DC2626', logo: '', letra: 'U', orden: 0, sucursales: [{ nombre: 'UNIMARC PRUEBA', centro: '999' }] },
    { _id: 'c2', nombre: 'ALVI', color: '#0055A4', logo: '', letra: 'A', orden: 1, sucursales: [{ nombre: 'ALVI PRUEBA', centro: '999' }] }
  ],
  ordenes: ordenes, pdfs: [], cotizaciones: cots
});

const TIPOS = { '.html': 'text/html', '.json': 'application/json', '.png': 'image/png', '.js': 'application/javascript' };
function servir() {
  return new Promise(function (ok) {
    const s = http.createServer(function (req, res) {
      const rel = decodeURIComponent(req.url.split('?')[0]).replace(/^\/+/, '') || 'index.html';
      const f = path.join(SITIO, rel);
      if (!f.startsWith(SITIO) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end('no'); }
      res.writeHead(200, { 'Content-Type': TIPOS[path.extname(f)] || 'application/octet-stream' });
      res.end(fs.readFileSync(f));
    });
    s.listen(PUERTO, function () { ok(s); });
  });
}

(async () => {
  const server = await servir();
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 412, height: 915 }, deviceScaleFactor: 2 });
  await nube.conectar(ctx);
  await ctx.route('**/api.cloudinary.com/**', r => r.abort());
  const page = await ctx.newPage();
  page.on('pageerror', e => P('  [error en el telefono]', String(e).slice(0, 200)));

  try {
    await page.goto('http://127.0.0.1:' + PUERTO + '/' + ARCHIVO);
    await page.waitForTimeout(600);
    await page.evaluate(STUB_NUBE);
    await page.evaluate(() => {
      cargarUsuariosApp(); cargarCadenasApp();
      // Todo mensaje en pantalla queda anotado: el toast se pisa y el aviso se cierra.
      window.__msgs = [];
      const t0 = window.toast, a0 = window._avisar;
      window.toast = function (m) { window.__msgs.push(String(m)); return t0.apply(this, arguments); };
      window._avisar = function (m, o) { window.__msgs.push(((o && o.titulo) ? o.titulo + ': ' : '') + String(m)); return a0.apply(this, arguments); };
      // El servidor de EmailJS: rechaza lo que pasa de 50 KB, como publica su plan (SUPUESTO el texto).
      window.__enviados = []; window.__rechazados = [];
      window.emailjs.send = function (s, t, params) {
        const peso = new TextEncoder().encode(JSON.stringify(params)).length;
        if (peso > 50 * 1024) {
          window.__rechazados.push({ peso: peso, para: params.email_admin });
          return Promise.reject({ status: 400, text: 'Variables size limit exceeded. The maximum allowed variables size is 50Kb' });
        }
        window.__enviados.push({ peso: peso, para: params.email_admin, asunto: params.asunto, trabajo: params.trabajo });
        return Promise.resolve({ status: 200, text: 'OK' });
      };
    });
    await page.waitForTimeout(700);

    await page.click('text=Pedro Arce');
    await page.waitForTimeout(400);
    await page.fill('#admin-pass-input', CLAVE_PRUEBA);
    await page.keyboard.press('Enter');
    await page.waitForTimeout(1200);

    // Cotizaciones → carpeta del supervisor → las 34
    await page.click('button[onclick*="cargarCarpetas"]');
    await page.waitForTimeout(1500);
    await page.locator('#lista-carpetas >> text=Supervisor Prueba').first().click();
    await page.waitForTimeout(500);
    const casillas = page.locator('#lista-carpetas input[type=checkbox][data-cot-id]');
    const total = await casillas.count();
    for (let i = 0; i < total; i++) await casillas.nth(i).check();
    await page.waitForTimeout(300);
    const marcadas = await page.evaluate(() => obtenerCotizacionesSeleccionadas().length);

    await page.locator('#cot-acciones-bar button', { hasText: 'Enviar email' }).click();
    await page.waitForTimeout(600);
    const filas = page.locator('#modal-enviar-cot-lista input[type=email]');
    if (await filas.count() < 1) await page.click('text=+ Agregar otro correo');
    await filas.nth(0).fill(DESTINOS[0]);
    await page.click('text=+ Agregar otro correo');
    await filas.nth(1).fill(DESTINOS[1]);
    await page.fill('#modal-enviar-cot-comentario', COMENTARIO);
    await page.click('#modal-enviar-cot-btn');
    P('… Enviar pulsado con ' + marcadas + ' cotizaciones; espero 25 s');
    await page.waitForTimeout(25000);

    const r = await page.evaluate(() => ({
      msgs: window.__msgs, enviados: window.__enviados, rechazados: window.__rechazados,
      bloqueo: localStorage.getItem('emval_correos_bloqueo'),
      cola: JSON.parse(localStorage.getItem('emval_correos_pendientes') || '[]').length
    }));

    P('1) Llego a la carpeta y marco ' + marcadas + ' de ' + N + ' · ' +
      (chequear(marcadas === N && (r.enviados.length + r.rechazados.length) > 0,
        'LINEA DE CONTROL: no se marcaron las ' + N + ' o no se intento enviar nada (marcadas ' + marcadas + ')') ? 'OK' : 'FALLA'));
    const malos = r.msgs.filter(m => /cuota|está caído|esta caido/i.test(m));
    P('2) Mensajes: ' + JSON.stringify(r.msgs) + ' · bloqueo: ' + (r.bloqueo || 'ninguno') + ' · ' +
      (chequear(!malos.length && !r.bloqueo, 'se le dijo a Pedro que el correo esta caido / sin cuota, o la cola quedo detenida: ' +
        JSON.stringify(malos) + ' ' + (r.bloqueo || '')) ? 'OK' : 'FALLA'));
    let ok3 = r.rechazados.length === 0;
    DESTINOS.forEach(d => {
      const nums = [].concat.apply([], r.enviados.filter(e => e.para === d).map(e => (e.trabajo.match(/N° cotización: (\d+)/g) || []).map(x => x.replace(/\D/g, ''))));
      const unicos = new Set(nums);
      ok3 = chequear(nums.length === N && unicos.size === N, 'a ' + d + ' le llegaron ' + nums.length + ' tarjetas (' + unicos.size + ' distintas) de ' + N) && ok3;
    });
    ok3 = chequear(r.enviados.every(e => e.peso <= 50 * 1024), 'se acepto un correo de mas de 50 KB') && ok3;
    P('3) Llegaron las ' + N + ' a cada destinatario (' + r.enviados.length + ' correos, ' +
      r.enviados.map(e => Math.ceil(e.peso / 1024) + ' KB').join(', ') + '; rechazados ' + r.rechazados.length + ') · ' +
      (chequear(ok3, 'no todas las cotizaciones llegaron a todos los destinatarios') ? 'OK' : 'FALLA'));
    const deUno = r.enviados.filter(e => e.para === DESTINOS[0]);
    P('4) Asuntos: ' + JSON.stringify(deUno.map(e => e.asunto)) + ' · ' +
      (chequear(deUno.length > 1 && deUno.every((e, i) => e.asunto.indexOf('correo ' + (i + 1) + ' de ' + deUno.length) > 0) &&
        deUno.every(e => e.trabajo.indexOf(COMENTARIO) > 0), 'los correos no dicen "correo N de M" o no llevan el comentario') ? 'OK' : 'FALLA'));
    const enNube = nube.docs('cotizaciones');
    const bienMarcadas = enNube.filter(c => c.datos.enviado === true &&
      DESTINOS.every(d => (c.datos.emailsEnviados || []).indexOf(d) >= 0)).length;
    P('5) Marcadas como enviadas a los dos correos en la nube: ' + bienMarcadas + ' de ' + N + ' · ' +
      (chequear(bienMarcadas === N, 'solo ' + bienMarcadas + ' de ' + N + ' quedaron marcadas como enviadas a los dos destinatarios') ? 'OK' : 'FALLA'));
    P('6) Avisos que quedaron en la cola del telefono: ' + r.cola + ' · ' +
      (chequear(r.cola === 0, 'quedaron ' + r.cola + ' aviso(s) en la cola tras un envio que debia salir entero') ? 'OK' : 'FALLA'));
    await page.screenshot({ path: path.join(__dirname, 'correo-grande-' + ARCHIVO.replace(/\W+/g, '_') + '.png') });
  } catch (e) {
    fallos.push('  ✗ el guion se cayo: ' + (e && e.message || e));
  } finally {
    await browser.close();
    server.close();
  }

  console.log('');
  if (fallos.length) { console.log('FALLA (' + fallos.length + '):\n' + fallos.join('\n')); process.exit(1); }
  console.log('Todo OK: 6 de 6');
  process.exit(0);
})();
