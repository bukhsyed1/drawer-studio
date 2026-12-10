import { initGeom, buildBin, buildPlate, GRID, UNIT, PLATE_HEIGHT } from './geom.js';
import { initFont } from './text.js';
import { PRINTERS, drawerGrid, baseplatePieces, packPlates, maxCellsFor, projectSettings } from './plan.js';
import { Viewer } from './viewer.js';
import { build3MF, download } from './export3mf.js';
import { loadImage, sampleToolImage, traceTool } from './trace.js';

const $ = (id) => document.getElementById(id);
const STORE = 'drawerStudio.v1';
let uid = 1;

const newBin = (x, y, w, d, extra = {}) => ({
  id: uid++, x, y, w, d, h: 6, lip: true, magnets: false, divX: 0, divY: 0, label: true, labelText: '', tool: null, ...extra,
});

function defaults() {
  return {
    drawer: { w: 400, d: 300, h: 70 },
    printer: 'a1',
    fill: true,
    colors: ['#30343a', '#f2c230'],
    view: 'bin',
    bins: [
      newBin(0, 0, 2, 1, { labelText: 'M3 SCREWS', divX: 1 }),
      newBin(2, 0, 1, 1, { labelText: 'NUTS' }),
      newBin(3, 0, 1, 1, { labelText: 'WASHERS' }),
      newBin(0, 1, 3, 2, { labelText: 'HEX BITS', divX: 2 }),
      newBin(4, 0, 5, 2, { label: false, labelText: '', h: 5 }),
    ],
    selected: null,
  };
}

let state = load();
if (!PRINTERS[state.printer]) state.printer = 'a1'; // older saves used a combined 'std' entry
function load() {
  try {
    const s = JSON.parse(localStorage.getItem(STORE));
    if (s && s.bins) { uid = Math.max(0, ...s.bins.map((b) => b.id)) + 1; return { ...defaults(), ...s }; }
  } catch { /* fall back to defaults */ }
  const s = defaults();
  s.selected = s.bins[0].id;
  return s;
}
const save = () => localStorage.setItem(STORE, JSON.stringify(state));
const selBin = () => state.bins.find((b) => b.id === state.selected) || null;
const bed = () => PRINTERS[state.printer].bed;

// ---------------------------------------------------------------- geometry cache
const cache = new Map();
function binKey(b) {
  const { w, d, h, lip, magnets, divX, divY, label, labelText, tool } = b;
  return JSON.stringify({ w, d, h, lip, magnets, divX, divY, label, labelText, tool });
}
function binGeom(b) {
  const k = binKey(b);
  if (!cache.has(k)) {
    if (cache.size > 60) cache.clear();
    cache.set(k, buildBin(b));
  }
  return cache.get(k);
}
const plateCache = new Map();
function plateGeom(p) {
  const k = JSON.stringify([p.nx, p.ny, p.padL, p.padR, p.padF, p.padB, p.round]);
  if (!plateCache.has(k)) plateCache.set(k, buildPlate(p));
  return plateCache.get(k);
}

// ---------------------------------------------------------------- planner canvas
const cv = $('planner');
const ctx = cv.getContext('2d');
let drag = null; // { mode:'create'|'move', ... }

function layout() {
  const r = cv.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  if (cv.width !== Math.round(r.width * dpr)) { cv.width = Math.round(r.width * dpr); cv.height = Math.round(r.height * dpr); }
  const pad = 14 * dpr;
  const s = Math.min((cv.width - 2 * pad) / state.drawer.w, (cv.height - 2 * pad) / state.drawer.d);
  const offX = (cv.width - state.drawer.w * s) / 2, offY = (cv.height - state.drawer.d * s) / 2;
  return { s, offX, offY, dpr, g: drawerGrid(state.drawer) };
}
const toCanvas = (L, x, y) => [L.offX + x * L.s, L.offY + (state.drawer.d - y) * L.s];
function cellAt(L, ev) {
  const r = cv.getBoundingClientRect();
  const px = (ev.clientX - r.left) * L.dpr, py = (ev.clientY - r.top) * L.dpr;
  const x = (px - L.offX) / L.s, y = state.drawer.d - (py - L.offY) / L.s;
  const i = Math.floor((x - L.g.ox) / GRID), j = Math.floor((y - L.g.oy) / GRID);
  return { i: Math.max(0, Math.min(L.g.nx - 1, i)), j: Math.max(0, Math.min(L.g.ny - 1, j)), inside: i >= 0 && j >= 0 && i < L.g.nx && j < L.g.ny };
}
const binAtCell = (i, j, except) => state.bins.find((b) => b !== except && i >= b.x && i < b.x + b.w && j >= b.y && j < b.y + b.d);
function fits(rect, except) {
  const g = drawerGrid(state.drawer);
  if (rect.x < 0 || rect.y < 0 || rect.x + rect.w > g.nx || rect.y + rect.d > g.ny) return false;
  return !state.bins.some((b) => b !== except && rect.x < b.x + b.w && rect.x + rect.w > b.x && rect.y < b.y + b.d && rect.y + rect.d > b.y);
}

