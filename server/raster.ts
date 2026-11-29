// Turns F13's smooth vector art into grid-snapped pixel art.
// F13 draws flat vectors, not block-built pixel art, so each SVG is rendered large,
// trimmed, shrunk onto the 32-pixel grid, given hard edges and a one-pixel dark outline.
import { Resvg } from "@resvg/resvg-js";
import { deflateSync } from "node:zlib";

export interface Pixels {
  w: number;
  h: number;
  data: Uint8Array; // RGBA
}

const OUTLINE = [27, 22, 38];

export function renderSvg(svg: string, width: number): Pixels {
  const r = new Resvg(svg, { fitTo: { mode: "width", value: width }, font: { loadSystemFonts: true } }).render();
  return { w: r.width, h: r.height, data: new Uint8Array(r.pixels) };
}

function bbox(p: Pixels, alphaMin = 24) {
  let x0 = p.w, y0 = p.h, x1 = -1, y1 = -1;
  for (let y = 0; y < p.h; y++) {
    for (let x = 0; x < p.w; x++) {
      if (p.data[(y * p.w + x) * 4 + 3] > alphaMin) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  if (x1 < 0) return { x: 0, y: 0, w: p.w, h: p.h };
  return { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

// The size of a drawing once its empty margins are trimmed.
export function trimmedBox(svg: string): { w: number; h: number } {
  const b = bbox(renderSvg(svg, 512));
  return { w: b.w, h: b.h };
}

// Area-averaged resample of a source rectangle into a w by h image.
function resample(src: Pixels, sx: number, sy: number, sw: number, sh: number, w: number, h: number): Pixels {
  const out = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    const ya = Math.floor(sy + (y * sh) / h), yb = Math.max(ya + 1, Math.floor(sy + ((y + 1) * sh) / h));
    for (let x = 0; x < w; x++) {
      const xa = Math.floor(sx + (x * sw) / w), xb = Math.max(xa + 1, Math.floor(sx + ((x + 1) * sw) / w));
      let r = 0, g = 0, b = 0, a = 0, n = 0;
      for (let yy = ya; yy < yb; yy++) {
        if (yy < 0 || yy >= src.h) { n += xb - xa; continue; }
        for (let xx = xa; xx < xb; xx++) {
          n++;
          if (xx < 0 || xx >= src.w) continue;
          const i = (yy * src.w + xx) * 4, al = src.data[i + 3];
          r += src.data[i] * al; g += src.data[i + 1] * al; b += src.data[i + 2] * al; a += al;
        }
      }
      const o = (y * w + x) * 4;
      if (a > 0) { out[o] = r / a; out[o + 1] = g / a; out[o + 2] = b / a; }
      out[o + 3] = n ? a / n : 0;
    }
  }
  return { w, h, data: out };
}

// Fewer colour steps per channel: closer to a limited pixel-art palette.
function posterize(p: Pixels, levels = 20) {
  const step = 255 / (levels - 1);
  for (let i = 0; i < p.data.length; i += 4) {
    for (let c = 0; c < 3; c++) p.data[i + c] = Math.round(Math.round(p.data[i + c] / step) * step);
  }
}

// A ground tile: the middle of the drawing, shrunk to fill the whole tile, fully opaque.
export function tilePixels(svg: string, size: number): Pixels {
  const big = renderSvg(svg, size * 16);
  const b = bbox(big, 200);
  const inset = 0.12;
  const side = Math.floor(Math.min(b.w, b.h) * (1 - inset * 2));
  // A patch of the drawing a few tiles wide, so the texture is not blown up too far.
  const patch = Math.min(side, size * 6);
  const sx = b.x + Math.floor((b.w - patch) / 2), sy = b.y + Math.floor((b.h - patch) / 2);
  const out = resample(big, sx, sy, patch, patch, size, size);
  // Fill any see-through pixels with the tile's average colour.
  let r = 0, g = 0, bl = 0, n = 0;
  for (let i = 0; i < out.data.length; i += 4) {
    if (out.data[i + 3] > 128) { r += out.data[i]; g += out.data[i + 1]; bl += out.data[i + 2]; n++; }
  }
  const avg = n ? [r / n, g / n, bl / n] : [90, 140, 70];
  for (let i = 0; i < out.data.length; i += 4) {
    const a = out.data[i + 3] / 255;
    for (let c = 0; c < 3; c++) out.data[i + c] = out.data[i + c] * a + avg[c] * (1 - a);
    out.data[i + 3] = 255;
  }
  posterize(out, 24);
  return out;
}

// An object, character or portrait: trimmed, fitted inside w by h, sitting on the bottom edge.
export function spritePixels(svg: string, w: number, h: number, opts: { outline?: boolean; cover?: boolean } = {}): Pixels {
  const big = renderSvg(svg, Math.max(512, w * 10));
  const b = bbox(big);
  const pad = opts.outline === false ? 0 : 1;
  const iw = w - pad * 2, ih = h - pad * 2;
  const scale = opts.cover ? Math.max(iw / b.w, ih / b.h) : Math.min(iw / b.w, ih / b.h);
  const dw = Math.max(1, Math.min(iw, Math.round(b.w * scale))), dh = Math.max(1, Math.min(ih, Math.round(b.h * scale)));
  // When covering, crop the source around its top centre (keeps faces in portraits).
  const sw = Math.min(b.w, dw / scale), sh = Math.min(b.h, dh / scale);
  const small = resample(big, b.x + (b.w - sw) / 2, b.y, sw, sh, dw, dh);
  const out = new Uint8Array(w * h * 4);
  const ox = Math.floor((w - dw) / 2), oy = h - pad - dh;
  for (let y = 0; y < dh; y++) {
    for (let x = 0; x < dw; x++) {
      const s = (y * dw + x) * 4, o = ((y + oy) * w + x + ox) * 4;
      if (small.data[s + 3] >= 110) {
        out[o] = small.data[s]; out[o + 1] = small.data[s + 1]; out[o + 2] = small.data[s + 2]; out[o + 3] = 255;
      }
    }
  }
  const p: Pixels = { w, h, data: out };
  posterize(p, 24);
  if (opts.outline !== false) outline(p);
  return p;
}

// A portrait cut from a full-length character drawing: the head and shoulders, as a square.
// Saves F13 a second picture per character.
export function headPixels(svg: string, size: number): Pixels {
  const big = renderSvg(svg, 640);
  const b = bbox(big);
  const side = Math.max(8, Math.min(b.w, Math.round(b.h * 0.55)));
  const sx = b.x + (b.w - side) / 2;
  const pad = 1;
  const inner = size - pad * 2;
  const small = resample(big, sx, b.y, side, side, inner, inner);
  const out = new Uint8Array(size * size * 4);
  for (let y = 0; y < inner; y++) {
    for (let x = 0; x < inner; x++) {
      const s = (y * inner + x) * 4, o = ((y + pad) * size + x + pad) * 4;
      if (small.data[s + 3] >= 110) {
        out[o] = small.data[s]; out[o + 1] = small.data[s + 1]; out[o + 2] = small.data[s + 2]; out[o + 3] = 255;
      }
    }
  }
  const p: Pixels = { w: size, h: size, data: out };
  posterize(p, 24);
  outline(p);
  return p;
}

// ---------- story mode: smooth, high-resolution pictures ----------
// Classic mode snaps F13's art to a pixel grid (above). Story mode keeps it smooth: full
// colour, soft anti-aliased edges, no posterising and no pixel outline.

// An object or character: trimmed to its drawing and fitted inside maxW by maxH, keeping its shape.
export function smoothSprite(svg: string, maxW: number, maxH: number): Pixels {
  const big = renderSvg(svg, Math.max(768, maxW * 4));
  const b = bbox(big, 6);
  const scale = Math.min(maxW / b.w, maxH / b.h);
  const w = Math.max(1, Math.round(b.w * scale)), h = Math.max(1, Math.round(b.h * scale));
  return resample(big, b.x, b.y, b.w, b.h, w, h);
}

// A portrait cut from a full-length drawing: head and shoulders, as a smooth square.
export function smoothHead(svg: string, size: number): Pixels {
  const big = renderSvg(svg, 900);
  const b = bbox(big, 6);
  const side = Math.max(8, Math.min(b.w, Math.round(b.h * 0.42)));
  return resample(big, b.x + (b.w - side) / 2, b.y, side, side, size, size);
}

// A ground or wall texture that repeats without seams: the middle of the drawing, then
// cross-faded with a copy of itself shifted by half, so the edges match when tiled.
export function smoothTile(svg: string, size: number): Pixels {
  const big = renderSvg(svg, size * 6);
  const b = bbox(big, 200);
  const side = Math.floor(Math.min(b.w, b.h) * 0.8);
  const sx = b.x + Math.floor((b.w - side) / 2), sy = b.y + Math.floor((b.h - side) / 2);
  const src = resample(big, sx, sy, side, side, size, size);
  // Fill anything see-through with the average colour.
  let r = 0, g = 0, bl = 0, n = 0;
  for (let i = 0; i < src.data.length; i += 4) {
    if (src.data[i + 3] > 128) { r += src.data[i]; g += src.data[i + 1]; bl += src.data[i + 2]; n++; }
  }
  const avg = n ? [r / n, g / n, bl / n] : [120, 120, 120];
  for (let i = 0; i < src.data.length; i += 4) {
    const a = src.data[i + 3] / 255;
    for (let c = 0; c < 3; c++) src.data[i + c] = src.data[i + c] * a + avg[c] * (1 - a);
    src.data[i + 3] = 255;
  }
  const out = new Uint8Array(size * size * 4);
  const half = size / 2;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      // 1 in the middle, 0 at the edges: the edges come from the shifted copy, whose
      // edges are the original's middle, which is continuous across the wrap.
      const fx = 1 - Math.abs(x + 0.5 - half) / half, fy = 1 - Math.abs(y + 0.5 - half) / half;
      const m = Math.min(1, Math.min(fx, fy) * 2.2);
      const o = (y * size + x) * 4;
      const s = (((y + half) % size) * size + ((x + half) % size)) * 4;
      for (let c = 0; c < 3; c++) out[o + c] = src.data[o + c] * m + src.data[s + c] * (1 - m);
      out[o + 3] = 255;
    }
  }
  return { w: size, h: size, data: out };
}

// Thin gaps between F13's shapes show through as holes. Holes that cannot be reached
// from outside the sprite become dark lines, and the silhouette gets a dark edge.
function outline(p: Pixels) {
  const { w, h, data } = p;
  const solid = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && data[(y * w + x) * 4 + 3] > 0;
  const outside = new Uint8Array(w * h);
  const stack: number[] = [];
  const push = (x: number, y: number) => {
    if (x < 0 || y < 0 || x >= w || y >= h) return;
    const i = y * w + x;
    if (outside[i] || data[i * 4 + 3] > 0) return;
    outside[i] = 1;
    stack.push(i);
  };
  for (let x = 0; x < w; x++) { push(x, 0); push(x, h - 1); }
  for (let y = 0; y < h; y++) { push(0, y); push(w - 1, y); }
  while (stack.length) {
    const i = stack.pop()!, x = i % w, y = (i - x) / w;
    push(x + 1, y); push(x - 1, y); push(x, y + 1); push(x, y - 1);
  }
  const paint: number[] = [];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (data[i * 4 + 3] > 0) continue;
      if (!outside[i]) paint.push(i);
      else if (solid(x + 1, y) || solid(x - 1, y) || solid(x, y + 1) || solid(x, y - 1)) paint.push(i);
    }
  }
  for (const i of paint) {
    data[i * 4] = OUTLINE[0]; data[i * 4 + 1] = OUTLINE[1]; data[i * 4 + 2] = OUTLINE[2]; data[i * 4 + 3] = 255;
  }
}

