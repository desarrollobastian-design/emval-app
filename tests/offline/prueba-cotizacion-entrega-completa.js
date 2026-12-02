/* Admin envía desde Cotizaciones. Firestore, EmailJS y Cloudinary quedan interceptados.
   node tests/offline/preparar.js origin/main
   node tests/offline/prueba-cotizacion-entrega-completa.js index.html
   node tests/offline/prueba-cotizacion-entrega-completa.js prefix.html  # debe fallar */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { createHash } = require('node:crypto');
const { chromium, devices } = require('playwright');
const { crearNube, STUB_NUBE } = require('./nube-compartida');

const archivo = process.argv[2] || 'index.html';
const sitio = path.join(__dirname, 'sitio');
const clave = 'clave-solo-del-arnes';
const pdfData = 'data:application/pdf;filename=generated.pdf;base64,JVBERi0xLjQKJSVFT0Y=';
const nubePDF = 'https://res.cloudinary.com/arnes/raw/upload/emval/pdfs/hs-de-prueba.pdf';

function servir() {
  const server = http.createServer((req, res) => {
    const file = path.join(sitio, decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname));
    if (!file.startsWith(sitio + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      res.writeHead(404); res.end(); return;
    }
    const tipo = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript', '.json': 'application/json' };
    res.writeHead(200, { 'Content-Type': tipo[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server)));
}

function cotizacion(id, folio, local, otId, otNumero) {
  return { _id: id, numeroCotizacion: folio, local, otId, otNumero, carpeta: 'Carpeta Prueba',
    fecha: '23-11-2026', creadoEn: { __ts: Date.now() }, total: 50000, nombreServicio: 'Revisión de equipo',
    pdfUrl: 'https://res.cloudinary.com/arnes/raw/upload/ct-' + id + '.pdf',
    pdfGeneradoEn: Date.now(), pdfFormato: 5, tipoCot: otId ? '' : 'previa', estadoCot: otId ? '' : 'Pendiente' };
}

(async () => {
  const server = await servir();
  const url = 'http://127.0.0.1:' + server.address().port;
  const browser = await chromium.launch();
  const fallos = [];
  try {
    for (const caso of ['sin-folio', 'sin-respaldo', 'rescate', 'fallo-rescate']) {
      const local = 'UNIMARC PRUEBA';
      const otId = caso === 'sin-folio' ? '' : 'ot-test';
      const guardada = caso === 'rescate' || caso === 'fallo-rescate';
      const nube = crearNube({
        tecnicos: [{ _id: 'admin1', nombre: 'Admin Prueba', cargo: 'Administrador', letra: 'A',
          passwordHash: createHash('sha256').update(clave).digest('hex') }],
        cadenas: [{ _id: 'c1', nombre: 'UNIMARC', sucursales: [{ nombre: local, centro: '999' }] }],
        cotizaciones: [cotizacion('ct-test', caso === 'sin-folio' ? '' : '1122606', local, otId, otId && 912345)],
        ordenes: otId ? [{ _id: otId, numero: 912345, local, tipo: 'correctivo', estado: 'Terminada',
          firmada: true, cotizacionId: 'ct-test',
          pdfUrl: guardada ? 'https://desarrollobastian-design.github.io/emval-app/?pdf=copia-test' : '' }] : [],
        pdfs: guardada ? [{ _id: 'copia-test', otClientId: otId, otNumero: 912345, local, pdfData },
          { _id: 'copia-antigua', otClientId: otId, otNumero: 912345, local,
            pdfUrlCloudinary: 'https://res.cloudinary.com/arnes/raw/upload/emval/pdfs/hs-vieja.pdf' }] : []
      });
      const ctx = await browser.newContext(devices['Pixel 7']);
      await nube.conectar(ctx);
      const subidas = [];
      await ctx.route('**/*', route => {
        const request = route.request();
        if (request.url().startsWith(url + '/')) return route.continue();
        const host = new URL(request.url()).hostname;
        const headers = { 'access-control-allow-origin': '*' };
        if (host === 'res.cloudinary.com') return route.fulfill({ status: 404, headers });
        if (host === 'api.cloudinary.com') {
          subidas.push(request.postData() || '');
          if (caso === 'fallo-rescate') return route.fulfill({ status: 403, headers, json: {} });
          return route.fulfill({ status: 200, headers, json: { secure_url: nubePDF } });
        }
        return route.abort();
      });
      const page = await ctx.newPage();
      try {
        await page.goto(url + '/' + archivo);
        await page.evaluate(STUB_NUBE);
        await page.evaluate(() => cargarUsuariosApp());
        await page.getByText('Admin Prueba', { exact: true }).click();
        await page.locator('#admin-pass-input').fill(clave);
        await page.locator('#admin-pass-input').press('Enter');
        await page.getByRole('button', { name: 'Cotizaciones', exact: true }).click();
        await page.getByText('Carpeta Prueba', { exact: true }).click();
        await page.locator('input[data-cot-id="ct-test"]').check();
        await page.getByRole('button', { name: 'Enviar email', exact: true }).click();
        const destinatario = page.locator('#modal-enviar-cot-lista input[type=email]');
        if (caso === 'sin-folio') {
          const aviso = page.getByText('Revisa los folios antes de enviar o compartir', { exact: true });
          const antiguo = page.getByRole('button', { name: 'Enviar igual', exact: true });
          await aviso.or(antiguo).waitFor({ timeout: 6000 });
          if (await antiguo.isVisible()) {
            await antiguo.click();
            await destinatario.first().fill('destino@ejemplo.cl');
            await page.locator('#modal-enviar-cot-btn').click();
            await page.waitForFunction(() => window.__CORREOS.length > 0);
          }
          assert.equal(await page.evaluate(() => window.__CORREOS.length), 0, 'una cotización sin folio llegó al espía');
          await page.getByRole('button', { name: 'Entendido', exact: true }).click();
          await page.getByRole('button', { name: 'Asignar folio', exact: true }).click();
          await page.waitForFunction(() => typeof window._todasCotizaciones?.['ct-test']?.numeroCotizacion === 'string' &&
            window._todasCotizaciones['ct-test'].numeroCotizacion.length > 0);
          assert.equal(nube.docs('cotizaciones')[0].datos.total, 50000);
        } else {
          await destinatario.first().fill('destino@ejemplo.cl');
          await page.locator('#modal-enviar-cot-btn').click();
          await page.waitForFunction(() => window.__CORREOS.length > 0 ||
            document.body.innerText.includes('Envío detenido por documentos pendientes'));
          const envios = await page.evaluate(() => window.__CORREOS.map(c => c.params.trabajo));
          if (caso !== 'rescate') assert.equal(envios.length, 0, 'se envió una cotización sin su HS vigente');
          else {
            assert.equal(envios.length, 1, 'control: el lote completo no llegó al espía');
            assert.match(envios[0], /Descargar HS/);
            assert.equal(subidas.length, 1);
            assert.ok(subidas[0].includes(pdfData.split(',')[1]), 'la subida debe llevar el mismo PDF guardado');
            assert.equal(nube.docs('ordenes')[0].datos.pdfUrlCloudinary, nubePDF);
            assert.equal(nube.docs('pdfs')[0].datos.pdfData, pdfData);
          }
        }
        console.log('✓ ' + caso);
      } catch(e) {
        fallos.push(caso + ': ' + e.message);
      } finally { await ctx.close(); }
    }
  } finally { await browser.close(); server.close(); }
  if (fallos.length) throw Error(fallos.join('\n'));
})().catch(e => { console.error(e.message); process.exitCode = 1; });