function drawPlanner() {
  const L = layout();
  const { s, g, dpr } = L;
  ctx.clearRect(0, 0, cv.width, cv.height);
  // drawer
  const [dx, dy] = toCanvas(L, 0, state.drawer.d);
  ctx.fillStyle = '#e9ecf0';
  ctx.fillRect(dx, dy, state.drawer.w * s, state.drawer.d * s);
  // cells
  ctx.strokeStyle = '#c9ced6'; ctx.lineWidth = 1 * dpr;
  for (let i = 0; i < g.nx; i++) for (let j = 0; j < g.ny; j++) {
    const [x, y] = toCanvas(L, g.ox + i * GRID, g.oy + (j + 1) * GRID);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(x + 1.5 * dpr, y + 1.5 * dpr, GRID * s - 3 * dpr, GRID * s - 3 * dpr);
  }
  // baseplate split lines
  const { pieces } = baseplatePieces(state.drawer, bed(), state.fill);
  ctx.setLineDash([5 * dpr, 4 * dpr]); ctx.strokeStyle = '#00ae42'; ctx.lineWidth = 1.5 * dpr;
  for (const p of pieces) {
    const [x, y] = toCanvas(L, p.center[0] - p.size[0] / 2, p.center[1] + p.size[1] / 2);
    ctx.strokeRect(x, y, p.size[0] * s, p.size[1] * s);
  }
  ctx.setLineDash([]);
  // bins
  const drawRect = (b, fill, stroke, text) => {
    const [x, y] = toCanvas(L, g.ox + b.x * GRID, g.oy + (b.y + b.d) * GRID);
    const w = b.w * GRID * s, h = b.d * GRID * s, inset = 3 * dpr;
    ctx.fillStyle = fill;
    ctx.beginPath(); ctx.roundRect(x + inset, y + inset, w - 2 * inset, h - 2 * inset, 5 * dpr); ctx.fill();
    if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = 2.5 * dpr; ctx.stroke(); }
    if (text) {
      ctx.fillStyle = '#fff'; ctx.font = `600 ${11 * dpr}px system-ui`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(text, x + w / 2, y + h / 2, w - 8 * dpr);
    }
  };
  for (const b of state.bins) {
    const text = b.tool ? '🔧 tool' : b.label ? b.labelText || `${b.w}×${b.d}` : `${b.w}×${b.d}`;
    drawRect(b, b.id === state.selected ? '#00ae42' : '#5b6270', b.id === state.selected ? '#00782d' : null, text);
  }
  if (drag && drag.ghost) drawRect(drag.ghost, drag.ok ? 'rgba(0,174,66,.35)' : 'rgba(209,67,67,.35)', null, '');
}

