// Drawer layout maths: how many cells fit, how to split baseplates per printer bed,
// and how to pack everything onto build plates.
import { GRID } from './geom.js';

// Preset names match Bambu Studio's built-in system presets (checked against 02.09.02.65).
// The 3MF names these presets and Bambu Studio fills in every other setting itself.
const p = (name, model, bed, height, process, filament, bedType = 'Textured PEI Plate') => ({
  name, bed, height, model, process, filament, bedType, printer: `${model} 0.4 nozzle`,
});
export const PRINTERS = {
  a1mini: p('A1 mini', 'Bambu Lab A1 mini', [180, 180], 180, '0.20mm Standard @BBL A1M', 'Bambu PLA Basic @BBL A1M'),
  a1: p('A1', 'Bambu Lab A1', [256, 256], 256, '0.20mm Standard @BBL A1', 'Bambu PLA Basic @BBL A1'),
  p1s: p('P1S / P1P', 'Bambu Lab P1S', [256, 256], 250, '0.20mm Standard @BBL X1C', 'Bambu PLA Basic @BBL P1S 0.4 nozzle'),
  p2s: p('P2S', 'Bambu Lab P2S', [256, 256], 256, '0.20mm Standard @BBL P2S', 'Bambu PLA Basic @BBL P2S'),
  x1c: p('X1 Carbon / X1E', 'Bambu Lab X1 Carbon', [256, 256], 250, '0.20mm Standard @BBL X1C', 'Bambu PLA Basic @BBL X1C'),
  a2l: p('A2L', 'Bambu Lab A2L', [330, 320], 325, '0.20mm Standard @BBL A2L', 'Bambu PLA Basic @BBL A2L 0.4 nozzle'),
  h2d: p('H2D', 'Bambu Lab H2D', [350, 320], 325, '0.20mm Standard @BBL H2D', 'Bambu PLA Basic @BBL H2D', 'High Temp Plate'),
};

/** The small project_settings.config Bambu's own MakerLab tools embed (21 keys in Make My Sign). */
export function projectSettings(pr, colors) {
  const n = colors.length;
  const fill = (v) => new Array(n).fill(v);
  return {
    name: 'project_settings',
    from: 'project',
    printable_area: ['0x0', `${pr.bed[0]}x0`, `${pr.bed[0]}x${pr.bed[1]}`, `0x${pr.bed[1]}`],
    printable_height: String(pr.height),
    bed_exclude_area: [],
    curr_bed_type: pr.bedType,
    printer_settings_id: pr.printer,
    print_settings_id: pr.process,
    printer_model: pr.model,
    printer_variant: '0.4',
    nozzle_diameter: ['0.4'],
    filament_settings_id: fill(pr.filament),
    filament_colour: colors.map((c) => c.toUpperCase()),
    filament_type: fill('PLA'),
    filament_diameter: fill('1.75'),
    filament_is_support: fill('0'),
    layer_height: '0.2',
    wall_loops: '2',
    sparse_infill_density: '15%',
  };
}

const BED_MARGIN = 2; // keep parts a little inside the bed edge
export const maxCellsFor = (bedMm) => Math.floor((bedMm - 2 * BED_MARGIN + 0.5) / GRID);
const DRAWER_CLEAR = 1; // total side-to-side clearance in the drawer

export function drawerGrid(drawer) {
  const nx = Math.max(1, Math.floor((drawer.w - DRAWER_CLEAR) / GRID));
  const ny = Math.max(1, Math.floor((drawer.d - DRAWER_CLEAR) / GRID));
  const spareX = Math.max(0, drawer.w - DRAWER_CLEAR - nx * GRID);
  const spareY = Math.max(0, drawer.d - DRAWER_CLEAR - ny * GRID);
  // grid origin in drawer coordinates (front-left inner corner = 0,0)
  return { nx, ny, spareX, spareY, ox: DRAWER_CLEAR / 2 + spareX / 2, oy: DRAWER_CLEAR / 2 + spareY / 2 };
}

