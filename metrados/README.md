# Metrado Lab — metrados de obra sobre planos

App web para **metrar directamente sobre el plano**: abre un PDF de CAD, un DXF o una imagen, fija la
escala y mide longitudes, áreas y cantidades por partida. La hoja de metrados se arma sola y se exporta
a Excel con sus fórmulas.

- **Web:** https://denisjara.github.io/denisjara/metrados/
- **Versión portátil:** [`descargas/Metrado-Lab.html`](descargas/Metrado-Lab.html) — un único archivo
  que se abre con doble clic, sin instalar nada y sin conexión.

Todo ocurre en el navegador. **Los planos no se suben a ningún servidor**: se leen y se guardan solo en
el equipo de quien los abre.

## Cómo se usa

1. **Abre el plano** (botón «Abrir plano» o arrastrando el archivo). Cada página de un PDF es una lámina.
2. **Fija la escala** y compruébala midiendo una cota con la Regla (`M`).
   - PDF: escala gráfica 1:N (la app propone la que encuentra escrita en el plano) o calibración con una cota.
   - DXF: unidad de dibujo (metros, centímetros, milímetros…); la app muestra cuánto mide el dibujo con esa unidad.
   - Imagen: calibración con una cota (dos puntos y su distancia real).
3. **Crea las partidas** (a medida o del catálogo de partidas habituales en edificación) y mide: cada clic
   coloca un punto y el cursor **se engancha a los vértices del plano** (extremos, intersecciones, puntos
   medios, perpendiculares).
4. **Revisa la hoja de metrados**, ajusta veces, altos, anchos o descuentos y **expórtala** (Excel con
   fórmulas, CSV o copiar y pegar).

### Herramientas

| Tecla | Herramienta | Qué hace |
|---|---|---|
| `V` | Seleccionar | Elegir una medición, arrastrar sus vértices (con enganche), borrarla |
| `L` | Longitud | Polilínea; `Intro` termina, `C` cierra, `Retroceso` quita el último punto |
| `A` | Área | Polígono; `Intro` o doble clic lo cierra |
| `R` | Rectángulo | Área por dos esquinas |
| `C` | Conteo | Un punto por elemento |
| `T` | Tomar trazo | Clic sobre una línea, polilínea o contorno del plano: se mide tal como está dibujado |
| `B` | Área automática | Detecta el recinto bajo el cursor y lo resalta con su área antes de medir; cierra vanos de puerta, puede ignorar las líneas finas (cotas, muebles) y restar islas |
| `M` | Regla | Medir sin guardar (distancia, Δx, Δy y ángulo) |
| `K` | Calibrar | Dos puntos de una cota conocida |

Mientras se dibuja: `Mayús` = ortogonal; `Tab` = pasar al siguiente punto de enganche de los que hay bajo
el cursor (una columna pegada a la esquina del muro); teclear un número + `Intro` = tramo de esa longitud
exacta; `D` = descuento; `S` = enganche sí/no; arrastrar o `Espacio` = mover el plano; rueda = zoom;
`F` = ver todo. Junto al cursor se ve la longitud del tramo, su ángulo y el total.
En pantallas táctiles: un toque coloca el punto, mantener pulsado apunta con precisión y dos dedos hacen zoom.

### Lectura automática (pestaña «Lectura»)

La app ya leyó la geometría del plano, así que puede medir grupos enteros de una vez: **todo lo de una
capa** (DXF y PDF con capas), **todo lo de un color y grosor** (PDF), **bloques** de un DXF (cuenta las
inserciones) y **rótulos de texto** (cuántas veces aparece «P-1», «V-2»…). Cada grupo se puede resaltar
en el plano antes de medirlo. Las líneas duplicadas exactas cuentan una sola vez; un muro dibujado con
sus dos caras suma las dos.

### Plano de sustento

«Guardar la lámina con sus mediciones (PNG)», en el menú, crea una imagen de la lámina completa con todo
lo medido encima y, debajo, la leyenda de cada partida con su total en esa lámina. Acompaña a la hoja de
metrados para que cualquiera pueda comprobar qué se midió y dónde.

### Partidas y fórmulas

Cada fila de la hoja es `N.º de veces × (lo que se lee del plano) × (multiplicadores de la partida)`:

| Se lee del plano | Multiplicadores posibles | Ejemplos |
|---|---|---|
| Longitud | ancho, alto, factor | muros (L × alto), cimientos (L × ancho × alto), acero (L × kg/m) |
| Área | espesor/alto, factor | pisos, losas (A × espesor), ladrillo de techo (A × und/m²) |
| Perímetro | alto, factor | contrazócalo de un ambiente, tarrajeo por ambiente (P × alto) |
| Cantidad | largo, ancho, alto, factor | puertas, puntos de luz, zapatas (N × l × a × h) |

