# Prueba de cierre de OT sin señal (Playwright)

Cierra una OT **completa por la interfaz** en un teléfono emulado (Pixel 7) y le corta la señal
justo antes de cerrar. Es la única prueba del proyecto que ejecuta el flujo real de punta a punta;
el resto de `tests/` son pruebas de regresión sueltas en Node.

> ⚠️ **Va aparte, en esta subcarpeta, a propósito.** Los tests de `tests/*.js` corren sin
> dependencias con `node tests/x.js index.html`. Este necesita Playwright y un servidor, así que
> si viviera junto a ellos rompería cualquier barrido que los corra todos.

## Por qué existe

El 13-08-2026 se descubrió que `guardarYEnviarPDF` llamaba a Firestore sin `_conTimeout`. Sin señal
el SDK **no falla: se cuelga** — ni resuelve ni rechaza. El cierre moría en el `add()` a `pdfs` y
**nunca corrían el correo al local ni el aviso a administración**, que ni siquiera alcanzaban a
entrar en su cola de reintento. La hoja se veía cerrada en el teléfono y administración no se
enteraba. Ningún test de lectura de código detecta eso: hay que ejecutarlo.

## Qué es real y qué no

Real: el navegador, la app entera, jsPDF, el canvas de la firma, IndexedDB, localStorage, el
teclado y la pantalla del teléfono emulado.

Sustituido: **Firestore y EmailJS** son espías (el SDK ni se carga, así que tocar producción es
imposible aunque el código lo intente, y no se gasta cuota del plan de 200 correos/mes), y
**Cloudinary** se intercepta con `page.route` (no se sube nada a la cuenta real). Lo único del flujo
que se omite es el selector de archivos del sistema, que no existe en headless: se fija
`estado.fotoActual*` igual que `tomarFoto()` y se entrega el archivo al mismo input de la galería.

🔑 **El stub tiene que COLGARSE, no rechazar.** Un stub que devuelve `Promise.reject` no reproduce
nada: da un error limpio que los `try/catch` manejan. Sin señal el SDK deja la promesa sin asentar,
y eso es lo que mata la función. Por eso el espía devuelve `new Promise(function(){})`.

## Cómo se corre

Necesita Playwright (está global: `npm i -g playwright`). En Windows, con `NODE_PATH` apuntando a
los módulos globales:

```bash
export NODE_PATH="C:/Users/corex/AppData/Roaming/npm/node_modules"

# 1. Armar el sitio. El ref de git es la CONTRAPRUEBA: una versión ANTERIOR al fix.
node tests/offline/preparar.js 0da0415

# 2. Servirlo (deja esta terminal abierta)
cd tests/offline/sitio && python -m http.server 8765

# 3. Correr los escenarios (otra terminal)
node tests/offline/prueba-offline.js index.html A    # sin señal          → 2 avisos en cola a los ~26 s
node tests/offline/prueba-offline.js index.html B    # señal intermitente → enlace encolado y aplicado
node tests/offline/prueba-offline.js index.html C    # OT aún no existe   → not-found, sin fantasma
node tests/offline/prueba-offline.js prefix.html A   # CONTRAPRUEBA       → nada a los 130 s
```

🔄 **16-08-2026 — qué se mide en el escenario A.** Antes se contaban los POST a EmailJS. Desde el
fix del aviso duplicado, con `navigator.onLine === false` la app **ya no le pega al servidor**:
encola directo, porque gastar 2 de las 200 requests del mes contra una red que se sabe caída no
sirve de nada. Lo que la prueba siempre quiso verificar —que los dos avisos **entran en su cola de
reintento**— se cumple igual y **en el mismo segundo 26**. Por eso ahora corta por `colaCorreos`.
📌 De paso: ese contador leía `emval_cola_correos`, clave que no existe (la real es
`emval_correos_pendientes`), así que **mostraba 0 siempre y no medía nada**. Corregido.

**La contraprueba no es opcional.** Si el guion pasa igual contra el código de antes del fix, no
está midiendo lo que dice medir. Usa un commit anterior al 13-08-2026; `0da0415` sirve.

Cada escenario tarda entre 30 s y 2,5 min: los timeouts reales son de 25 s y se encadenan.

## Cuándo repetirla

Ante **cualquier** cambio en el cierre de la OT, en las colas de reintento, o en cómo se sube y se
enlaza el PDF. Es el escenario que perdió las hojas de julio.

---

# `prueba-nombre-pdf.js` — el nombre con que el archivo cae en la carpeta

Segundo guion del mismo arnés, otro flujo: **el administrador descargando una cotización**.

