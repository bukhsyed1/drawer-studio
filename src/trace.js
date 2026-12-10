// Photo -> tool outline. Runs entirely in the browser (no server, no AI fees).
// Works best with a top-down photo of one tool on plain white paper, even light.

const MAX_DIM = 700;

export async function loadImage(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return imageToData(img);
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function imageToData(img) {
  const s = Math.min(1, MAX_DIM / Math.max(img.width, img.height));
  const w = Math.round(img.width * s), h = Math.round(img.height * s);
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d');
  g.drawImage(img, 0, 0, w, h);
  return g.getImageData(0, 0, w, h);
}

// A synthetic wrench photo, so the feature can be tried without a camera.
export function sampleToolImage() {
  const w = 640, h = 420;
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d');
  g.fillStyle = '#f4f2ee'; g.fillRect(0, 0, w, h);
  g.save();
  g.translate(w / 2, h / 2); g.rotate(-0.35);
  g.fillStyle = '#3a3d42';
  g.beginPath(); g.roundRect(-210, -18, 400, 36, 16); g.fill();
  g.beginPath(); g.arc(-215, 0, 52, 0, Math.PI * 2); g.fill();
  g.beginPath(); g.arc(205, 0, 44, 0, Math.PI * 2); g.fill();
  g.fillStyle = '#f4f2ee';
  g.beginPath(); g.moveTo(-290, -22); g.lineTo(-215, -16); g.lineTo(-215, 16); g.lineTo(-290, 22); g.fill();
  g.beginPath(); g.arc(205, 0, 22, 0, Math.PI * 2); g.fill();
  g.restore();
  // soft shadow-ish noise
  const d = g.getImageData(0, 0, w, h);
  for (let i = 0; i < d.data.length; i += 4) {
    const n = (Math.random() - 0.5) * 14;
    d.data[i] += n; d.data[i + 1] += n; d.data[i + 2] += n;
  }
  return d;
}

function grayscale(img) {
  const { data, width, height } = img;
  const g = new Uint8Array(width * height);
  for (let i = 0; i < g.length; i++) {
    g[i] = (data[i * 4] * 0.299 + data[i * 4 + 1] * 0.587 + data[i * 4 + 2] * 0.114) | 0;
  }
  return g;
}

function otsu(gray) {
  const hist = new Array(256).fill(0);
  for (const v of gray) hist[v]++;
  const total = gray.length;
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sumB = 0, wB = 0, best = 0, t = 127;
  for (let i = 0; i < 256; i++) {
    wB += hist[i];
    if (!wB) continue;
    const wF = total - wB;
    if (!wF) break;
    sumB += i * hist[i];
    const mB = sumB / wB, mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) ** 2;
    if (between > best) { best = between; t = i; }
  }
  return t;
}

// Largest dark blob, preferring blobs that don't touch the photo edge; holes filled.
function largestBlob(mask, w, h) {
  const label = new Int32Array(w * h).fill(-1);
  let best = null;
  const stack = [];
  for (let start = 0; start < mask.length; start++) {
    if (!mask[start] || label[start] !== -1) continue;
    const id = start;
    let count = 0, touches = false;
    stack.push(start); label[start] = id;
    while (stack.length) {
      const p = stack.pop();
      count++;
      const x = p % w, y = (p / w) | 0;
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1) touches = true;
      for (const q of [p - 1, p + 1, p - w, p + w]) {
        if (q < 0 || q >= mask.length) continue;
        if ((q === p - 1 && x === 0) || (q === p + 1 && x === w - 1)) continue;
        if (mask[q] && label[q] === -1) { label[q] = id; stack.push(q); }
      }
    }
    const score = count * (touches ? 0.25 : 1);
    if (!best || score > best.score) best = { id, count, score };
  }
  if (!best || best.count < mask.length * 0.003) return null;
  const blob = new Uint8Array(w * h);
  for (let i = 0; i < blob.length; i++) if (label[i] === best.id) blob[i] = 1;
  // Fill holes: flood the outside from the border; anything unreached is inside.
  const outside = new Uint8Array(w * h);
  for (let x = 0; x < w; x++) { stack.push(x, (h - 1) * w + x); }
  for (let y = 0; y < h; y++) { stack.push(y * w, y * w + w - 1); }
  while (stack.length) {
    const p = stack.pop();
    if (outside[p] || blob[p]) continue;
    outside[p] = 1;
    const x = p % w;
    if (x > 0) stack.push(p - 1);
    if (x < w - 1) stack.push(p + 1);
    if (p >= w) stack.push(p - w);
    if (p < w * (h - 1)) stack.push(p + w);
  }
  for (let i = 0; i < blob.length; i++) if (!outside[i]) blob[i] = 1;
  return blob;
}