function distribute(n, k) {
  const base = Math.floor(n / k);
  const sizes = new Array(k).fill(base);
  let extra = n - base * k;
  // give the extra cells to the middle pieces (edge pieces carry the padding)
  const order = [...sizes.keys()].sort((a, b) => Math.abs(a - (k - 1) / 2) - Math.abs(b - (k - 1) / 2));
  for (const i of order) { if (!extra) break; sizes[i]++; extra--; }
  return sizes;
}

function split1D(n, padA, padB, max) {
  for (let k = 1; k <= n; k++) {
    const sizes = distribute(n, k);
    const ok = sizes.every((s, i) => s * GRID + (i === 0 ? padA : 0) + (i === k - 1 ? padB : 0) <= max);
    if (ok) return sizes;
  }
  return new Array(n).fill(1);
}

export function baseplatePieces(drawer, bed, fill) {
  const g = drawerGrid(drawer);
  const pad = fill ? { L: g.spareX / 2, R: g.spareX / 2, F: g.spareY / 2, B: g.spareY / 2 } : { L: 0, R: 0, F: 0, B: 0 };
  const xs = split1D(g.nx, pad.L, pad.R, bed[0] - BED_MARGIN);
  const ys = split1D(g.ny, pad.F, pad.B, bed[1] - BED_MARGIN);
  const pieces = [];
  let cx = 0;
  xs.forEach((sx, i) => {
    let cy = 0;
    ys.forEach((sy, j) => {
      const p = {
        nx: sx, ny: sy,
        padL: i === 0 ? pad.L : 0, padR: i === xs.length - 1 ? pad.R : 0,
        padF: j === 0 ? pad.F : 0, padB: j === ys.length - 1 ? pad.B : 0,
        round: { bl: i === 0 && j === 0, br: i === xs.length - 1 && j === 0, tl: i === 0 && j === ys.length - 1, tr: i === xs.length - 1 && j === ys.length - 1 },
      };
      const w = sx * GRID + p.padL + p.padR, d = sy * GRID + p.padF + p.padB;
      // centre of this piece in drawer coordinates
      const x0 = g.ox - p.padL + cx * GRID, y0 = g.oy - p.padF + cy * GRID;
      p.center = [x0 + w / 2, y0 + d / 2];
      p.size = [w, d];
      p.name = `Baseplate ${String.fromCharCode(65 + j)}${i + 1}`;
      pieces.push(p);
      cy += sy;
    });
    cx += sx;
  });
  return { pieces, grid: g, cols: xs.length, rows: ys.length };
}

/** Shelf-packs footprints onto as many plates as needed. items: [{ size:[w,d], ...}] */
export function packPlates(items, bed, gap = 6) {
  const usableW = bed[0] - BED_MARGIN * 2, usableD = bed[1] - BED_MARGIN * 2;
  const sorted = items.map((it, i) => ({ it, i })).sort((a, b) => b.it.size[1] - a.it.size[1]);
  const plates = [];
  const tooBig = [];
  let plate = null, x = 0, y = 0, rowH = 0;
  const newPlate = () => { plate = { items: [] }; plates.push(plate); x = 0; y = 0; rowH = 0; };
  for (const { it } of sorted) {
    const [w, d] = it.size;
    if (w > usableW || d > usableD) {
      tooBig.push(it);
      plates.push({ items: [{ ...it, x: bed[0] / 2, y: bed[1] / 2 }], oversize: true });
      continue;
    }
    if (!plate) newPlate();
    if (x + w > usableW) { x = 0; y += rowH + gap; rowH = 0; }
    if (y + d > usableD) newPlate();
    plate.items.push({ ...it, x: BED_MARGIN + x + w / 2, y: BED_MARGIN + y + d / 2 });
    x += w + gap;
    rowH = Math.max(rowH, d);
  }
  return { plates, tooBig };
}
