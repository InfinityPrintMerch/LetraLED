'use strict';

const $ = id => {
  const element = document.getElementById(id);
  if (!element) {
    throw new Error(`No se encontró el elemento #${id}. Usa juntos los archivos de LetraLED Studio v3.1 (index.html, style.css y app.js).`);
  }
  return element;
};
const NS = 'http://www.w3.org/2000/svg';
const MM = 25.4 / 96;
const example = `<svg xmlns="http://www.w3.org/2000/svg" width="150mm" height="180mm" viewBox="0 0 150 180"><path fill-rule="evenodd" d="M0 0 H82 C124 0 143 18 143 48 C143 69 130 82 115 87 C139 94 150 111 150 132 C150 163 126 180 85 180 H0 Z M37 34 H77 C95 34 106 42 106 55 C106 69 95 76 77 76 H37 Z M37 105 H81 C100 105 112 113 112 126 C112 141 99 147 81 147 H37 Z"/></svg>`;
const exampleA = `<svg xmlns="http://www.w3.org/2000/svg" width="150mm" height="180mm" viewBox="0 0 150 180"><path d="M8 170 L66 10 L84 10 L142 170 L108 170 L95 132 L55 132 L42 170 Z"/><path d="M63 108 L75 65 L87 108 Z"/></svg>`;
const exampleO = `<svg xmlns="http://www.w3.org/2000/svg" width="160mm" height="180mm" viewBox="0 0 160 180"><ellipse cx="80" cy="90" rx="69" ry="80"/><ellipse cx="80" cy="90" rx="36" ry="53"/></svg>`;

let imported = null;
let ratio = 1;
let current = null;
let serial = 0;
let timer = null;
let busy = false;
let baseName = 'letra-B';

function fail(message) { throw new Error(message); }

function nextPaint() {
  return new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
}

function setBusy(active, title = 'Construyendo tu letra…', detail = 'Analizando contornos y preparando la geometría 3D.', percent = 10) {
  busy = active;
  document.body.classList.toggle('is-busy', active);
  document.body.setAttribute('aria-busy', String(active));
  for (const element of document.querySelectorAll('body > :not(#busyOverlay)')) {
    element.inert = active;
  }
  $('busyOverlay').hidden = !active;
  if (active) setBusyStage(title, detail, percent);
}

function setBusyStage(title, detail, percent) {
  $('busyTitle').textContent = title;
  $('busyText').textContent = detail;
  $('busyProgress').style.width = `${Math.max(3, Math.min(100, percent))}%`;
  $('busyPercent').textContent = `${Math.round(percent)}%`;
}

function setStatus(message, kind = '') {
  const element = $('status');
  element.className = `status-line ${kind}`.trim();
  const text = element.querySelector('span:last-child');
  if (text) text.textContent = message;
  element.title = message;
}

function disableDownloads() {
  if(current) document.body.classList.add('model-pending');
  current = null;
  $('bodyDownload').disabled = true;
  $('plateDownload').disabled = true;
  for (const id of ['refResult', 'plateXY', 'bodyXY']) {
    const element = document.getElementById(id);
    if (element) element.textContent = '—';
  }
}

function lengthPx(value) {
  if (!value) return null;
  const match = /^\s*([+\-]?(?:\d*\.\d+|\d+\.?\d*)(?:e[+\-]?\d+)?)\s*(mm|cm|in|pt|pc|px|q)?\s*$/i.exec(value);
  if (!match) return null;
  const factor = { mm: 96 / 25.4, cm: 96 / 2.54, in: 96, pt: 96 / 72, pc: 16, px: 1, q: 96 / 101.6 };
  return Number(match[1]) * (factor[match[2]?.toLowerCase() || 'px']);
}

function pathSegments(data) {
  let index = 0;
  let command = '';
  let x = 0, y = 0, startX = 0, startY = 0;
  let previous = '';
  let control = null;
  const rings = [];
  let ring = null;
  const counts = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 };

  const skip = () => { while (index < data.length && /[\s,]/.test(data[index])) index++; };
  const read = flag => {
    skip();
    const match = (flag ? /^[01]/ : /^[+\-]?(?:\d*\.\d+|\d+\.?\d*)(?:[eE][+\-]?\d+)?/).exec(data.slice(index));
    if (!match) fail('Datos de trazado SVG no válidos.');
    index += match[0].length;
    return Number(match[0]);
  };

  while (index < data.length) {
    skip();
    if (index >= data.length) break;
    if (/[a-zA-Z]/.test(data[index])) command = data[index++];
    if (!command) fail('Comando SVG faltante.');

    const upper = command.toUpperCase();
    const relative = command !== upper;
    if (!(upper in counts)) fail(`Comando SVG no compatible: ${command}`);

    if (upper === 'Z') {
      if (ring) {
        ring.segments.push({ start: [x, y], end: [startX, startY], d: `L${startX} ${startY}`, line: true });
        x = startX; y = startY;
      }
      previous = 'Z';
      control = null;
      command = '';
      continue;
    }

    const values = Array.from({ length: counts[upper] }, (_, i) => read(upper === 'A' && (i === 3 || i === 4)));
    if (values.some(value => !Number.isFinite(value))) fail('Coordenada SVG inválida.');
    const X = value => value + (relative ? x : 0);
    const Y = value => value + (relative ? y : 0);
    const start = [x, y];
    let end;
    let segment = '';
    let line = false;
    let nextControl = null;

    if (upper === 'M') {
      x = X(values[0]); y = Y(values[1]);
      startX = x; startY = y;
      ring = { start: [x, y], segments: [] };
      rings.push(ring);
      command = relative ? 'l' : 'L';
      previous = 'M'; control = null;
      continue;
    }
    if (!ring) fail('El trazado SVG debe comenzar con M.');

    if (upper === 'L' || upper === 'H' || upper === 'V') {
      end = upper === 'L' ? [X(values[0]), Y(values[1])] : upper === 'H' ? [X(values[0]), y] : [x, Y(values[0])];
      segment = `L${end.join(' ')}`;
      line = true;
    }
    if (upper === 'C' || upper === 'S') {
      let first, second;
      if (upper === 'C') {
        first = [X(values[0]), Y(values[1])];
        second = [X(values[2]), Y(values[3])];
        end = [X(values[4]), Y(values[5])];
      } else {
        first = (previous === 'C' || previous === 'S') && control ? [2 * x - control[0], 2 * y - control[1]] : [x, y];
        second = [X(values[0]), Y(values[1])];
        end = [X(values[2]), Y(values[3])];
      }
      segment = `C${[...first, ...second, ...end].join(' ')}`;
      nextControl = second;
    }
    if (upper === 'Q' || upper === 'T') {
      let first;
      if (upper === 'Q') {
        first = [X(values[0]), Y(values[1])];
        end = [X(values[2]), Y(values[3])];
      } else {
        first = (previous === 'Q' || previous === 'T') && control ? [2 * x - control[0], 2 * y - control[1]] : [x, y];
        end = [X(values[0]), Y(values[1])];
      }
      segment = `Q${[...first, ...end].join(' ')}`;
      nextControl = first;
    }
    if (upper === 'A') {
      end = [X(values[5]), Y(values[6])];
      segment = `A${[...values.slice(0, 5), ...end].join(' ')}`;
    }

    ring.segments.push({ start, end, d: segment, line });
    [x, y] = end;
    control = nextControl;
    previous = upper;
  }
  return rings;
}