cv.addEventListener('pointerdown', (ev) => {
  const L = layout();
  const c = cellAt(L, ev);
  if (!c.inside) return;
  cv.setPointerCapture(ev.pointerId);
  const hit = binAtCell(c.i, c.j);
  if (hit) {
    state.selected = hit.id;
    drag = { mode: 'move', bin: hit, offI: c.i - hit.x, offJ: c.j - hit.y, ghost: null, moved: false };
    refreshProps();
    rebuild();
  } else {
    drag = { mode: 'create', a: c, ghost: { x: c.i, y: c.j, w: 1, d: 1 }, ok: fits({ x: c.i, y: c.j, w: 1, d: 1 }) };
  }
  drawPlanner();
});
cv.addEventListener('pointermove', (ev) => {
  if (!drag) return;
  const c = cellAt(layout(), ev);
  if (drag.mode === 'create') {
    const x = Math.min(drag.a.i, c.i), y = Math.min(drag.a.j, c.j);
    drag.ghost = { x, y, w: Math.abs(c.i - drag.a.i) + 1, d: Math.abs(c.j - drag.a.j) + 1 };
    drag.ok = fits(drag.ghost);
  } else {
    const g = { x: c.i - drag.offI, y: c.j - drag.offJ, w: drag.bin.w, d: drag.bin.d };
    if (g.x !== drag.bin.x || g.y !== drag.bin.y) { drag.moved = true; drag.ghost = g; drag.ok = fits(g, drag.bin); }
  }
  drawPlanner();
});
cv.addEventListener('pointerup', () => {
  if (!drag) return;
  if (drag.mode === 'create' && drag.ok) {
    const b = newBin(drag.ghost.x, drag.ghost.y, drag.ghost.w, drag.ghost.d);
    state.bins.push(b);
    state.selected = b.id;
  } else if (drag.mode === 'move' && drag.moved && drag.ok) {
    drag.bin.x = drag.ghost.x; drag.bin.y = drag.ghost.y;
  }
  drag = null;
  changed();
});

// ---------------------------------------------------------------- left panel
for (const [k, p] of Object.entries(PRINTERS)) {
  const o = document.createElement('option');
  o.value = k; o.textContent = `${p.name} – ${p.bed[0]}×${p.bed[1]} mm bed`;
  $('printer').appendChild(o);
}
function refreshLeft() {
  $('dw').value = state.drawer.w; $('dd').value = state.drawer.d; $('dh').value = state.drawer.h;
  $('fill').checked = state.fill; $('printer').value = state.printer;
  $('c1').value = state.colors[0]; $('c2').value = state.colors[1];
  const g = drawerGrid(state.drawer);
  $('gridInfo').textContent = `${g.nx} × ${g.ny} squares fit (${g.nx * GRID} × ${g.ny * GRID} mm). Leftover gap: ${g.spareX.toFixed(1)} × ${g.spareY.toFixed(1)} mm.`;
  const { pieces, cols, rows } = baseplatePieces(state.drawer, bed(), state.fill);
  $('plateInfo').textContent = `Baseplate prints as ${pieces.length} piece${pieces.length > 1 ? 's' : ''} (${cols}×${rows}) that butt together. Green dashed lines show the joins.`;
  document.querySelectorAll('.views button').forEach((b) => b.classList.toggle('on', b.dataset.view === state.view));
}
const numIn = (id, fn) => $(id).addEventListener('change', () => { fn(+$(id).value); changed(); });
numIn('dw', (v) => { state.drawer.w = Math.max(50, v); dropOutside(); });
numIn('dd', (v) => { state.drawer.d = Math.max(50, v); dropOutside(); });
numIn('dh', (v) => { state.drawer.h = Math.max(15, v); });
$('fill').addEventListener('change', () => { state.fill = $('fill').checked; changed(); });
$('printer').addEventListener('change', () => { state.printer = $('printer').value; changed(); });
$('c1').addEventListener('input', () => { state.colors[0] = $('c1').value; changed(false); });
$('c2').addEventListener('input', () => { state.colors[1] = $('c2').value; changed(false); });
document.querySelectorAll('.views button').forEach((b) => b.addEventListener('click', () => { state.view = b.dataset.view; changed(); }));

function dropOutside() {
  const g = drawerGrid(state.drawer);
  state.bins = state.bins.filter((b) => b.x + b.w <= g.nx && b.y + b.d <= g.ny);
}
$('autofill').addEventListener('click', () => {
  const g = drawerGrid(state.drawer);
  for (let j = 0; j < g.ny; j++) for (let i = 0; i < g.nx; i++) {
    if (binAtCell(i, j)) continue;
    for (const [w, d] of [[2, 1], [1, 1]]) {
      if (fits({ x: i, y: j, w, d })) { state.bins.push(newBin(i, j, w, d)); break; }
    }
  }
  changed();
});
$('clearAll').addEventListener('click', () => { state.bins = []; state.selected = null; changed(); });

