// Gridfinity geometry built with manifold-3d (Apache-2.0).
// Dimensions follow the public Gridfinity spec (42 mm grid, 7 mm height unit).
import Module from 'manifold-3d';
import { textContours } from './text.js';

let M;
export async function initGeom() {
  M = await Module();
  M.setup();
}

export const GRID = 42;
export const UNIT = 7;
const BIN_SIZE = GRID - 0.5; // 41.5 outer per cell
const BIN_R = 3.75;
const BASE_H = 4.75; // bin foot profile height
const WALL = 1.2;
const FLOOR_Z = 6.0; // top of the solid floor
const LIP_H = 4.4;
const PLATE_H = 4.65;
const EPS = 0.01;
const Q = 32; // segments per circle

// Tracks wasm objects so they can be freed after each build.
class Scope {
  constructor() { this.objs = []; }
  k(x) { this.objs.push(x); return x; }
  free() { for (const o of this.objs) { try { o.delete(); } catch { /* already freed */ } } this.objs = []; }
}

function rr(S, w, d, r) {
  r = Math.max(0.05, Math.min(r, w / 2 - 0.01, d / 2 - 0.01));
  const sq = S.k(M.CrossSection.square([w - 2 * r, d - 2 * r], true));
  return S.k(sq.offset(r, 'Round', 2, Q));
}
function prismCS(S, cs, z1, z2) {
  return S.k(S.k(M.Manifold.extrude(cs, z2 - z1)).translate([0, 0, z1]));
}
function prism(S, w, d, r, z1, z2) { return prismCS(S, rr(S, w, d, r), z1, z2); }
function slab(S, w, d, r, z) { return prism(S, w, d, r, z, z + EPS); }
// Linear blend between two rounded rectangles (a chamfer).
function frustum(S, a, z1, b, z2) {
  return S.k(M.Manifold.hull([slab(S, a[0], a[1], a[2], z1), slab(S, b[0], b[1], b[2], z2 - EPS)]));
}
function U(S, list) { return S.k(M.Manifold.union(list.filter(Boolean))); }

function binFoot(S) {
  const a = [35.6, 35.6, 0.8], b = [37.2, 37.2, 1.6], e = [BIN_SIZE, BIN_SIZE, BIN_R];
  return U(S, [
    frustum(S, a, 0, b, 0.8),
    prism(S, b[0], b[1], b[2], 0.8 - EPS, 2.6 + EPS),
    frustum(S, b, 2.6, e, BASE_H),
  ]);
}

// Polygon helpers ------------------------------------------------------------
function area(poly) {
  let a = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x1, y1] = poly[i], [x2, y2] = poly[(i + 1) % poly.length];
    a += x1 * y2 - x2 * y1;
  }
  return a / 2;
}
function ccw(poly) { return area(poly) < 0 ? poly.slice().reverse() : poly; }
function inside(pt, poly) {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > pt[1]) !== (yj > pt[1]) && pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
}
// Even-odd fill of nested contours (glyphs with holes).
function evenOddCS(S, contours) {
  const items = contours
    .filter((c) => c.length >= 3 && Math.abs(area(c)) > 1e-6)
    .map((c) => ({ c: ccw(c), depth: 0 }));
  for (const it of items) {
    for (const other of items) if (other !== it && inside(it.c[0], other.c)) it.depth++;
  }
  items.sort((a, b) => a.depth - b.depth);
  let cs = null;
  for (const it of items) {
    const piece = S.k(new M.CrossSection([it.c]));
    if (!cs) { cs = piece; continue; }
    cs = S.k(it.depth % 2 === 0 ? cs.add(piece) : cs.subtract(piece));
  }
  return cs;
}

function textCS(S, str, maxW, maxH) {
  const contours = textContours(str);
  if (!contours.length) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const c of contours) for (const [x, y] of c) {
    minX = Math.min(minX, x); maxX = Math.max(maxX, x);
    minY = Math.min(minY, y); maxY = Math.max(maxY, y);
  }
  const bw = maxX - minX, bh = maxY - minY;
  const s = Math.min(maxW / bw, maxH / bh);
  const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
  const scaled = contours.map((c) => c.map(([x, y]) => [(x - cx) * s, (y - cy) * s]));
  return evenOddCS(S, scaled);
}

// Mesh export ----------------------------------------------------------------
function toMesh(man) {
  const m = man.getMesh();
  const n = m.vertProperties.length / m.numProp;
  const pos = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    pos[i * 3] = m.vertProperties[i * m.numProp];
    pos[i * 3 + 1] = m.vertProperties[i * m.numProp + 1];
    pos[i * 3 + 2] = m.vertProperties[i * m.numProp + 2];
  }
  return { pos, tri: new Uint32Array(m.triVerts) };
}