Los descuentos (vanos, ductos) son filas que restan. También hay filas manuales para lo que no está en el plano.

## Qué tan exacta es la lectura

La app no reconoce imágenes ni adivina: **lee las coordenadas que el archivo contiene**. Lo que eso da de
sí depende del archivo, y la app lo dice en cada lámina (pestaña Láminas → «Precisión de la lectura»).

- **DXF**: coordenadas del dibujo en precisión doble. Rectas y arcos se miden con fórmula cerrada; elipses
  y splines como curvas Bézier (las splines no racionales de grado ≤ 3 se convierten sin error; las demás
  se muestrean muy fino). Bloques, capas y sombreados se leen tal cual.
- **PDF vectorial**: se leen los vértices del PDF a través de pdf.js; el enganche coloca cada punto
  exactamente sobre ellos. El límite es el del propio archivo: un PDF impreso desde CAD guarda sus
  coordenadas en una rejilla. A 600 ppp son pasos de 0,12 pt (0,04 mm de papel): **2 mm de obra a escala
  1:50**; a 1200 ppp, la mitad. Ninguna medida leída de ese PDF puede ser más fina, la mida quien la mida.
- **Escaneos y fotos**: no hay vértices; la precisión depende de la imagen y de dónde se haga clic.
  Conviene calibrar con la cota más larga y trabajar con mucho zoom.
- **La escala manda**: un «1/50» escrito en un PDF que se exportó «ajustado a página» da medidas falsas.
  Por eso la calibración con una cota muestra cuánto difiere de la escala nominal. En un DXF la app avisa
  si la unidad declarada da un tamaño que no es creíble (un plano en pulgadas con plantilla en milímetros).
- **Área automática** mide el recinto *tal como está dibujado*: una puerta abierta, una cota o un mueble
  pegado al muro lo recortan. Oculta las capas de puertas, cotas y mobiliario o, en un PDF sin capas, deja
  solo las líneas gruesas; el contorno detectado se resalta con su área antes de medir, y lo que solo
  cierra contra el marco de la lámina se rechaza. Cuando un ambiente no cierra, se dibuja con Área: el
  enganche a las esquinas lo hace igual de exacto.
- **Redondeo**: como en una hoja hecha a mano, cada medida se redondea a los decimales del proyecto
  (2, 3 o 4) antes de multiplicar, el parcial se redondea igual y el total es la suma de parciales.
  El Excel exportado usa esas mismas fórmulas y da los mismos números.

### Con qué se ha contrastado

La versión 1.1 se comparó con herramientas ajenas, no solo con planos fabricados por la propia app:

- **DXF**: 14 dibujos escritos con [ezdxf](https://ezdxf.mozman.at) (versiones R12 a R2018: arcos,
  elipses, splines, sombreados, bloques anidados y reflejados, cotas, coordenadas UTM) y 29 archivos de
  muestra públicos, entre ellos una docena guardados por AutoCAD 2017 y una planta de vivienda completa.
  La referencia es un cálculo independiente por fuerza bruta (muestreo fino de cada entidad con las
  matrices de sus bloques). En los 14 primeros y en 25 de los 29 la suma de longitudes coincide con un
  error relativo menor que 10⁻⁷ (3 de ellos no tienen trazos que medir); 2 difieren solo en las puntas
  de flecha de las directrices múltiples, que la app mide hasta la punta; 1 no pudo leerlo la librería
  de referencia y 1 no es un dibujo completo (la app lo rechaza con un mensaje claro).
- **PDF**: un plano de vivienda real de 36 × 24 pulgadas, impreso desde CAD con un controlador
  PostScript (600 ppp, girado 90°, sin capas). La longitud total de sus trazos coincide con la que
  extrae MuPDF (80 005,78 pt frente a 80 005,78 pt), y las 66 cotas que se pudieron emparejar con su
  línea difieren entre 0 y 3 mm de obra de lo que dice su texto: la resolución del propio archivo.

Esa comparación destapó varios errores de la versión 1.0, ya corregidos y cubiertos con pruebas: las
polilíneas cerradas de dos vértices en arco (los «donuts» de AutoCAD) medían la mitad, las multilíneas
no se leían, y el área automática era inservible en un PDF sin capas.

### Formatos

| Formato | Soporte |
|---|---|
| PDF | Vectorial (con capas si las trae) y escaneado; varias páginas |
| DXF | ASCII, cualquier versión. Entidades: LINE, LWPOLYLINE, POLYLINE, CIRCLE, ARC, ELLIPSE, SPLINE, HELIX, MLINE (multilíneas, con cortes y remates), HATCH, SOLID, INSERT (bloques anidados y matrices), TEXT, MTEXT, ATTRIB, DIMENSION, LEADER, MULTILEADER |
| Imagen | PNG, JPG, WebP, GIF, BMP |
| DWG | No: en AutoCAD, «Guardar como → DXF» (o imprimir a PDF). La geometría se lee igual de exacta |

