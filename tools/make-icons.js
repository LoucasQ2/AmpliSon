/* Génère les icônes PNG de l'extension (sans dépendance) : node tools/make-icons.js */
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const SIZES = [16, 32, 48, 128];
const SS = 4; // sur-échantillonnage pour des bords lisses

// CRC32 pour les blocs PNG
const CRC = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC[(c ^ b) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(w, h, rgba) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0;
    rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 6; // 8 bits, RGBA
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))
  ]);
}

// ---- Dessin dans un repère 100 × 100 ----
function inRoundedRect(x, y, r) {
  const cx = Math.min(Math.max(x, r), 100 - r), cy = Math.min(Math.max(y, r), 100 - r);
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
}
function inPolygon(x, y, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i], [xj, yj] = pts[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
const SPEAKER = [[17, 40], [31, 40], [49, 24], [49, 76], [31, 60], [17, 60]];
function inArc(x, y, radius, thick, span) {
  const dx = x - 49, dy = y - 50;
  const d = Math.hypot(dx, dy);
  if (Math.abs(d - radius) > thick / 2) return false;
  return Math.abs(Math.atan2(dy, dx)) <= span;
}
function lerp(a, b, t) { return a + (b - a) * t; }

function pixel(x, y) {
  // retourne [r, g, b, a] (0-255) pour un point du repère 100 × 100
  if (!inRoundedRect(x, y, 24)) return [0, 0, 0, 0];
  const t = Math.min(1, Math.max(0, (x + y) / 200));
  let col = [lerp(255, 168, t), lerp(66, 0, t), lerp(112, 38, t)]; // dégradé rouge GX
  const white = inPolygon(x, y, SPEAKER) || inArc(x, y, 18, 6.5, 0.78) || inArc(x, y, 31, 6.5, 0.74);
  if (white) col = [255, 255, 255];
  return [col[0], col[1], col[2], 255];
}

function render(size) {
  const buf = Buffer.alloc(size * size * 4);
  const n = size * SS;
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const x = ((px * SS + sx + 0.5) / n) * 100, y = ((py * SS + sy + 0.5) / n) * 100;
          const p = pixel(x, y);
          r += p[0] * p[3]; g += p[1] * p[3]; b += p[2] * p[3]; a += p[3];
        }
      }
      const o = (py * size + px) * 4;
      if (a > 0) { buf[o] = Math.round(r / a); buf[o + 1] = Math.round(g / a); buf[o + 2] = Math.round(b / a); }
      buf[o + 3] = Math.round(a / (SS * SS));
    }
  }
  return png(size, size, buf);
}

const outDir = path.join(__dirname, '..', 'icons');
fs.mkdirSync(outDir, { recursive: true });
for (const s of SIZES) {
  fs.writeFileSync(path.join(outDir, `icon-${s}.png`), render(s));
  console.log(`icons/icon-${s}.png`);
}