// Bins -----------------------------------------------------------------------
/**
 * bin: { w, d, h, lip, magnets, divX, divY, label, labelText,
 *        tool: { poly:[[x,y]...] mm centred, depth, clearance, notches, rotate } }
 * Returns { parts: [{ name, mesh, filament }], size:[x,y,z] } centred on x/y, z from 0.
 */
export function buildBin(bin) {
  const S = new Scope();
  try {
    const W = GRID * bin.w - 0.5, D = GRID * bin.d - 0.5, H = UNIT * bin.h;
    const top = bin.lip ? H + LIP_H : H;
    const inner = (d) => [W - 2 * d, D - 2 * d, Math.max(0.6, BIN_R - d)];

    const feet = [];
    for (let i = 0; i < bin.w; i++) for (let j = 0; j < bin.d; j++) {
      feet.push(S.k(binFoot(S).translate([(i - (bin.w - 1) / 2) * GRID, (j - (bin.d - 1) / 2) * GRID, 0])));
    }
    let body = U(S, [...feet, prism(S, W, D, BIN_R, BASE_H - EPS, top)]);

    // Cavity (or lip-only cavity for tool inserts).
    const cut = [];
    const hasTool = bin.tool && bin.tool.poly && bin.tool.poly.length > 2;
    const solidTop = hasTool ? H : null;
    if (bin.lip) {
      if (!hasTool) {
        const [a, b, r] = inner(WALL);
        if (H - 1.4 > FLOOR_Z) cut.push(prism(S, a, b, r, FLOOR_Z, H - 1.4 + EPS));
        cut.push(frustum(S, inner(WALL), H - 1.4, inner(2.6), H));
      }
      cut.push(frustum(S, inner(2.6), H - EPS, inner(0.7), H + 1.9));
      cut.push(prism(S, ...inner(0.7), H + 1.9 - EPS, H + 3.7 + EPS));
      cut.push(frustum(S, inner(0.7), H + 3.7, inner(0.25), H + LIP_H));
      cut.push(prism(S, ...inner(0.25), H + LIP_H - EPS, H + LIP_H + 1));
    } else if (!hasTool) {
      cut.push(prism(S, ...inner(WALL), FLOOR_Z, H + 1));
    }

    if (hasTool) {
      const t = bin.tool;
      let poly = t.poly;
      if (t.rotate) poly = poly.map(([x, y]) => [-y, x]);
      let cs = S.k(new M.CrossSection([ccw(poly)]));
      cs = S.k(cs.offset(t.clearance ?? 1, 'Round', 2, Q));
      const depth = Math.min(t.depth ?? 15, H - FLOOR_Z + 2);
      cut.push(prismCS(S, cs, solidTop - depth, solidTop + 6));
      if (t.notches) {
        const b = cs.bounds();
        const rad = 11;
        for (const y of [b.min[1], b.max[1]]) {
          const c = S.k(S.k(M.CrossSection.circle(rad, Q)).translate([(b.min[0] + b.max[0]) / 2, y]));
          cut.push(prismCS(S, c, solidTop - depth + 2, solidTop + 6));
        }
      }
    }

    if (bin.magnets) {
      for (let i = 0; i < bin.w; i++) for (let j = 0; j < bin.d; j++) {
        const cx = (i - (bin.w - 1) / 2) * GRID, cy = (j - (bin.d - 1) / 2) * GRID;
        for (const dx of [-13, 13]) for (const dy of [-13, 13]) {
          cut.push(S.k(S.k(M.Manifold.cylinder(2.4 + EPS, 3.25, 3.25, Q)).translate([cx + dx, cy + dy, -EPS])));
        }
      }
    }
    if (cut.length) body = S.k(body.subtract(U(S, cut)));

    // Bin interior limits for dividers and the label tab.
    const interiorTop = bin.lip ? H - 1.4 : H;
    const innerKeep = prism(S, ...inner(WALL - 0.2), FLOOR_Z - 0.5, interiorTop);

    if (!hasTool && (bin.divX > 0 || bin.divY > 0)) {
      const [iw, id] = inner(WALL);
      const divs = [];
      const divTop = bin.label ? interiorTop - 0.5 : interiorTop;
      for (let k = 1; k <= bin.divX; k++) {
        const x = -iw / 2 + (iw * k) / (bin.divX + 1);
        divs.push(S.k(S.k(M.Manifold.cube([WALL, D, divTop - FLOOR_Z + EPS], false)).translate([x - WALL / 2, -D / 2, FLOOR_Z - EPS])));
      }
      for (let k = 1; k <= bin.divY; k++) {
        const y = -id / 2 + (id * k) / (bin.divY + 1);
        divs.push(S.k(S.k(M.Manifold.cube([W, WALL, divTop - FLOOR_Z + EPS], false)).translate([-W / 2, y - WALL / 2, FLOOR_Z - EPS])));
      }
      body = U(S, [body, S.k(U(S, divs).intersect(innerKeep))]);
    }

    const parts = [];
    let labelMesh = null;
    if (bin.label && !hasTool) {
      const [iw, id] = inner(WALL);
      const y0 = id / 2 + 0.3, depthT = 13, thick = 1.2, zt = interiorTop;
      const x0 = -iw / 2, x1 = iw / 2;
      const pts = [];
      for (const x of [x0, x1]) {
        pts.push([x, y0, zt], [x, y0 - depthT, zt], [x, y0 - depthT, zt - thick], [x, y0, zt - thick - depthT]);
      }
      const tab = S.k(S.k(M.Manifold.hull(pts)).intersect(innerKeep));
      body = U(S, [body, tab]);
      const txt = (bin.labelText || '').trim();
      if (txt) {
        const tcs = textCS(S, txt, iw - 6, Math.min(8, depthT - 4));
        if (tcs) {
          const inset = 0.6;
          const solid = S.k(prismCS(S, tcs, zt - inset, zt).translate([0, y0 - depthT / 2, 0]));
          body = S.k(body.subtract(solid));
          labelMesh = toMesh(solid);
        }
      }
    }

    parts.push({ name: 'Bin', mesh: toMesh(body), filament: 1 });
    if (labelMesh) parts.push({ name: 'Label', mesh: labelMesh, filament: 2 });
    return { parts, size: [W, D, top] };
  } finally {
    S.free();
  }
}