No se dibujan (se avisa al abrir): sólidos 3D, regiones, imágenes referenciadas, WIPEOUT y el espacio
papel de un DXF (se trabaja sobre el espacio modelo). De un sombreado con trama se lee su contorno, no las
líneas de la trama. Si el dibujo usa referencias externas (XREF) que no van dentro del archivo, la app lo
avisa: hay que enlazarlas en AutoCAD antes de exportar.

## Datos y privacidad

- El proyecto y sus planos se guardan solos en el navegador (IndexedDB). Es una comodidad, no una copia de
  seguridad: para eso está «Guardar copia del proyecto (.zip)», que incluye los planos originales.
- La app no hace ninguna petición a terceros. Su política de seguridad de contenido (CSP) no permite
  conexiones salientes.

## Desarrollo

```bash
cd metrados
npm ci
npm run dev                # http://127.0.0.1:5174
npm test                   # geometría, lectores de PDF y DXF, recintos, enganche, Excel y ZIP
npm run typecheck
npm run build              # web → dist/
npm run build:standalone   # un solo archivo → standalone/Metrado-Lab.html
```

Requiere Node ≥ 22.13. Los tests del Excel lo validan además con `openpyxl` y lo recalculan con LibreOffice
si están instalados (si no, esas comprobaciones se saltan solas).

### Estructura

```
src/core/      cálculo puro, sin navegador
  geometry.ts    rectas, arcos (bulge) y Bézier: longitud y área analíticas
  vector.ts      geometría de la lámina en arrays tipados, índice espacial y enganche
  boundary.ts    área automática: cara del grafo plano que contiene un punto
  metrado.ts     fórmulas de partidas, redondeo y hoja de metrados
  model.ts       modelo del proyecto y validación de lo que se lee de disco
  units.ts       escalas, unidades, formato y detección de «ESC 1/50»
  catalog.ts     catálogo de partidas
src/io/        lectura y escritura de archivos
  pdf/           pdf.js: geometría vectorial, capas, estilos y textos de cada página
  dxf/           lector DXF propio y conversión a lámina
  xlsx.ts zip.ts escritor de Excel y de ZIP sin dependencias
  sample.ts      plano de ejemplo (PDF y DXF) con medidas conocidas, usado también por los tests
src/viewer/    visor: capa del plano (nítida a cualquier zoom), capa de mediciones, herramientas y entrada
src/app/       estado (con deshacer/rehacer), acciones, guardado local, exportación
src/ui/        interfaz (React)
scripts/       CSP de producción y empaquetado de la versión portátil
tests/         pruebas (vitest)
```

Dos decisiones que conviene conocer antes de tocar el código:

- **La geometría nunca se mide teselada.** Un trazo guarda rectas, arcos y Bézier exactos; la versión en
  segmentos (`flatten*`) solo sirve para dibujar, enganchar y detectar recintos.
- **La lectura de PDF depende de la lista de operadores de pdf.js** (`constructPath` y su formato de datos),
  que cambia entre versiones mayores. `tests/pdf-extract.test.ts` y `tests/sample.test.ts` fallan si deja
  de leerse bien; por eso Dependabot no propone versiones mayores de `pdfjs-dist`.

### Publicación

GitHub Pages solo admite un sitio por repositorio, así que el workflow de FutStat Lab
(`.github/workflows/futstat-daily.yml`) compila también esta app y la publica en `/metrados/` del mismo
sitio. Si su compilación fallara, FutStat Lab se publica igualmente y el workflow avisa.

La versión portátil de `descargas/` se regenera con `npm run build:standalone` y se copia a mano
(`cp standalone/Metrado-Lab.html descargas/`).

### Comprobado en navegador

Además de los tests, cada versión se recorre con Chromium (Playwright) sobre la compilación de producción:
abrir el PDF y el DXF de ejemplo, medir con clics imprecisos y comprobar que el enganche da las medidas
exactas, teclear longitudes, contar, deshacer, exportar el Excel y recalcularlo con LibreOffice, recargar
para comprobar el guardado, tema oscuro, móvil y la versión portátil abierta desde disco. En la 1.1 se
añadió el plano real en PDF (calibrar con una cota da 1:48,00, la escala que declara) y planos grandes
(un DXF de 15 MB con 280 000 trazos abre en unos 3 s y el cursor no se traba). El visor publica en
`data-view`, `data-hud` y `data-snap` la vista, la lectura junto al cursor y el punto enganchado, para
poder comprobarlos desde fuera. No se ha probado en Firefox ni en Safari.