```bash
node tests/offline/preparar.js            # (o con un ref, para tener también la contraprueba)
cd tests/offline/sitio && python -m http.server 8765
node tests/offline/prueba-nombre-pdf.js index.html    # ~25 s
node tests/offline/prueba-nombre-pdf.js prefix.html   # CONTRAPRUEBA: tiene que FALLAR
```

Hace el login real con contraseña, entra al panel, abre Cotizaciones y aprieta **Ver PDF**. Lo que
mide es el `suggestedFilename()` de la descarga que dispara el navegador — el nombre real del
archivo, no lo que devuelve una función.

🔑 **Cloudinary aquí es el de verdad, y tiene que serlo.** El nombre lo pone el servidor en el
`Content-Disposition` que produce `fl_attachment`; interceptarlo sería probar el mock. Son dos
`GET` a PDF que ya existen: lectura pública, no sube ni borra nada y no gasta cuota de ningún plan.
Las **subidas** (`api.cloudinary.com`) sí se cortan con `page.route`, por si algún camino
intentara escribir.

Cubre los dos casos que definió Pedro (con N° de OT, y **previa sin `HS`**) y los dos caminos del
nombre del local: uno con `localCorto` guardado en el documento y otro sin él, que tiene que
resolverse contra el catálogo de cadenas.

📍 Medido el 14-08-2026: `01082604 HS 301143 Correctivo transpaletas Chillan.pdf` y
`01082605 Cambio de lamas Chillan 2.pdf`. Contra `prefix.html` (commit `f0b4c2b`, anterior al
cambio) bajan `Cotizacion_Alvi_Chillan_…` y el guion falla, que es lo que lo valida.

**Cuándo repetirla:** ante cualquier cambio en `_nombrePDFCot`, en el `public_id` con que se sube
la cotización, o en los campos que `cargarCarpetas()` copia al armar cada tarjeta — ahí fue donde
`localCorto` se quedó fuera y el campo no llegaba al botón.

---

# `prueba-duplicado.js` — el aviso que llegó dos veces

Tercer guion del mismo arnés. Reproduce el caso **OT #614727** (14 y 15-08-2026): Pedro recibió
dos veces el correo *"OT #614727 completada — UNIMARC QUILLÓN"* y creyó que se había duplicado el
trabajo.

```bash
node tests/offline/preparar.js e8519a5
cd tests/offline/sitio && python -m http.server 8765
node tests/offline/prueba-duplicado.js index.html     # ~35 s
node tests/offline/prueba-duplicado.js prefix.html    # CONTRAPRUEBA: tiene que FALLAR
```

🔑 **Lo que lo hace distinto de los escenarios A/B/C: acá el cierre FUNCIONA.** Firestore responde
y Cloudinary sube — igual que en Quillón, donde la OT quedó guardada a las 21:38:49 y el PDF subió
sin problemas. Lo único que se rompe es la **confirmación** del correo: el POST llega, EmailJS
manda el correo, y la respuesta muere en el camino. Para la app es un fallo; para Pedro es un
correo entregado. **Ese desacuerdo es todo el bug.**

Lo monta el modo `__CORREO_MODO = 'sale-y-falla'` del arnés (`gen-arnes.js`), que registra el
correo en `__CORREOS` —o sea: salió— y **aun así rechaza la promesa**, con un retardo configurable
para que caiga del lado de "pudo haber salido" y no de "no salió".

Se mide en tres tramos, **con una recarga de la página en el medio** — el técnico cerró la app y
la abrió al día siguiente, que es lo que dejó 24 h entre un correo y el otro:

| Tramo | Qué tiene que pasar |
|---|---|
| 1 · cerrar la OT | salen 2 POST (local + administración) y los 2 quedan encolados con `posibleEnvio` |
| 2 · abrir la app de nuevo | salen 2 POST más y **van marcados**: `ot_numero` = `"<n> (REENVIO)"` |
| 3 · forzar otro ciclo | **0 POST**: lo despachado queda anotado en el libro y no vuelve a salir |

⚠️ **Línea de control en el tramo 1:** si no sale ningún POST, el guion no midió nada — no habría
duplicado que evitar y todo lo de abajo "pasaría" por vacío. Es la misma lección del PDF vacío del
13-08: un espía sin línea de control da falsos negativos.

📍 Medido el 16-08-2026. Con el fix: tramo 2 manda `"893937 (REENVIO)"` a los dos destinatarios y
el tramo 3 manda 0. Contra `prefix.html` (`e8519a5`, anterior al fix) el tramo 2 manda
`"260218"` **idéntico al original** — que es exactamente el correo del 15-08 16:59 — y el guion
falla con `exit 1`.