// ---------------------------------------------------------------- right panel
const binFields = ['bw', 'bd', 'bh', 'divX', 'divY', 'lip', 'magnets', 'label', 'labelText'];
function maxUnits(lip) { return Math.max(2, Math.floor((state.drawer.h - PLATE_HEIGHT - (lip ? 4.4 : 0) - 1) / UNIT)); }
function refreshProps() {
  const b = selBin();
  $('noSel').hidden = !!b; $('binProps').hidden = !b;
  if (!b) return;
  $('bw').value = b.w; $('bd').value = b.d; $('bh').value = b.h; $('divX').value = b.divX; $('divY').value = b.divY;
  $('lip').checked = b.lip; $('magnets').checked = b.magnets; $('label').checked = b.label; $('labelText').value = b.labelText;
  const tall = b.h * UNIT + (b.lip ? 4.4 : 0);
  $('bhVal').textContent = `${b.h}u = ${b.h * UNIT} mm`;
  $('binSize').textContent = `${b.w}×${b.d}×${b.h}u`;
  $('bh').max = Math.max(20, b.h);
  $('bhVal').style.color = b.h > maxUnits(b.lip) ? 'var(--danger)' : '';
  if (b.h > maxUnits(b.lip)) $('bhVal').textContent += ` – too tall for a ${state.drawer.h} mm drawer`;
  $('labelText').disabled = !b.label || !!b.tool;
  $('label').disabled = !!b.tool;
  $('divX').disabled = $('divY').disabled = !!b.tool;
  $('removeTool').hidden = !b.tool;
  void tall;
}
for (const id of binFields) {
  $(id).addEventListener(id === 'labelText' ? 'input' : 'change', () => {
    const b = selBin(); if (!b) return;
    const next = {
      w: Math.max(1, +$('bw').value | 0), d: Math.max(1, +$('bd').value | 0), h: Math.max(2, +$('bh').value | 0),
      divX: Math.max(0, +$('divX').value | 0), divY: Math.max(0, +$('divY').value | 0),
      lip: $('lip').checked, magnets: $('magnets').checked, label: $('label').checked, labelText: $('labelText').value,
    };
    if ((next.w !== b.w || next.d !== b.d) && !fits({ x: b.x, y: b.y, w: next.w, d: next.d }, b)) {
      setStatus('That size overlaps another bin or the drawer edge.');
      refreshProps();
      return;
    }
    Object.assign(b, next);
    changed();
  });
}
$('bh').addEventListener('input', () => { $('bhVal').textContent = `${$('bh').value}u = ${$('bh').value * UNIT} mm`; });
$('delBin').addEventListener('click', () => { state.bins = state.bins.filter((b) => b.id !== state.selected); state.selected = null; changed(); });
$('dupBin').addEventListener('click', () => {
  const b = selBin(); if (!b) return;
  const g = drawerGrid(state.drawer);
  for (let j = 0; j < g.ny; j++) for (let i = 0; i < g.nx; i++) {
    if (fits({ x: i, y: j, w: b.w, d: b.d })) {
      const c = { ...structuredClone(b), id: uid++, x: i, y: j };
      state.bins.push(c); state.selected = c.id; changed(); return;
    }
  }
  setStatus('No free space for a copy.');
});

// ---------------------------------------------------------------- tool tracing
let traceImg = null, trace = null;
const toolUI = { toolLen: 180, clear: 1.0, depth: 18, notches: true, rot: false };
$('toolLen').value = toolUI.toolLen; $('clear').value = toolUI.clear; $('depth').value = toolUI.depth; $('notches').checked = toolUI.notches;