// Moore-neighbour boundary trace -> polygon in pixel coordinates.
function traceBoundary(blob, w, h) {
  let start = -1;
  for (let i = 0; i < blob.length; i++) if (blob[i]) { start = i; break; }
  if (start < 0) return [];
  const at = (x, y) => x >= 0 && y >= 0 && x < w && y < h && blob[y * w + x] === 1;
  const dirs = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];
  const sx = start % w, sy = (start / w) | 0;
  let x = sx, y = sy, dir = 7;
  const pts = [];
  const limit = w * h * 2;
  for (let n = 0; n < limit; n++) {
    pts.push([x + 0.5, y + 0.5]);
    let found = false;
    for (let k = 0; k < 8; k++) {
      const d = (dir + 6 + k) % 8; // start looking back-left
      const nx = x + dirs[d][0], ny = y + dirs[d][1];
      if (at(nx, ny)) { x = nx; y = ny; dir = d; found = true; break; }
    }
    if (!found) break;
    if (x === sx && y === sy && pts.length > 2) break;
  }
  return pts;
}

function rdp(pts, eps) {
  if (pts.length < 3) return pts;
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const [ax, ay] = pts[a], [bx, by] = pts[b];
    const len = Math.hypot(bx - ax, by - ay) || 1;
    let maxD = 0, idx = -1;
    for (let i = a + 1; i < b; i++) {
      const d = Math.abs((by - ay) * pts[i][0] - (bx - ax) * pts[i][1] + bx * ay - by * ax) / len;
      if (d > maxD) { maxD = d; idx = i; }
    }
    if (maxD > eps && idx > 0) { keep[idx] = 1; stack.push([a, idx], [idx, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}

/**
 * Detects the tool. Returns { outlinePx, angle, mask info } for previewing,
 * plus polyMm(lengthMm) to scale it.
 */
export function traceTool(img, { threshold = null, invert = false } = {}) {
  const { width: w, height: h } = img;
  const gray = grayscale(img);
  const t = threshold ?? otsu(gray);
  const mask = new Uint8Array(w * h);
  for (let i = 0; i < gray.length; i++) mask[i] = invert ? gray[i] > t : gray[i] < t;
  const blob = largestBlob(mask, w, h);
  if (!blob) return { ok: false, threshold: t, message: 'No tool found. Try a plainer background or adjust the threshold.' };

  // Principal axis so the tool lies along the bin's length.
  let n = 0, mx = 0, my = 0;
  for (let i = 0; i < blob.length; i++) if (blob[i]) { n++; mx += i % w; my += (i / w) | 0; }
  mx /= n; my /= n;
  let sxx = 0, syy = 0, sxy = 0;
  for (let i = 0; i < blob.length; i++) if (blob[i]) {
    const dx = (i % w) - mx, dy = ((i / w) | 0) - my;
    sxx += dx * dx; syy += dy * dy; sxy += dx * dy;
  }
  const angle = 0.5 * Math.atan2(2 * sxy, sxx - syy);

  const outlinePx = rdp(traceBoundary(blob, w, h), 1.0);
  const ca = Math.cos(-angle), sa = Math.sin(-angle);
  // Rotate into the principal frame, flip y (image down -> model up).
  const rot = outlinePx.map(([x, y]) => {
    const dx = x - mx, dy = y - my;
    return [dx * ca - dy * sa, -(dx * sa + dy * ca)];
  });
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const [x, y] of rot) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y); }
  const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
  const longPx = Math.max(maxX - minX, maxY - minY);

  return {
    ok: true,
    threshold: t,
    outlinePx,
    angle,
    polyMm(lengthMm) {
      const s = lengthMm / longPx;
      return rot.map(([x, y]) => [+((x - cx) * s).toFixed(3), +((y - cy) * s).toFixed(3)]);
    },
  };
}