// Baseplates -----------------------------------------------------------------
function plateCutter(S) {
  const a = [36.3, 36.3, 1.15], b = [37.7, 37.7, 1.85], e = [GRID, GRID, 4];
  return U(S, [
    prism(S, a[0], a[1], a[2], -1, EPS),
    frustum(S, a, 0, b, 0.7),
    prism(S, b[0], b[1], b[2], 0.7 - EPS, 2.5 + EPS),
    frustum(S, b, 2.5, e, PLATE_H),
    prism(S, GRID, GRID, 4, PLATE_H - EPS, PLATE_H + 1),
  ]);
}

/**
 * piece: { nx, ny, padL, padR, padF, padB, round:{bl,br,tl,tr} }
 * Returns a single-part object centred on x/y.
 */
export function buildPlate(piece) {
  const S = new Scope();
  try {
    const { nx, ny, padL, padR, padF, padB } = piece;
    const W = nx * GRID + padL + padR, D = ny * GRID + padF + padB;
    let outline = S.k(M.CrossSection.square([W, D], true));
    // Round only the corners that are true drawer corners, so split pieces butt flush.
    const R = 4;
    const corners = [
      ['bl', -W / 2, -D / 2, 1, 1], ['br', W / 2, -D / 2, -1, 1],
      ['tl', -W / 2, D / 2, 1, -1], ['tr', W / 2, D / 2, -1, -1],
    ];
    for (const [key, x, y, sx, sy] of corners) {
      if (!piece.round?.[key]) continue;
      const box = S.k(S.k(M.CrossSection.square([R, R], true)).translate([x + (sx * R) / 2, y + (sy * R) / 2]));
      const disc = S.k(S.k(M.CrossSection.circle(R, Q)).translate([x + sx * R, y + sy * R]));
      outline = S.k(outline.subtract(S.k(box.subtract(disc))));
    }
    let plate = prismCS(S, outline, 0, PLATE_H);
    const cutters = [];
    const ox = -W / 2 + padL + GRID / 2, oy = -D / 2 + padF + GRID / 2;
    for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) {
      cutters.push(S.k(plateCutter(S).translate([ox + i * GRID, oy + j * GRID, 0])));
    }
    plate = S.k(plate.subtract(U(S, cutters)));
    return { parts: [{ name: 'Baseplate', mesh: toMesh(plate), filament: 1 }], size: [W, D, PLATE_H] };
  } finally {
    S.free();
  }
}

export const PLATE_HEIGHT = PLATE_H;