function pathFor(element) {
  const name = element.localName;
  const attr = key => Number(element.getAttribute(key) || 0);
  if (name === 'path') return element.getAttribute('d') || '';
  if (name === 'polygon' || name === 'polyline') return `M${element.getAttribute('points') || ''} Z`;
  if (name === 'circle' || name === 'ellipse') {
    const cx = attr('cx'), cy = attr('cy');
    const rx = name === 'circle' ? attr('r') : attr('rx');
    const ry = name === 'circle' ? attr('r') : attr('ry');
    if (rx <= 0 || ry <= 0) return '';
    return `M${cx - rx} ${cy} A${rx} ${ry} 0 1 0 ${cx + rx} ${cy} A${rx} ${ry} 0 1 0 ${cx - rx} ${cy} Z`;
  }
  if (name === 'rect') {
    const x = attr('x'), y = attr('y'), width = attr('width'), height = attr('height');
    let rx = element.hasAttribute('rx') ? attr('rx') : attr('ry');
    let ry = element.hasAttribute('ry') ? attr('ry') : rx;
    rx = Math.max(0, Math.min(rx, width / 2));
    ry = Math.max(0, Math.min(ry, height / 2));
    if (width <= 0 || height <= 0) return '';
    if (!rx || !ry) return `M${x} ${y} H${x + width} V${y + height} H${x} Z`;
    return `M${x + rx} ${y} H${x + width - rx} A${rx} ${ry} 0 0 1 ${x + width} ${y + ry} V${y + height - ry} A${rx} ${ry} 0 0 1 ${x + width - rx} ${y + height} H${x + rx} A${rx} ${ry} 0 0 1 ${x} ${y + height - ry} V${y + ry} A${rx} ${ry} 0 0 1 ${x + rx} ${y} Z`;
  }
  return '';
}

function flatten(text, step) {
  const documentSvg = new DOMParser().parseFromString(text, 'image/svg+xml');
  const root = documentSvg.documentElement;
  if (root.localName !== 'svg' || documentSvg.querySelector('parsererror')) fail('El archivo no es un SVG válido.');

  const warnings = new Set();
  const viewBox = (root.getAttribute('viewBox') || '').trim().split(/[ ,]+/).map(Number);
  const hasViewBox = viewBox.length === 4 && viewBox.every(Number.isFinite) && viewBox[2] > 0 && viewBox[3] > 0;
  let width = lengthPx(root.getAttribute('width'));
  let height = lengthPx(root.getAttribute('height'));

  if (!width && !height) {
    width = hasViewBox ? viewBox[2] : 300;
    height = hasViewBox ? viewBox[3] : 150;
    warnings.add('SVG sin medidas físicas explícitas: se asumió 96 px por pulgada. Comprueba ancho y alto.');
  } else if (!width || !height) {
    width = width || (hasViewBox ? height * viewBox[2] / viewBox[3] : 300);
    height = height || (hasViewBox ? width * viewBox[3] / viewBox[2] : 150);
    warnings.add('Se estimó una dimensión del SVG. Comprueba las medidas.');
  }
  if (!(width > 0 && height > 0 && width < 1e7 && height < 1e7)) fail('Dimensiones del SVG no válidas.');

  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('width', width);
  svg.setAttribute('height', height);
  if (hasViewBox) svg.setAttribute('viewBox', viewBox.join(' '));
  if (root.hasAttribute('preserveAspectRatio')) svg.setAttribute('preserveAspectRatio', root.getAttribute('preserveAspectRatio'));
  $('svgmount').replaceChildren(svg);

  const tasks = [];
  const property = (node, key) => node.style?.getPropertyValue(key) || node.getAttribute(key);

  function visit(node, parent, inherited) {
    const name = node.localName;
    if (['defs', 'title', 'desc', 'metadata'].includes(name)) return;
    if (name === 'style') {
      warnings.add('CSS del SVG omitido. Convierte estilos a atributos y expande las apariencias.');
      return;
    }
    if (!['svg', 'g', 'path', 'polygon', 'polyline', 'rect', 'circle', 'ellipse', 'a'].includes(name)) {
      warnings.add(`Elemento no procesado: ${name}. Convierte texto, trazos y símbolos a contornos.`);
      return;
    }
    if (name === 'svg' && node !== root) {
      warnings.add('SVG anidado omitido. Expande sus elementos antes de importar.');
      return;
    }
    if (property(node, 'display') === 'none' || property(node, 'visibility') === 'hidden' || property(node, 'opacity') === '0') return;
    if (node.hasAttribute('clip-path') || node.hasAttribute('mask') || node.hasAttribute('filter') || node.classList.length) {
      warnings.add('Máscaras, recortes, filtros y clases CSS no se aplican; expande su apariencia antes de importar.');
    }

    const fill = property(node, 'fill') || inherited.fill;
    const rule = property(node, 'fill-rule') || inherited.rule;
    const group = document.createElementNS(NS, 'g');
    const transform = property(node, 'transform');
    if (transform && transform !== 'none') group.setAttribute('transform', transform);
    parent.appendChild(group);

    if (['svg', 'g', 'a'].includes(name)) {
      for (const child of node.children) visit(child, group, { fill, rule });
      return;
    }
    if (fill === 'none' || property(node, 'fill-opacity') === '0') {
      warnings.add('Se omitieron trazos sin relleno. Convierte el trazo a contorno.');
      return;
    }
    if (property(node, 'stroke') && property(node, 'stroke') !== 'none') {
      warnings.add('Se usa el relleno del SVG; el grosor del trazo no se incluye.');
    }
    const path = pathFor(node);
    if (path) tasks.push({ group, path, rule: rule === 'evenodd' ? 'evenodd' : 'nonzero' });
  }

  visit(root, svg, { fill: 'black', rule: 'nonzero' });

  const shapes = [];
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  let totalPoints = 0;

  for (const task of tasks) {
    const matrix = task.group.getCTM();
    if (!matrix) continue;
    const probe = document.createElementNS(NS, 'path');
    task.group.appendChild(probe);
    const factor = Math.max(Math.hypot(matrix.a, matrix.b), Math.hypot(matrix.c, matrix.d)) * MM;
    const convert = ([x, y]) => {
      const point = [(matrix.a * x + matrix.c * y + matrix.e) * MM, -(matrix.b * x + matrix.d * y + matrix.f) * MM];
      minX = Math.min(minX, point[0]); minY = Math.min(minY, point[1]);
      maxX = Math.max(maxX, point[0]); maxY = Math.max(maxY, point[1]);
      return point;
    };

    const rings = [];
    for (const sourceRing of pathSegments(task.path)) {
      const points = [convert(sourceRing.start)];
      for (const segment of sourceRing.segments) {
        if (!segment.line) {
          probe.setAttribute('d', `M${segment.start.join(' ')} ${segment.d}`);
          const length = probe.getTotalLength();
          const count = Math.max(2, Math.ceil(length * factor / step));
          if (count > 20000) fail('Curva demasiado larga. Usa una resolución más gruesa.');
          if ((totalPoints += count) > 100000) fail('SVG demasiado complejo. Reduce la resolución.');
          for (let pointIndex = 1; pointIndex < count; pointIndex++) {
            const point = probe.getPointAtLength(length * pointIndex / count);
            points.push(convert([point.x, point.y]));
          }
        }
        points.push(convert(segment.end));
        if ((totalPoints += 1) > 100000) fail('SVG demasiado complejo.');
      }
      if (points.length >= 3) rings.push(points);
    }
    probe.remove();
    if (rings.length) shapes.push({ rings, rule: task.rule });
  }

  svg.remove();
  if (!shapes.length || !(maxX > minX && maxY > minY)) fail('No hay contornos rellenos compatibles. Convierte las letras a trazados.');
  return { shapes, width: maxX - minX, height: maxY - minY, warnings: [...warnings] };
}