// A second walking frame made from the standing one: the body dips a pixel and one leg lifts.
export function stepFrame(p: Pixels): Pixels {
  const { w, h, data } = p;
  const out = new Uint8Array(w * h * 4);
  const legs = Math.floor(h * 0.8);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let sy: number;
      if (y < legs) sy = y - 1; // body shifted down one pixel
      else sy = x < w / 2 ? y + 2 : y; // left leg lifted two pixels
      if (sy < 0 || sy >= h) continue;
      const s = (sy * w + x) * 4, o = (y * w + x) * 4;
      out[o] = data[s]; out[o + 1] = data[s + 1]; out[o + 2] = data[s + 2]; out[o + 3] = data[s + 3];
    }
  }
  return { w, h, data: out };
}

// ---------- PNG ----------

const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Uint8Array): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

export function encodePng(p: Pixels): Buffer {
  const head = Buffer.alloc(13);
  head.writeUInt32BE(p.w, 0);
  head.writeUInt32BE(p.h, 4);
  head[8] = 8; head[9] = 6; head[10] = 0; head[11] = 0; head[12] = 0;
  const raw = Buffer.alloc((p.w * 4 + 1) * p.h);
  for (let y = 0; y < p.h; y++) {
    raw[y * (p.w * 4 + 1)] = 0;
    Buffer.from(p.data.buffer, p.data.byteOffset + y * p.w * 4, p.w * 4).copy(raw, y * (p.w * 4 + 1) + 1);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", head),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", new Uint8Array(0)),
  ]);
}

export function svgToPng(svg: string, width: number): Buffer {
  return new Resvg(svg, { fitTo: { mode: "width", value: width }, font: { loadSystemFonts: true } }).render().asPng();
}
