// Turns label text into flat polygon contours (font units, y up).
// Font: Roboto Bold (OFL-1.1) via @fontsource; parser: opentype.js (MIT).
import { parse } from 'opentype.js';
import fontUrl from '@fontsource/roboto/files/roboto-latin-700-normal.woff?url';

let font = null;

export async function initFont() {
  const buf = await (await fetch(fontUrl)).arrayBuffer();
  font = parse(buf);
}

export function textContours(str) {
  if (!font || !str) return [];
  // Lay glyphs out by hand: the font's contextual substitution tables trip opentype.js.
  const size = 10, scale = size / font.unitsPerEm;
  const commands = [];
  let x = 0;
  for (const ch of str) {
    const glyph = font.charToGlyph(ch);
    commands.push(...glyph.getPath(x, 0, size).commands);
    x += (glyph.advanceWidth || 0) * scale;
  }
  const path = { commands };
  const out = [];
  let cur = null, px = 0, py = 0;
  const push = (x, y) => { cur.push([x, -y]); px = x; py = y; };
  for (const c of path.commands) {
    switch (c.type) {
      case 'M':
        if (cur && cur.length > 2) out.push(cur);
        cur = [];
        push(c.x, c.y);
        break;
      case 'L':
        push(c.x, c.y);
        break;
      case 'Q': {
        const x0 = px, y0 = py;
        for (let i = 1; i <= 6; i++) {
          const t = i / 6, u = 1 - t;
          push(u * u * x0 + 2 * u * t * c.x1 + t * t * c.x, u * u * y0 + 2 * u * t * c.y1 + t * t * c.y);
        }
        break;
      }
      case 'C': {
        const x0 = px, y0 = py;
        for (let i = 1; i <= 8; i++) {
          const t = i / 8, u = 1 - t;
          push(
            u * u * u * x0 + 3 * u * u * t * c.x1 + 3 * u * t * t * c.x2 + t * t * t * c.x,
            u * u * u * y0 + 3 * u * u * t * c.y1 + 3 * u * t * t * c.y2 + t * t * t * c.y,
          );
        }
        break;
      }
      case 'Z':
        if (cur && cur.length > 2) out.push(cur);
        cur = null;
        break;
    }
  }
  if (cur && cur.length > 2) out.push(cur);
  // Drop a closing point that duplicates the first.
  return out.map((c) => {
    const [a, b] = [c[0], c[c.length - 1]];
    return Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-6 ? c.slice(0, -1) : c;
  });
}