function runTrace() {
  if (!traceImg) return;
  trace = traceTool(traceImg, { threshold: $('thrAuto').checked ? null : +$('thr').value, invert: $('invert').checked });
  $('thr').value = trace.threshold; $('thrVal').textContent = trace.threshold;
  const c = $('traceCanvas');
  c.hidden = false; c.width = traceImg.width; c.height = traceImg.height;
  const g = c.getContext('2d');
  g.putImageData(traceImg, 0, 0);
  $('traceCtl').hidden = !trace.ok;
  if (!trace.ok) { $('traceMsg').textContent = trace.message; return; }
  g.strokeStyle = '#00ae42'; g.lineWidth = 3; g.fillStyle = 'rgba(0,174,66,.18)';
  g.beginPath();
  trace.outlinePx.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
  g.closePath(); g.fill(); g.stroke();
  $('traceMsg').textContent = 'Green = detected outline. Enter the real length of the tool, then cut it into the bin.';
}
function toolSpec() {
  return {
    poly: trace.polyMm(+$('toolLen').value || 100), lengthMm: +$('toolLen').value,
    clearance: +$('clear').value, depth: +$('depth').value, notches: $('notches').checked, rotate: $('rot').checked,
  };
}
$('photo').addEventListener('change', async (e) => {
  const f = e.target.files[0]; if (!f) return;
  traceImg = await loadImage(f); runTrace();
});
$('sample').addEventListener('click', () => { traceImg = sampleToolImage(); $('toolLen').value = 200; runTrace(); });
for (const id of ['thr', 'thrAuto', 'invert']) $(id).addEventListener('change', runTrace);
$('thr').addEventListener('input', () => { $('thrAuto').checked = false; $('thrVal').textContent = $('thr').value; });
for (const id of ['clear', 'depth', 'notches', 'rot', 'toolLen']) {
  $(id).addEventListener('change', () => {
    const b = selBin();
    if (b && b.tool && trace?.ok) { b.tool = toolSpec(); changed(); }
    else if (b && b.tool) { Object.assign(b.tool, { clearance: +$('clear').value, depth: +$('depth').value, notches: $('notches').checked, rotate: $('rot').checked }); changed(); }
  });
}
$('applyTool').addEventListener('click', () => {
  const b = selBin(); if (!b || !trace?.ok) return;
  b.tool = toolSpec(); b.label = false; b.divX = 0; b.divY = 0;
  fitHeight(b);
  changed();
});
$('removeTool').addEventListener('click', () => { const b = selBin(); if (b) { b.tool = null; changed(); } });
function fitHeight(b) {
  const need = Math.ceil((b.tool.depth + 8) / UNIT);
  if (b.h < need) b.h = need;
}
$('fitTool').addEventListener('click', () => {
  const b = selBin(); if (!b || !trace?.ok) return;
  const spec = toolSpec();
  let xs = spec.poly.map((p) => p[0]), ys = spec.poly.map((p) => p[1]);
  if (spec.rotate) [xs, ys] = [ys, xs];
  const margin = 2 * (spec.clearance + 4) + 0.5;
  let w = Math.ceil((Math.max(...xs) - Math.min(...xs) + margin) / GRID);
  let d = Math.ceil((Math.max(...ys) - Math.min(...ys) + margin + (spec.notches ? 10 : 0)) / GRID);
  const g = drawerGrid(state.drawer);
  const maxW = maxCellsFor(bed()[0]), maxD = maxCellsFor(bed()[1]);
  if (w > maxW && d <= maxW && w <= maxD) { $('rot').checked = true; return $('fitTool').click(); }
  if (w > maxW || d > maxD) { setStatus(`This tool needs a ${w}×${d} bin, which is bigger than the ${PRINTERS[state.printer].name} bed.`); return; }
  if (!fits({ x: b.x, y: b.y, w, d }, b)) {
    let placed = false;
    for (let j = 0; j < g.ny && !placed; j++) for (let i = 0; i < g.nx && !placed; i++) {
      if (fits({ x: i, y: j, w, d }, b)) { b.x = i; b.y = j; placed = true; }
    }
    if (!placed) { setStatus(`The tool needs a ${w}×${d} bin, and there's no free space that size.`); return; }
  }
  b.w = w; b.d = d; b.tool = spec; b.label = false; b.divX = 0; b.divY = 0;
  fitHeight(b);
  changed();
});

// ---------------------------------------------------------------- viewer & rebuild
const viewer = new Viewer($('viewer'));
let lastView = null, timer = null;
function setStatus(t) { $('status').textContent = t; }

function changed(geometry = true) {
  save();
  refreshLeft(); refreshProps(); drawPlanner();
  clearTimeout(timer);
  timer = setTimeout(() => rebuild(geometry), geometry ? 120 : 0);
}

function drawerScene() {
  const { pieces, grid: g } = baseplatePieces(state.drawer, bed(), state.fill);
  const objs = pieces.map((p) => ({ parts: plateGeom(p).parts, x: p.center[0], y: p.center[1], z: 0 }));
  for (const b of state.bins) {
    objs.push({ parts: binGeom(b).parts, x: g.ox + (b.x + b.w / 2) * GRID, y: g.oy + (b.y + b.d / 2) * GRID, z: 0.1 });
  }
  return { objs, rects: [{ x: 0, y: 0, w: state.drawer.w, d: state.drawer.d, color: '#9aa3b2' }] };
}