async function buildModel(token, firstParse = null) {
  if (!imported) return;
  disableDownloads();
  $('warnings').textContent = '';
  $('warningCount').textContent = '0';
  setBusyStage('Preparando contornos…', 'Leyendo curvas, huecos interiores y dimensiones del SVG.', 22);

  const parameterNames = ['width', 'height', 'offset', 'join', 'referenceMode', 'holeMode', 'depth', 'base', 'wall', 'ledge', 'recess', 'plate', 'clearance'];
  const parameters = Object.fromEntries(parameterNames.map(name => [name, $(name).value]));
  const resizeFactor = Math.max(Number(parameters.width) / imported.width, Number(parameters.height) / imported.height, 1);
  const parsed = flatten(imported.text, Math.max(.001, Number($('resolution').value) / resizeFactor));
  if (token !== serial) return;

  setBusyStage('Calculando la estructura 3D…', 'Generando paredes, fondo, cavidad LED y apoyo de la placa.', 48);
  let response;
  try {
    response = await fetch('/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ shapes: parsed.shapes, params: parameters })
    });
  } catch (error) {
    fail(`No se pudo conectar con el motor 3D local. Cierra Live Server y ejecuta Iniciar-Windows.bat. Detalle: ${error?.message || 'conexión rechazada'}`);
  }

  const raw = await response.text();
  let data;
  try {
    data = raw ? JSON.parse(raw) : {};
  } catch {
    if (response.status === 405 || response.status === 404) {
      fail('No está conectado el motor geométrico. Cierra Live Server y abre la aplicación con Iniciar-Windows.bat.');
    }
    fail(`El motor devolvió una respuesta no válida (HTTP ${response.status}). Reinicia LetraLED Studio.`);
  }
  if (token !== serial) return;
  if (!response.ok) fail(data.error || `Error del motor local (HTTP ${response.status}).`);
  if (!data.body || !Array.isArray(data.body.vertices) || !Array.isArray(data.body.faces) ||
      !data.plate || !Array.isArray(data.plate.vertices) || !Array.isArray(data.plate.faces) ||
      !Array.isArray(data.size) || !Object.prototype.hasOwnProperty.call(data, 'plateSize') ||
      data.referenceMode !== parameters.referenceMode || !data.body.check || !data.plate.check) {
    fail('La respuesta del motor está incompleta o tiene un formato inesperado. Cierra y vuelve a iniciar LetraLED Studio v3.1.');
  }

  setBusyStage('Validando mallas STL…', 'Comprobando caras, aristas, orientación y volumen.', 82);
  current = data;
  $('generate').classList.remove('pending');
  document.body.classList.remove('model-pending');
  $('mw').textContent = `${data.size[0]}`;
  $('mh').textContent = `${data.size[1]}`;
  $('md').textContent = `${data.size[2]}`;
  $('ms').textContent = `${data.support}`;
  $('mhole').textContent = `${data.holes ?? 0}`;
  const xy = dimensions => dimensions ? `${dimensions[0]} × ${dimensions[1]} mm` : 'No disponible';
  $('refResult').textContent = data.referenceMode === 'plate' ? 'Placa difusora' : 'Estructura';
  $('plateXY').textContent = xy(data.plateSize);
  $('bodyXY').textContent = xy(data.size);
  $('bodyDownload').disabled = !data.body.check.valid;
  $('plateDownload').disabled = !data.plate.check.valid;

  const check = data.body.check;
  const message = check.valid
    ? `Malla cerrada · ${check.triangles.toLocaleString('es-MX')} triángulos · ${data.pieces} pieza(s) · ${data.holes ?? 0} hueco(s)`
    : `Malla no válida · ${check.badEdges} aristas y ${check.badVertices} vértices problemáticos`;
  setStatus(message, check.valid ? 'good' : 'bad');
  const warnings = [...parsed.warnings, ...data.warnings];
  $('warnings').textContent = warnings.join('\n');
  $('warningCount').textContent = warnings.length;
  updateModel(data);
  $('canvasEmpty').classList.add('hidden');
  setBusyStage('Modelo listo', 'La vista previa y los archivos STL ya están preparados.', 100);
}

async function loadSvg(text, name) {
  if (busy) return;
  clearTimeout(timer);
  const token = ++serial;
  disableDownloads();
  setBusy(true, 'Importando SVG…', 'Preparando el archivo vectorial y midiendo sus contornos.', 8);
  try {
    await nextPaint();
    imported = null;
    const firstParse = flatten(text, .5);
    if (token !== serial) return;
    imported = { text, width: firstParse.width, height: firstParse.height };
    ratio = firstParse.width / firstParse.height;
    baseName = name.replace(/\.svg$/i, '').replace(/[^a-z0-9_-]+/gi, '-').slice(0, 70) || 'letra';
    $('filename').textContent = name;
    $('svginfo').textContent = `Contorno original: ${firstParse.width.toFixed(2)} × ${firstParse.height.toFixed(2)} mm`;
    $('width').value = Number(firstParse.width.toFixed(4));
    $('height').value = Number(firstParse.height.toFixed(4));
    updateDiagram();
    await buildModel(token);
  } catch (error) {
    if (token === serial) {
      disableDownloads();
      setStatus(error.message || 'No se pudo procesar el SVG.', 'bad');
    }
  } finally {
    if (token === serial) setBusy(false);
  }
}

async function loadFile(file) {
  if (!file || busy) return;
  if (file.size > 5_000_000) {
    setStatus('El SVG supera 5 MB. Reduce el archivo y vuelve a intentarlo.', 'bad');
    return;
  }
  clearTimeout(timer);
  const token = ++serial;
  disableDownloads();
  setBusy(true, 'Leyendo archivo…', 'Abriendo el SVG y preparando sus trazados.', 6);
  try {
    await nextPaint();
    const text = await file.text();
    if (token !== serial) return;
    imported = null;
    const firstParse = flatten(text, .5);
    imported = { text, width: firstParse.width, height: firstParse.height };
    ratio = firstParse.width / firstParse.height;
    baseName = file.name.replace(/\.svg$/i, '').replace(/[^a-z0-9_-]+/gi, '-').slice(0, 70) || 'letra';
    $('filename').textContent = file.name;
    $('svginfo').textContent = `Contorno original: ${firstParse.width.toFixed(2)} × ${firstParse.height.toFixed(2)} mm`;
    $('width').value = Number(firstParse.width.toFixed(4));
    $('height').value = Number(firstParse.height.toFixed(4));
    updateDiagram();
    await buildModel(token);
  } catch (error) {
    if (token === serial) {
      disableDownloads();
      setStatus(error.message || 'No se pudo procesar el SVG.', 'bad');
    }
  } finally {
    if (token === serial) setBusy(false);
  }
}

