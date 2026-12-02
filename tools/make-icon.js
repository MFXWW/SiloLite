'use strict';

/**
 * 生成应用图标 build/icon.ico（纯 Node，无第三方依赖）
 * 用法：node tools/make-icon.js
 */

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const OUT_DIR = path.join(__dirname, '..', 'build');
const SIZES = [16, 24, 32, 48, 64, 128, 256];
const SS = 3; // 超采样倍数（抗锯齿）

/* ---------- CRC / PNG ---------- */

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

function encodePNG(width, height, rgba) {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0;
    rgba.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/* ---------- 绘制 ---------- */

const lerp = (a, b, t) => a + (b - a) * t;
const C1 = [0x5b, 0x8c, 0xff]; // 蓝
const C2 = [0xa0, 0x5c, 0xff]; // 紫

function inRoundedRect(x, y, S, r) {
  const min = 0;
  const max = S;
  const rx = Math.min(Math.max(x, min + r), max - r);
  const ry = Math.min(Math.max(y, min + r), max - r);
  return (x - rx) ** 2 + (y - ry) ** 2 <= r * r;
}

function inDiamond(x, y, S) {
  const cx = S / 2;
  const cy = S / 2;
  const a = S * 0.29;
  return Math.abs(x - cx) / a + Math.abs(y - cy) / a <= 1;
}

function renderRGBA(S) {
  const W = S * SS;
  const buf = Buffer.alloc(W * W * 4);
  const radius = S * 0.225 * SS;
  for (let y = 0; y < W; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      const px = x + 0.5;
      const py = y + 0.5;
      if (!inRoundedRect(px, py, W, radius)) continue;

      const t = (px / W + py / W) / 2;
      let r = Math.round(lerp(C1[0], C2[0], t));
      let g = Math.round(lerp(C1[1], C2[1], t));
      let b = Math.round(lerp(C1[2], C2[2], t));

      if (inDiamond(px, py, W)) {
        r = 255;
        g = 255;
        b = 255;
      }
      buf[i] = r;
      buf[i + 1] = g;
      buf[i + 2] = b;
      buf[i + 3] = 255;
    }
  }

  // 下采样
  const out = Buffer.alloc(S * S * 4);
  const n = SS * SS;
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let dy = 0; dy < SS; dy++) {
        for (let dx = 0; dx < SS; dx++) {
          const i = ((y * SS + dy) * W + (x * SS + dx)) * 4;
          const al = buf[i + 3] / 255;
          r += buf[i] * al;
          g += buf[i + 1] * al;
          b += buf[i + 2] * al;
          a += buf[i + 3];
        }
      }
      const o = (y * S + x) * 4;
      const aa = a / n;
      const k = aa > 0 ? 255 / aa : 0;
      out[o] = Math.round((r / n) * k);
      out[o + 1] = Math.round((g / n) * k);
      out[o + 2] = Math.round((b / n) * k);
      out[o + 3] = Math.round(aa);
    }
  }
  return out;
}

/* ---------- ICO ---------- */

function buildIco(sizes) {
  const images = sizes.map((S) => ({ S, png: encodePNG(S, S, renderRGBA(S)) }));
  const header = Buffer.alloc(6 + 16 * images.length);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  images.forEach((img, i) => {
    const p = 6 + i * 16;
    header[p] = img.S >= 256 ? 0 : img.S;
    header[p + 1] = img.S >= 256 ? 0 : img.S;
    header[p + 2] = 0;
    header[p + 3] = 0;
    header.writeUInt16LE(1, p + 4);
    header.writeUInt16LE(32, p + 6);
    header.writeUInt32LE(img.png.length, p + 8);
    header.writeUInt32LE(offset, p + 12);
    offset += img.png.length;
  });
  return Buffer.concat([header, ...images.map((i) => i.png)]);
}

fs.mkdirSync(OUT_DIR, { recursive: true });
const ico = buildIco(SIZES);
fs.writeFileSync(path.join(OUT_DIR, 'icon.ico'), ico);
fs.writeFileSync(path.join(OUT_DIR, 'icon-256.png'), encodePNG(256, 256, renderRGBA(256)));
console.log('生成 build/icon.ico', ico.length, 'bytes');