**Cuándo repetirla:** ante cualquier cambio en `_emailjsSend`, en la clasificación de errores de
correo, en el libro de despachos o en los sellos que pasan `guardarYEnviarPDF` y
`sincronizarOTsPendientes`.

# `prueba-entrar-sin-senal.js` — entrar con Firebase Auth (etapa 1, 23-10-2026)

Desde la etapa 1, la app entra con Firebase Auth, y los dos arneses (`gen-arnes.js` y
`nube-compartida.js`) traen un **Auth falso**, `stub-auth.js`.

**Qué hace el Auth falso.** Sale de la misma semilla de `tecnicos` que ya usaban todas las pruebas.
Así las pruebas que entran con PIN no se reescribieron.
- El directorio se arma desde `tecnicos`, sin PIN ni hash.
- La clave de cada técnico es la que la app deriva de su PIN.
- El Administrador entra con la clave cuyo hash trae la semilla (`CLAVE_PRUEBA`).
- Sin red (`setOffline` o `__OFFLINE`) rechaza como el SDK real.
- La sesión sobrevive a recargar la página.

**Qué recorre la prueba, por la interfaz:**
1. Con señal, Ana entra con su PIN de siempre.
2. Sin señal, Ana vuelve a entrar.
3. Sin señal, quien nunca entró en ese teléfono no entra, y se le dice que la primera vez necesita
   señal.
4. Sin señal, un PIN ajeno no entra.
5. Al volver la señal, la sesión de Firebase se abre sola.
6. No queda ningún PIN, clave ni hash en `localStorage`.
7. Pedro entra con su contraseña.

La contraprueba es `prefix.html` con la versión anterior a la etapa 1 (el #63). Falla porque sin señal
entraba cualquiera y el teléfono guardaba PIN y hash.

**Cuándo repetirla:** ante cualquier cambio en `_entrarConCuenta`, `validarPin`, `validarPassword`, el
verificador local, `cargarUsuariosApp` o `stub-auth.js`.

---

# `prueba-tecnico-desde-el-panel.js` — Pedro agrega a un técnico y el técnico entra (14-11-2026)

Dos teléfonos sobre la nube compartida (`nube-compartida.js`, que desde aquí tiene `batch()`) y con cuentas de
Firebase Auth falsas compartidas en Node (`STUB_CUENTAS` dentro del guion: instancia principal + las instancias
aparte que abre el panel).

```bash
node tests/offline/preparar.js origin/main
cd tests/offline/sitio && python -m http.server 8765
node tests/offline/prueba-tecnico-desde-el-panel.js http://127.0.0.1:8765/index.html    # 0
node tests/offline/prueba-tecnico-desde-el-panel.js http://127.0.0.1:8765/prefix.html   # CONTRAPRUEBA: 1
```

Tramos: línea de control (Pedro abre Personal) · agregar (cuenta + `tecnicos` + `directorio` con el mismo uid y
correo) · nombre repetido · el técnico entra desde su teléfono con el PIN que le dio Pedro · cambio de PIN (con
señal, el viejo ya no entra) · baja y reactivación en la pantalla de entrada · sin botones para Supervisor y
Administrador · la sesión de Pedro sigue siendo la suya y cada instancia aparte se cierra.

🔑 `estado.usuario` queda puesto al tocar el nombre, **antes** del PIN: el guion da por entrado solo a quien salió
de la pantalla del PIN (medirlo con `estado.usuario` daba por buena una entrada con el PIN viejo).

📍 14-11-2026: rama 8/8 OK; contra `origin/main` (`d8deeb6`) falla en 5 (no hay botón para agregar).

---

# `prueba-correo-grande.js` — Pedro manda 34 cotizaciones y llegan todas (01-12-2026)

Pedro entra → Cotizaciones → abre la carpeta → marca las 34 → «Enviar email» a dos correos con un
comentario. El espía de EmailJS rechaza lo que pasa de 50 KB, como publica su plan (el **texto** del
rechazo es un supuesto: EmailJS no lo documenta). Mide que no aparezca «se acabó la cuota», que la cola
no quede detenida, que cada destinatario reciba las 34 sin repetir en correos de ≤ 50 KB («correo N de M»,
con el comentario), que las 34 queden marcadas como enviadas en la nube y que la cola quede vacía.
Se sirve solo (puerto 8794): no necesita el `http.server`.

```bash
node tests/offline/preparar.js origin/main
node tests/offline/prueba-correo-grande.js index.html    # 6 de 6, ~35 s
node tests/offline/prueba-correo-grande.js prefix.html   # CONTRAPRUEBA: 7 fallos, el mensaje exacto de la captura
```
