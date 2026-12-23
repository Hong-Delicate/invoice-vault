'use strict';

/**
 * 生成应用图标：深色圆角底 + 白色票据，输出多尺寸 PNG 打包成 .ico。
 * 不依赖任何图形库（zlib 是 Node 自带的）。
 */

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const OUT_ICO = path.join(__dirname, '..', 'assets', 'icon.ico');
const OUT_PNG = path.join(__dirname, '..', 'assets', 'icon.png');

const BG = [28, 27, 25];
const PAPER = [247, 246, 242];
const LINE = [201, 196, 184];
const ACCENT = [24, 95, 165];

const SS = 4; // 超采样倍数

function roundedRect(x, y, w, h, r) {
  return { x, y, w, h, r };
}

function inRoundRect(px, py, { x, y, w, h, r }) {
  const cx = Math.min(Math.max(px, x + r), x + w - r);
  const cy = Math.min(Math.max(py, y + r), y + h - r);
  if (px >= x && px <= x + w && py >= y && py <= y + h) {
    if ((px < x + r || px > x + w - r) && (py < y + r || py > y + h - r)) {
      return (px - cx) ** 2 + (py - cy) ** 2 <= r * r;
    }
    return true;
  }
  return false;
}

/** 采样点返回颜色（以 256 基准坐标） */
function colorAt(px, py) {
  const BG_RECT = roundedRect(8, 8, 240, 240, 54);
  if (!inRoundRect(px, py, BG_RECT)) return null;

  const PAPER_RECT = roundedRect(74, 50, 108, 156, 10);
  if (inRoundRect(px, py, PAPER_RECT)) {
    // 底部两个半圆撕口，做出「票」的形状
    for (const cx of [100, 156]) {
      if ((px - cx) ** 2 + (py - 206) ** 2 <= 121) return BG;
    }
    // 票面横线
    for (const ly of [96, 118, 140]) {
      if (px >= 96 && px <= 160 && py >= ly && py <= ly + 7) return LINE;
    }
    // 底部金额条
    if (px >= 96 && px <= 132 && py >= 164 && py <= 174) return ACCENT;
    return PAPER;
  }
  return BG;
}

function render(size) {
  const out = Buffer.alloc(size * size * 4);
  const scale = 256 / size;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let r = 0; let g = 0; let b = 0; let a = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const px = (x + (sx + 0.5) / SS) * scale;
          const py = (y + (sy + 0.5) / SS) * scale;
          const c = colorAt(px, py);
          if (c) { r += c[0]; g += c[1]; b += c[2]; a += 255; }
        }
      }
      const n = SS * SS;
      const i = (y * size + x) * 4;
      if (a === 0) { out[i] = 0; out[i + 1] = 0; out[i + 2] = 0; out[i + 3] = 0; continue; }
      const cov = a / (255 * n);
      out[i] = Math.round(r / (a / 255));
      out[i + 1] = Math.round(g / (a / 255));
      out[i + 2] = Math.round(b / (a / 255));
      out[i + 3] = Math.round(cov * 255);
    }
  }
  return out;
}

function crc32(buf) {
  let c = ~0;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

function encodePng(rgba, size) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  return Buffer.concat([
    sig,
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const SIZES = [16, 24, 32, 48, 64, 128, 256];
const pngs = SIZES.map((s) => ({ size: s, buf: encodePng(render(s), s) }));

// ICO 容器：每帧直接放 PNG（Vista 起支持）
const header = Buffer.alloc(6);
header.writeUInt16LE(0, 0);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(pngs.length, 4);

let offset = 6 + pngs.length * 16;
const entries = [];
for (const p of pngs) {
  const e = Buffer.alloc(16);
  e[0] = p.size >= 256 ? 0 : p.size;
  e[1] = p.size >= 256 ? 0 : p.size;
  e[2] = 0;
  e[3] = 0;
  e.writeUInt16LE(1, 4);
  e.writeUInt16LE(32, 6);
  e.writeUInt32BE(0, 8);
  e.writeUInt32LE(p.buf.length, 8);
  e.writeUInt32LE(offset, 12);
  entries.push(e);
  offset += p.buf.length;
}

fs.mkdirSync(path.dirname(OUT_ICO), { recursive: true });
fs.writeFileSync(OUT_ICO, Buffer.concat([header, ...entries, ...pngs.map((p) => p.buf)]));

const big = pngs.find((p) => p.size === 256);
fs.writeFileSync(OUT_PNG, big.buf);

console.log(`图标已生成：${OUT_ICO}（${SIZES.join('/')} 共 ${SIZES.length} 个尺寸）`);