async function generate() {
  if (busy || !imported) return;
  clearTimeout(timer);
  const token = ++serial;
  disableDownloads();
  setBusy(true, 'Construyendo tu letra…', 'Calculando el cuerpo, la cavidad LED y la placa difusora.', 12);
  try {
    await nextPaint();
    updateDiagram();
    await buildModel(token);
  } catch (error) {
    if (token === serial) setStatus(error.message || 'Ocurrió un error al generar el modelo.', 'bad');
  } finally {
    if (token === serial) setBusy(false);
  }
}

function changed() {
  if (busy) return;
  $('referenceHelp').textContent = $('referenceMode').value === 'plate'
    ? 'La placa conserva el contorno de referencia. La estructura crece hacia afuera según la pared y la holgura.'
    : 'La estructura conserva el contorno de referencia. La placa se reduce según la pared y la holgura.';
  disableDownloads();
  setStatus('Cambios pendientes · pulsa Generar modelo');
  clearTimeout(timer);
  $('generate').classList.add('pending');
  document.body.classList.add('model-pending');
  updateDiagram();
}

const requiredIds = [
  'busyOverlay', 'busyTitle', 'busyText', 'busyProgress', 'busyPercent', 'status', 'bodyDownload', 'plateDownload',
  'warnings', 'width', 'height', 'offset', 'join', 'referenceMode', 'holeMode', 'depth', 'base', 'wall', 'ledge', 'recess',
  'plate', 'clearance', 'resolution', 'svgmount', 'filename', 'svginfo', 'lock', 'generate', 'example',
  'exampleA', 'exampleO', 'file', 'drop', 'mw', 'mh', 'md', 'ms', 'mhole', 'canvasEmpty', 'canvas',
  'showplate', 'displayMode', 'bodyColor', 'plateColor', 'showGrid', 'resetDisplay', 'gridScale', 'iso', 'top', 'front', 'referenceHelp', 'refResult', 'plateXY', 'bodyXY'
];
const missingIds = requiredIds.filter(id => !document.getElementById(id));
if (missingIds.length) {
  const message = `Esta versión de app.js necesita el index.html de LetraLED Studio v3.1. Faltan estos elementos: ${missingIds.join(', ')}.`;
  document.body.innerHTML = `<main style="max-width:760px;margin:10vh auto;padding:32px;background:#20291d;color:#edf1e7;border:1px solid #91a75e;border-radius:16px;font:14px/1.6 Poppins,Arial,sans-serif"><h1 style="color:#b2c982">Archivos de versiones diferentes</h1><p>${message}</p><p>Reemplaza juntos <b>index.html</b>, <b>style.css</b> y <b>app.js</b> usando los archivos de la misma carpeta v3.1.</p></main>`;
  throw new Error(message);
}

const dimensionInputs = ['width', 'height', 'offset', 'join', 'referenceMode', 'holeMode', 'depth', 'base', 'wall', 'ledge', 'recess', 'plate', 'clearance', 'resolution'];
for (const id of dimensionInputs) {
  const element = $(id);
  element.addEventListener('input', () => {
    if (busy) return;
    if ($('lock').checked) {
      if (id === 'width') $('height').value = Number((Number($('width').value) / ratio).toFixed(4));
      if (id === 'height') $('width').value = Number((Number($('height').value) * ratio).toFixed(4));
    }
    activeParameter = id;
    changed();
  });
  element.addEventListener('change', () => { if (!busy) { activeParameter = id; changed(); } });
  element.addEventListener('focus', () => { activeParameter = id; updateDiagram(); });
}

$('generate').addEventListener('click', generate);
$('example').addEventListener('click', () => loadSvg(example, 'Ejemplo-B.svg'));
$('exampleA').addEventListener('click', () => loadSvg(exampleA, 'Ejemplo-A.svg'));
$('exampleO').addEventListener('click', () => loadSvg(exampleO, 'Ejemplo-O.svg'));
$('file').addEventListener('change', event => {
  const file = event.target.files?.[0];
  loadFile(file);
  event.target.value = '';
});
$('drop').addEventListener('dragover', event => {
  event.preventDefault();
  if (!busy) $('drop').classList.add('drag');
});
$('drop').addEventListener('dragleave', () => $('drop').classList.remove('drag'));
$('drop').addEventListener('drop', event => {
  event.preventDefault();
  $('drop').classList.remove('drag');
  loadFile(event.dataTransfer.files?.[0]);
});

const subtract = (a, b) => a.map((value, index) => value - b[index]);
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a.reduce((sum, value, index) => sum + value * b[index], 0);
const unit = vector => {
  const length = Math.hypot(...vector);
  return length ? vector.map(value => value / length) : [0, 0, 0];
};