function plateJobs() {
  const { pieces } = baseplatePieces(state.drawer, bed(), state.fill);
  const items = [
    ...pieces.map((p) => ({ name: p.name, parts: plateGeom(p).parts, size: p.size })),
    ...state.bins.map((b, i) => {
      const geo = binGeom(b);
      return { name: b.label && b.labelText ? `Bin ${b.labelText}` : `Bin ${i + 1} (${b.w}x${b.d}x${b.h})`, parts: geo.parts, size: geo.size.slice(0, 2) };
    }),
  ];
  return packPlates(items, bed());
}

function rebuild() {
  const t0 = performance.now();
  try {
    const view = state.view;
    const keep = lastView === view && view !== 'bin';
    if (view === 'bin') {
      const b = selBin();
      viewer.show(b ? [{ parts: binGeom(b).parts }] : [], state.colors, { keepCamera: lastView === 'bin' && keepSel === state.selected });
      keepSel = state.selected;
    } else if (view === 'drawer') {
      const { objs, rects } = drawerScene();
      viewer.show(objs, state.colors, { rects, keepCamera: keep });
    } else {
      const [bw, bd] = bed();
      const { plates, tooBig } = plateJobs();
      const objs = [], rects = [];
      plates.forEach((p, i) => {
        const ox = i * (bw + 40);
        rects.push({ x: ox, y: 0, w: bw, d: bd, color: p.oversize ? '#d14343' : '#9aa3b2' });
        for (const it of p.items) objs.push({ parts: it.parts, x: ox + it.x, y: it.y, z: 0 });
      });
      viewer.show(objs, state.colors, { rects, keepCamera: keep });
      if (tooBig.length) { setStatus(`${tooBig.length} part(s) are larger than the ${PRINTERS[state.printer].name} bed.`); lastView = view; return; }
      setStatus(`${plates.length} plate${plates.length > 1 ? 's' : ''} · ${state.bins.length} bins · built in ${Math.round(performance.now() - t0)} ms`);
      lastView = view;
      return;
    }
    lastView = view;
    setStatus(`${state.bins.length} bins · built in ${Math.round(performance.now() - t0)} ms`);
  } catch (err) {
    console.error(err);
    setStatus(`Error: ${err.message}`);
  }
}
let keepSel = null;

// ---------------------------------------------------------------- export
$('exportAll').addEventListener('click', () => {
  setStatus('Building 3MF…');
  setTimeout(() => {
    const { plates } = plateJobs();
    const bytes = build3MF({ plates: plates.map((p, i) => ({ name: `Plate ${i + 1}`, items: p.items })), bed: bed(), settings: projectSettings(PRINTERS[state.printer], state.colors) });
    download(bytes, `drawer-${state.drawer.w}x${state.drawer.d}.3mf`);
    setStatus(`Exported ${plates.length} plate(s).`);
  }, 30);
});
$('exportBin').addEventListener('click', () => {
  const b = selBin(); if (!b) { setStatus('Select a bin first.'); return; }
  const g = binGeom(b);
  const bytes = build3MF({ plates: [{ name: 'Bin', items: [{ name: b.labelText || `Bin ${b.w}x${b.d}x${b.h}`, parts: g.parts, x: bed()[0] / 2, y: bed()[1] / 2 }] }], bed: bed(), settings: projectSettings(PRINTERS[state.printer], state.colors) });
  download(bytes, `bin-${b.w}x${b.d}x${b.h}${b.labelText ? '-' + b.labelText.replace(/\W+/g, '_') : ''}.3mf`);
});

window.addEventListener('keydown', (e) => {
  if ((e.key === 'Delete' || e.key === 'Backspace') && document.activeElement === document.body && selBin()) $('delBin').click();
});
window.addEventListener('resize', drawPlanner);

// ---------------------------------------------------------------- start
(async () => {
  refreshLeft(); refreshProps(); drawPlanner();
  setStatus('Loading geometry engine…');
  await Promise.all([initGeom(), initFont()]);
  rebuild();
  // expose for debugging/tests
  window.__ds = { state, build3MF, plateJobs, buildBin, settings: () => projectSettings(PRINTERS[state.printer], state.colors) };
})();