function download(which) {
  const mesh = current?.[which];
  if (!mesh?.check.valid) return;
  const buffer = new ArrayBuffer(84 + mesh.faces.length * 50);
  const view = new DataView(buffer);
  new Uint8Array(buffer, 0, 80).set(new TextEncoder().encode(`LetraLED Studio v2 | millimeters | ${which}`));
  view.setUint32(80, mesh.faces.length, true);
  let position = 84;
  for (const face of mesh.faces) {
    const [a, b, c] = face.map(index => mesh.vertices[index]);
    const values = [...unit(cross(subtract(b, a), subtract(c, a))), ...a, ...b, ...c];
    for (const value of values) {
      view.setFloat32(position, value, true);
      position += 4;
    }
    view.setUint16(position, 0, true);
    position += 2;
  }
  const url = URL.createObjectURL(new Blob([buffer], { type: 'model/stl' }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `${baseName}-${which === 'body' ? 'cuerpo' : 'placa'}.stl`;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

$('bodyDownload').addEventListener('click', () => download('body'));
$('plateDownload').addEventListener('click', () => download('plate'));

const canvas = $('canvas');
const gl = canvas.getContext('webgl', { antialias: true, alpha: false });
let azimuth = -.75, elevation = .85, zoom = 1, center = [0,0,0], span = 180;
let modelCenter = [0,0,0], extent = [150,180,30], panOffset = [0,0,0];
let navigation = 'orbit', draws = [], program = null, drag = null, gridBuffer = null;
const fallback = gl ? null : canvas.getContext('2d');
let fallbackMeshes = [];
const appearance = {mode:'edges', body:'#abaeb3', plate:'#e0e8d3', grid:true};
const defaultAppearance = {...appearance};
const rgb = hex => [1,3,5].map(i=>parseInt(hex.slice(i,i+2),16)/255);
const modelColor = i => rgb(i ? appearance.plate : appearance.body);
const edgeColor = i => modelColor(i).map(v=>v*.26+.055);
const wireColor = i => modelColor(i).map(v=>v*.75+.25);
const background = [.145,.145,.145];
const gridColors = [[.205,.205,.205],[.275,.275,.275],[.36,.40,.29],[.39,.30,.30]];
const cssColor = c=>`rgb(${c.map(v=>Math.round(Math.min(1,Math.max(0,v))*255)).join(',')})`;
function shader(type, source) {
  const object = gl.createShader(type); gl.shaderSource(object,source); gl.compileShader(object);
  if (!gl.getShaderParameter(object,gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(object));
  return object;
}
if(gl){
  program=gl.createProgram();
  gl.attachShader(program,shader(gl.VERTEX_SHADER,`attribute vec3 p; attribute vec3 n; uniform vec3 center,right,up; uniform mediump vec3 eye; uniform vec2 scale; uniform float range; varying vec3 normal; void main(){vec3 q=p-center;gl_Position=vec4(dot(q,right)*scale.x,dot(q,up)*scale.y,-dot(q,eye)/range,1.0);normal=n;}`));
  gl.attachShader(program,shader(gl.FRAGMENT_SHADER,`precision mediump float; varying vec3 normal; uniform vec3 color,eye; uniform int style; void main(){if(style==0){gl_FragColor=vec4(color,1.0);return;} vec3 n=normalize(normal);vec3 key=normalize(vec3(-.4,-.6,1.0));vec3 fill=normalize(vec3(.8,.3,.5));float l=.34+.50*max(0.0,dot(n,key))+.16*max(0.0,dot(n,fill));vec3 c=color*l;if(style==2){vec3 h=normalize(key+eye);float spec=pow(max(0.0,dot(n,h)),32.0)*.36;float rim=pow(1.0-max(0.0,dot(n,eye)),3.0)*.12;c=color*(.23+.64*max(0.0,dot(n,key))+.23*max(0.0,dot(n,fill)))+vec3(spec+rim);}gl_FragColor=vec4(c,1.0);}`));
  gl.linkProgram(program);if(!gl.getProgramParameter(program,gl.LINK_STATUS))throw new Error(gl.getProgramInfoLog(program));
  gl.enable(gl.DEPTH_TEST);gl.clearColor(...background,1);gridBuffer=gl.createBuffer();
}
// Mesh edges are deduplicated. CAD feature edges exclude coplanar STL diagonals.
function meshGeometry(mesh){
  const triangles=[], edges=new Map(), normals=[];
  for(const face of mesh.faces){
    const [a,b,c]=face.map(i=>mesh.vertices[i]);const normal=unit(cross(subtract(b,a),subtract(c,a)));normals.push(normal);
    if(gl)for(const p of [a,b,c])triangles.push(...p,...normal);
    for(let j=0;j<3;j++){const u=face[j],v=face[(j+1)%3],key=u<v?`${u},${v}`:`${v},${u}`;let edge=edges.get(key);if(!edge){edge={u,v,normals:[]};edges.set(key,edge);}edge.normals.push(normal);}
  }
  const feature=(edge)=>edge.normals.length!==2||dot(edge.normals[0],edge.normals[1])<Math.cos(25*Math.PI/180);
  return {mesh,triangles,normals,edges:[...edges.values()].map(e=>({...e,feature:feature(e)}))};
}
function upload(array){const b=gl.createBuffer();gl.bindBuffer(gl.ARRAY_BUFFER,b);gl.bufferData(gl.ARRAY_BUFFER,new Float32Array(array),gl.STATIC_DRAW);return {buffer:b,count:array.length/6};}
function edgeArray(geometry, predicate){const a=[];for(const edge of geometry.edges){if(!predicate(edge))continue;for(const i of [edge.u,edge.v])a.push(...geometry.mesh.vertices[i],0,0,1);}return a;}
function meshBuffer(geometry){return {solid:upload(geometry.triangles),all:upload(edgeArray(geometry,()=>true)),features:upload(edgeArray(geometry,e=>e.feature)),silhouette:gl.createBuffer(),geometry};}
function updateModel(data){
  if(gl)for(const d of draws){for(const part of ['solid','all','features'])gl.deleteBuffer(d[part].buffer);gl.deleteBuffer(d.silhouette);}
  draws=[];fallbackMeshes=[];if(!data.body.vertices.length)return;
  const low=[Infinity,Infinity,Infinity],high=[-Infinity,-Infinity,-Infinity];
  for(const p of data.body.vertices)for(let i=0;i<3;i++){low[i]=Math.min(low[i],p[i]);high[i]=Math.max(high[i],p[i]);}
  modelCenter=low.map((v,i)=>(v+high[i])/2);extent=high.map((v,i)=>v-low[i]);center=modelCenter.slice();panOffset=[0,0,0];zoom=1;span=Math.max(...extent,1);
  const geometry=[meshGeometry(data.body)];if(data.installed.faces.length)geometry.push(meshGeometry(data.installed));
  if(gl)draws=geometry.map(meshBuffer);else fallbackMeshes=geometry;
  render();
}
// Adaptive 1-2-5 grid, fixed in model coordinates (mm), not in screen pixels.
function gridGeometry(w,h,s,eye){
  const ideal=22/s, power=10**Math.floor(Math.log10(ideal)),step=([1,2,5,10].find(v=>v*power>=ideal)||10)*power;
  let plane=2;if(Math.abs(eye[2])<.13)plane=Math.abs(eye[0])>Math.abs(eye[1])?0:1;
  const axes=[0,1,2].filter(i=>i!==plane),[u,v]=axes;
  const radius=Math.ceil(Math.hypot(w,h)/s/step)+3;
  const uc=Math.round(center[u]/step),vc=Math.round(center[v]/step);
  const groups=[[],[],[],[]];
  const pt=(a,b)=>{const p=[0,0,0];p[u]=a;p[v]=b;p[plane]=0;return p;};
  const push=(i,a,b)=>groups[i].push([a,b]);
  for(let i=uc-radius;i<=uc+radius;i++)push(i===0?3:i%5===0?1:0,pt(i*step,(vc-radius)*step),pt(i*step,(vc+radius)*step));
  for(let i=vc-radius;i<=vc+radius;i++)push(i===0?2:i%5===0?1:0,pt((uc-radius)*step,i*step),pt((uc+radius)*step,i*step));
  $('gridScale').textContent=`Malla · ${Number(step.toPrecision(3))} mm`;
  return groups;
}
const silhouette=(e,eye)=>!e.feature&&e.normals.length===2&&(dot(e.normals[0],eye)>0)!==(dot(e.normals[1],eye)>0);
function render(){
  updateCube();$('zoomLabel').textContent=`${Math.round(zoom*100)}%`;$('gridScale').hidden=!appearance.grid;
  if(!gl||!program){render2D();return;}
  const dpr=Math.min(window.devicePixelRatio||1,2),w=Math.max(1,Math.floor(canvas.clientWidth*dpr)),h=Math.max(1,Math.floor(canvas.clientHeight*dpr));
  if(canvas.width!==w||canvas.height!==h){canvas.width=w;canvas.height=h;}
  gl.viewport(0,0,w,h);gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);gl.useProgram(program);
  const {eye,right,up}=basis(),s=pixelsPerUnit(w,h,right,up);center=modelCenter.map((v,i)=>v+panOffset[i]);
  const uniform=n=>gl.getUniformLocation(program,n),p=gl.getAttribLocation(program,'p'),n=gl.getAttribLocation(program,'n');
  gl.uniform3fv(uniform('center'),center);gl.uniform3fv(uniform('right'),right);gl.uniform3fv(uniform('up'),up);gl.uniform3fv(uniform('eye'),eye);gl.uniform2f(uniform('scale'),2*s/w,2*s/h);gl.uniform1f(uniform('range'),span*3+Math.hypot(...panOffset)+Math.hypot(w,h)/s*2);
  const draw=(part,primitive,color,style=0)=>{if(!part.count)return;gl.bindBuffer(gl.ARRAY_BUFFER,part.buffer);gl.enableVertexAttribArray(p);gl.vertexAttribPointer(p,3,gl.FLOAT,false,24,0);gl.enableVertexAttribArray(n);gl.vertexAttribPointer(n,3,gl.FLOAT,false,24,12);gl.uniform3fv(uniform('color'),color);gl.uniform1i(uniform('style'),style);gl.drawArrays(primitive,0,part.count);};
  if(appearance.grid){gl.disable(gl.DEPTH_TEST);for(const [i,group] of gridGeometry(w/dpr,h/dpr,s/dpr,eye).entries()){const ar=[];for(const pair of group)for(const v of pair)ar.push(...v,0,0,1);gl.bindBuffer(gl.ARRAY_BUFFER,gridBuffer);gl.bufferData(gl.ARRAY_BUFFER,new Float32Array(ar),gl.DYNAMIC_DRAW);draw({buffer:gridBuffer,count:ar.length/6},gl.LINES,gridColors[i]);}gl.enable(gl.DEPTH_TEST);}
  const visible=draws.filter((_,i)=>!i||$('showplate').checked),mode=appearance.mode;
  if(mode!=='wire'){
    const outlines=mode==='edges'||mode==='hidden';if(outlines){gl.enable(gl.POLYGON_OFFSET_FILL);gl.polygonOffset(1,1);}
    visible.forEach((d,i)=>draw(d.solid,gl.TRIANGLES,mode==='hidden'?background:modelColor(i),mode==='hidden'?0:mode==='realistic'?2:1));
    if(outlines)gl.disable(gl.POLYGON_OFFSET_FILL);
  }
  if(mode==='wire'){gl.disable(gl.DEPTH_TEST);visible.forEach((d,i)=>draw(d.all,gl.LINES,wireColor(i)));gl.enable(gl.DEPTH_TEST);}
  if(mode==='edges'||mode==='hidden'){
    gl.depthFunc(gl.LEQUAL);
    visible.forEach((d,i)=>{const color=mode==='hidden'?wireColor(i):edgeColor(i);draw(d.features,gl.LINES,color);const ar=edgeArray(d.geometry,e=>silhouette(e,eye));gl.bindBuffer(gl.ARRAY_BUFFER,d.silhouette);gl.bufferData(gl.ARRAY_BUFFER,new Float32Array(ar),gl.DYNAMIC_DRAW);draw({buffer:d.silhouette,count:ar.length/6},gl.LINES,color);});gl.depthFunc(gl.LESS);
  }
}
function render2D(){
  if(!fallback)return;const dpr=Math.min(window.devicePixelRatio||1,2),w=Math.max(1,Math.floor(canvas.clientWidth*dpr)),h=Math.max(1,Math.floor(canvas.clientHeight*dpr));
  if(canvas.width!==w||canvas.height!==h){canvas.width=w;canvas.height=h;}
  const ctx=fallback;ctx.fillStyle=cssColor(background);ctx.fillRect(0,0,w,h);const {eye,right,up}=basis(),s=pixelsPerUnit(w,h,right,up);center=modelCenter.map((v,i)=>v+panOffset[i]);
  const project=p=>{const q=subtract(p,center);return [w/2+dot(q,right)*s,h/2-dot(q,up)*s,dot(q,eye)];};
  const line=(a,b)=>{ctx.moveTo(a[0],a[1]);ctx.lineTo(b[0],b[1]);};
  if(appearance.grid)for(const [i,group] of gridGeometry(w/dpr,h/dpr,s/dpr,eye).entries()){ctx.strokeStyle=cssColor(gridColors[i]);ctx.lineWidth=dpr*.75;ctx.beginPath();for(const [a,b] of group)line(project(a),project(b));ctx.stroke();}
  const faces=[],mode=appearance.mode;
  fallbackMeshes.forEach((g,i)=>{if(i&&!$('showplate').checked)return;const projected=g.mesh.vertices.map(project),base=modelColor(i);
    if(mode==='wire'){ctx.strokeStyle=cssColor(wireColor(i));ctx.lineWidth=dpr*.8;ctx.beginPath();for(const e of g.edges)line(projected[e.u],projected[e.v]);ctx.stroke();return;}
    const edgeKeys=new Set(g.edges.filter(e=>e.feature||silhouette(e,eye)).map(e=>`${Math.min(e.u,e.v)},${Math.max(e.u,e.v)}`));
    g.mesh.faces.forEach((f,j)=>{const normal=g.normals[j];if(dot(normal,eye)<=0)return;const key=unit([-.4,-.6,1]),fill=unit([.8,.3,.5]);let light=.34+.50*Math.max(0,dot(normal,key))+.16*Math.max(0,dot(normal,fill)),spec=0;if(mode==='realistic'){light=.23+.64*Math.max(0,dot(normal,key))+.23*Math.max(0,dot(normal,fill));spec=.36*Math.max(0,dot(normal,unit(key.map((v,k)=>v+eye[k]))))**32+.12*(1-Math.max(0,dot(normal,eye)))**3;}
      const pts=f.map(k=>projected[k]),z=pts.reduce((sum,p)=>sum+p[2],0)/3;faces.push({pts,z,color:cssColor(mode==='hidden'?background:base.map(v=>v*light+spec)),edgeColor:cssColor(mode==='hidden'?wireColor(i):edgeColor(i)),edges:f.map((u,k)=>{const v=f[(k+1)%3];return edgeKeys.has(`${Math.min(u,v)},${Math.max(u,v)}`);})});});
  });
  faces.sort((a,b)=>a.z-b.z);for(const f of faces){ctx.beginPath();ctx.moveTo(...f.pts[0].slice(0,2));ctx.lineTo(...f.pts[1].slice(0,2));ctx.lineTo(...f.pts[2].slice(0,2));ctx.closePath();ctx.fillStyle=f.color;ctx.strokeStyle=f.color;ctx.lineWidth=.5;ctx.fill();ctx.stroke();if(mode==='edges'||mode==='hidden'){ctx.beginPath();f.edges.forEach((v,i)=>{if(v)line(f.pts[i],f.pts[(i+1)%3]);});ctx.lineWidth=dpr;ctx.strokeStyle=f.edgeColor;ctx.stroke();}}
}
function applyAppearance(){appearance.mode=$('displayMode').value;appearance.body=$('bodyColor').value;appearance.plate=$('plateColor').value;appearance.grid=$('showGrid').checked;render();}
for(const id of ['displayMode','bodyColor','plateColor','showGrid']){ $(id).addEventListener('input',applyAppearance);$(id).addEventListener('change',applyAppearance); }
$('resetDisplay').onclick=()=>{$('displayMode').value=defaultAppearance.mode;$('bodyColor').value=defaultAppearance.body;$('plateColor').value=defaultAppearance.plate;$('showGrid').checked=defaultAppearance.grid;applyAppearance();};

function basis(){
  const eye=[Math.cos(elevation)*Math.cos(azimuth),Math.cos(elevation)*Math.sin(azimuth),Math.sin(elevation)];
  const right=[-Math.sin(azimuth),Math.cos(azimuth),0];
  return {eye,right,up:unit(cross(eye,right))};
}
function pixelsPerUnit(w,h,right,up){
  const projected = axis => extent.reduce((sum,v,i)=>sum+Math.abs(axis[i])*v,0);
  return zoom*Math.min(.76*w/Math.max(1,projected(right)),.76*h/Math.max(1,projected(up)));
}
const views=[['iso','Isométrica',[1,-1,1]],['front','Frontal',[0,-1,0]],['back','Posterior',[0,1,0]],['right','Derecha',[1,0,0]],['left','Izquierda',[-1,0,0]],['top','Superior',[0,0,1]],['bottom','Inferior',[0,0,-1]]];
for(const z of [1,-1])for(const y of [-1,1])for(const x of [1,-1]){
  if(x===1&&y===-1&&z===1)continue;
  views.push([`iso_${x}_${y}_${z}`,`Iso ${x>0?'D':'I'} · ${y<0?'frente':'atrás'} · ${z>0?'sup.':'inf.'}`,[x,y,z]]);
}
$('viewSelect').innerHTML=views.map(v=>`<option value="${v[0]}">${v[1]}</option>`).join('')+'<option value="free">Vista libre</option>';
function orient(dir,name='Vista libre'){
  if(busy)return;
  const [x,y,z]=unit(dir);
  azimuth=Math.hypot(x,y)<1e-8?-Math.PI/2:Math.atan2(y,x);
  elevation=Math.asin(Math.max(-1,Math.min(1,z)));
  $('viewName').textContent=name;
  const match=views.find(v=>unit(v[2]).every((n,i)=>Math.abs(n-[x,y,z][i])<1e-7));
  $('viewSelect').value=match?.[0]||'free';
  if(match)$('viewName').textContent=match[1];
  render();
}
function selectView(id){const v=views.find(v=>v[0]===id);if(v)orient(v[2],v[1]);}
function updateCube(){
  const {eye,right,up}=basis(), svg=$('viewCube');
  const point=v=>[64+35*dot(v,right),58-35*dot(v,up)];
  const faces=[];
  for(let axis=0;axis<3;axis++)for(const sign of [-1,1]){
    if(eye[axis]*sign<.00001)continue;
    const dir=[0,0,0];dir[axis]=sign;
    const other=[0,1,2].filter(i=>i!==axis);
    const vertices=[[-1,-1],[1,-1],[1,1],[-1,1]].map(([a,b])=>{let v=dir.slice();v[other[0]]=a;v[other[1]]=b;return v;});
    const title=[['IZQ','DER'],['FRENTE','ATRÁS'],['INF','SUP']][axis][sign>0?1:0];
    faces.push({dir,vertices,title,light:axis===2?'#606060':axis===0?'#4b4b4b':'#555555'});
  }
  const faceHtml=faces.map(f=>{const [x,y]=point(f.dir);return `<polygon tabindex="0" role="button" aria-label="Vista ${f.title}" data-dir="${f.dir}" points="${f.vertices.map(v=>point(v).join(',')).join(' ')}" fill="${f.light}" stroke="#969696" stroke-width="1.2"><title>${f.title}</title></polygon><text x="${x}" y="${y+3}" text-anchor="middle">${f.title}</text>`;}).join('');
  const corners=new Map(),edges=new Map();
  for(const f of faces){f.vertices.forEach((v,i)=>{corners.set(v.join(','),v);const next=f.vertices[(i+1)%4];const key=[v.join(','),next.join(',')].sort().join('|');edges.set(key,[v,next]);});}
  const edgeHtml=[...edges.values()].map(([a,b])=>{const p=point(a),q=point(b),d=a.map((v,i)=>(v+b[i])/2);return `<line x1="${p[0]*.8+q[0]*.2}" y1="${p[1]*.8+q[1]*.2}" x2="${q[0]*.8+p[0]*.2}" y2="${q[1]*.8+p[1]*.2}" stroke="transparent" stroke-width="8" data-dir="${d}" tabindex="0" role="button" aria-label="Vista de arista"><title>Vista de arista</title></line>`}).join('');
  const cornerHtml=[...corners.values()].sort((a,b)=>dot(a,eye)-dot(b,eye)).map(v=>{const [x,y]=point(v);return `<circle cx="${x}" cy="${y}" r="4.2" fill="#adadad" stroke="#303030" data-dir="${v}" tabindex="0" role="button" aria-label="Vista isométrica de esquina"><title>Vista isométrica</title></circle>`}).join('');
  svg.innerHTML=faceHtml+edgeHtml+cornerHtml;
}
function cubeAction(e){const dir=e.target.closest('[data-dir]')?.dataset.dir;if(dir)orient(dir.split(',').map(Number),'Vista de arista');}
$('viewCube').addEventListener('click',cubeAction);
$('viewCube').addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();cubeAction(e);}});
$('viewSelect').addEventListener('change',e=>selectView(e.target.value));
for(const id of ['iso','top','front'])$(id).addEventListener('click',()=>selectView(id));
$('showplate').addEventListener('change',render);
function navigationMode(mode){navigation=mode;for(const id of ['orbit','pan']){$(id).classList.toggle('active',mode===id);$(id).setAttribute('aria-pressed',String(mode===id));}canvas.classList.toggle('pan-mode',mode==='pan');}
$('orbit').onclick=()=>navigationMode('orbit');$('pan').onclick=()=>navigationMode('pan');
function fit(){panOffset=[0,0,0];zoom=1;render();}
$('fit').onclick=fit;canvas.addEventListener('dblclick',fit);
function zoomBy(factor,x=canvas.clientWidth/2,y=canvas.clientHeight/2){
  const {right,up}=basis(),w=canvas.clientWidth,h=canvas.clientHeight;
  const old=pixelsPerUnit(w,h,right,up);zoom=Math.max(.15,Math.min(30,zoom*factor));const next=pixelsPerUnit(w,h,right,up);
  panOffset=panOffset.map((v,i)=>v+(right[i]*(x-w/2)-up[i]*(y-h/2))*(1/old-1/next));render();
}
$('zoomIn').onclick=()=>zoomBy(1.25);$('zoomOut').onclick=()=>zoomBy(.8);
canvas.addEventListener('contextmenu',e=>e.preventDefault());
canvas.addEventListener('pointerdown',e=>{if(busy)return;drag={x:e.clientX,y:e.clientY,pan:navigation==='pan'||e.shiftKey||e.button===1||e.button===2};canvas.setPointerCapture(e.pointerId);e.preventDefault();});
canvas.addEventListener('pointermove',e=>{
  if(!drag||busy)return;const dx=e.clientX-drag.x,dy=e.clientY-drag.y;
  if(drag.pan||e.shiftKey){const {right,up}=basis(),s=pixelsPerUnit(canvas.clientWidth,canvas.clientHeight,right,up);panOffset=panOffset.map((v,i)=>v+(-dx*right[i]+dy*up[i])/s);}
  else{azimuth-=dx*.008;elevation=Math.max(-Math.PI/2,Math.min(Math.PI/2,elevation+dy*.008));$('viewName').textContent='Vista libre';$('viewSelect').value='free';}
  drag.x=e.clientX;drag.y=e.clientY;render();
});
for(const ev of ['pointerup','pointercancel','lostpointercapture'])canvas.addEventListener(ev,()=>drag=null);
canvas.addEventListener('wheel',e=>{e.preventDefault();if(!busy){const r=canvas.getBoundingClientRect();zoomBy(Math.exp(-e.deltaY*.001),e.clientX-r.left,e.clientY-r.top);}}, {passive:false});
// Panel navigation and construction diagram.
let activeParameter='depth';
const descriptions={depth:['Altura total','Profundidad exterior del cuerpo, desde el fondo hasta el borde.'],base:['Grosor del fondo','Espesor de la base sólida donde se colocan los LED.'],wall:['Grosor de pared','Espesor del borde exterior y de las paredes alrededor de los huecos.'],ledge:['Ancho del apoyo','Saliente interior que sostiene el difusor. Debe superar la holgura.'],recess:['Profundidad del escalón','Distancia entre el borde superior y la superficie de apoyo.'],plate:['Grosor de placa','Espesor de la pieza difusora; puede sobresalir si supera el escalón.'],clearance:['Holgura por lado','Separación lateral entre placa y pared para permitir el montaje.'],width:['Ancho de referencia','Dimensión X de la pieza de referencia seleccionada.'],height:['Alto de referencia','Dimensión Y de la pieza de referencia seleccionada.'],offset:['Offset de referencia','Desplaza el contorno de la pieza de referencia hacia dentro o fuera.'],referenceMode:['Pieza de referencia','Conserva la estructura o la placa; la otra se calcula mediante offsets.'],holeMode:['Huecos interiores','Define si los contornos anidados se conservan o se rellenan.'],join:['Esquinas del offset','Determina el tipo de unión entre segmentos del contorno.'],resolution:['Resolución de curvas','Menor tolerancia significa más segmentos y mayor detalle.']};

for(const nav of document.querySelectorAll('.tabs')){
  const buttons=[...nav.querySelectorAll('[data-tab]')];
  function choose(button){for(const b of buttons){const active=b===button;b.classList.toggle('active',active);b.setAttribute('aria-pressed',String(active));$(b.dataset.tab).hidden=!active;}const first=$(button.dataset.tab).querySelector('input[type=number],select');if(first){activeParameter=first.id;updateDiagram();}}
  for(const b of buttons)b.addEventListener('click',()=>choose(b));choose(buttons[0]);
}
const shell=$('shell'),mobile=matchMedia('(max-width:820px)');
function panel(side,open){shell.classList.toggle(`${side}-closed`,!open);$(side==='left'?'toggleLeft':'toggleRight').setAttribute('aria-expanded',String(open));requestAnimationFrame(render);}
function adapt(){panel('left',!mobile.matches);panel('right',!mobile.matches);}
for(const side of ['left','right'])$(side==='left'?'toggleLeft':'toggleRight').onclick=()=>{const open=shell.classList.contains(`${side}-closed`);if(open&&mobile.matches)panel(side==='left'?'right':'left',false);panel(side,open);};
mobile.addEventListener('change',adapt);adapt();
$('openFile').onclick=()=> $('file').click();
$('warningsToggle').onclick=()=>{const w=$('warningPanel');w.hidden=!w.hidden;$('warningsToggle').setAttribute('aria-expanded',String(!w.hidden));};
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&!busy){$('warningPanel').hidden=true;$('warningsToggle').setAttribute('aria-expanded','false');if(mobile.matches){panel('left',false);panel('right',false);}}});
function updateDiagram(){
  const id=activeParameter, desc=descriptions[id]||descriptions.depth;
  $('diagramTitle').textContent=desc[0];$('diagramHelp').textContent=desc[1];
  const inp=$(id);$('diagramValue').textContent=inp.tagName==='SELECT'?'':`${inp.value || '—'} mm`;
  const n=(key,min,max)=>Math.min(max,Math.max(min,Number($(key).value)||0));
  const H=n('depth',.1,500),B=n('base',.05,500),R=n('recess',.05,500),W=n('wall',.05,100),L=n('ledge',.01,100),P=n('plate',.05,100),C=n('clearance',0,20);
  const scale=Math.min(112/H,4), bottom=139, top=bottom-H*scale, support=Math.min(bottom-3,top+R*scale), floor=Math.max(top+2,bottom-B*scale), plateTop=Math.max(7,support-P*scale);
  const left=40,right=260,wall=Math.min(42,Math.max(3,W*scale)),ledge=Math.min(40,Math.max(2,L*scale)),clear=Math.min(24,C*scale),a=left+wall,b=right-wall;
  const fill=(key,normal)=>id===key?'#a5b477':normal, stroke=key=>id===key?'#d5e4a9':'#818181';
  const rect=(x,y,w,h,key,color)=>`<rect x="${x}" y="${y}" width="${Math.max(0,w)}" height="${Math.max(0,h)}" rx=".5" fill="${fill(key,color)}" stroke="${stroke(key)}" stroke-width="1"/>`;
  const arrow=(x1,y1,x2,y2,key)=>`<path d="M${x1} ${y1} L${x2} ${y2}" stroke="${id===key?'#d8e8a6':'#787878'}" stroke-width="${id===key?1.6:.8}" marker-start="url(#arr)" marker-end="url(#arr)"/>`;
  const label=(x,y,t)=>`<text x="${x}" y="${y}" text-anchor="middle" fill="#bdbdc3" font-size="9">${t}</text>`;
  let out=`<defs><marker id="arr" markerWidth="5" markerHeight="5" refX="2.5" refY="2.5" orient="auto-start-reverse"><path d="M0 0 L5 2.5 L0 5" fill="${'#aab48c'}"/></marker></defs>`;
  out+=rect(left,floor,right-left,bottom-floor,'base','#545454')+rect(left,top,wall,floor-top,'wall','#545454')+rect(b,top,wall,floor-top,'wall','#545454')+rect(a,support,ledge,Math.max(0,floor-support),'ledge','#464646')+rect(b-ledge,support,ledge,Math.max(0,floor-support),'ledge','#464646');
  out+=rect(a+clear,plateTop,b-a-2*clear,support-plateTop,'plate','#8f9c7b');
  if(id==='clearance'){out+=rect(a,plateTop,Math.max(clear,1),support-plateTop,'clearance','#303030')+rect(b-clear,plateTop,Math.max(clear,1),support-plateTop,'clearance','#303030');}
  if(floor-support>8)out+=`<path d="M${a+ledge+4} ${floor-4} H${b-ledge-4}" stroke="#d3aa70" stroke-width="3" stroke-dasharray="8 4"/>`+label(150,(floor+support)/2+3,'Cavidad LED');
  out+=arrow(27,top,27,bottom,'depth')+arrow(273,top,273,support,'recess');
  if(id==='base')out+=arrow(150,floor,150,bottom,'base');
  if(id==='wall')out+=arrow(left,top-5,a,top-5,'wall');
  if(id==='ledge')out+=arrow(a,support-4,a+ledge,support-4,'ledge');
  if(id==='plate')out+=arrow(150,plateTop,150,support,'plate');
  if(['width','height','offset','referenceMode','holeMode','join','resolution'].includes(id)){
    out=`<rect x="52" y="22" width="196" height="114" rx="18" fill="#505050" stroke="#a5b477" stroke-width="${id==='offset'?3:1.3}"/><rect x="66" y="36" width="168" height="86" rx="12" fill="#909b7e"/><rect x="114" y="61" width="72" height="36" rx="8" fill="${$('holeMode').value==='fill'?'#909b7e':'#2b2b2b'}" stroke="${id==='holeMode'?'#d5e4a9':'#555'}" stroke-width="2"/>`+out.slice(0,out.indexOf('</defs>')+7)+arrow(52,147,248,147,'width')+arrow(37,22,37,136,'height')+label(150,13,'Vista de contorno · ilustrativa');
  }
  if(H-R<=B)out+=label(150,155,'Altura insuficiente para cavidad');
  $('sectionDrawing').innerHTML=out;
}
if ('ResizeObserver' in window) new ResizeObserver(render).observe(canvas);else window.addEventListener('resize',render);
selectView('iso');updateDiagram();loadSvg(example,'Ejemplo-B.svg');
