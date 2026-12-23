'use strict';

const fs = require('fs');
const path = require('path');

/**
 * 内联资源：构建时把前端页面和 pdfjs 的数据文件塞进代码里，
 * 运行时按需展开到磁盘。这样 exe 不依赖任何外部目录，
 * 也不会受打包工具对路径映射的假设影响。
 */
let manifest = null;
try {
  // 构建产物；开发环境没有这个文件
  // eslint-disable-next-line global-require
  manifest = require('../build/assets.cjs');
} catch {
  manifest = null;
}

function hasEmbedded() {
  return Boolean(manifest);
}

/** 按相对名读取内联文件，没有则返回 null */
function read(rel) {
  if (!manifest) return null;
  const item = manifest[rel];
  if (!item) return null;
  return Buffer.from(item.d, item.enc === 'base64' ? 'base64' : 'utf8');
}

function list(prefix) {
  if (!manifest) return [];
  return Object.keys(manifest)
    .filter((k) => k === prefix || k.startsWith(prefix + '/'))
    .map((k) => k.slice(prefix.length + 1))
    .filter(Boolean);
}

/**
 * 把某个前缀下的内联资源展开到目标目录。
 * 用条目数量做幂等判断，避免每次启动都重写一遍文件。
 */
function materialize(prefix, targetDir) {
  const entries = list(prefix);
  if (!entries.length) return { ok: false, reason: 'no-assets', count: 0 };

  if (fs.existsSync(targetDir)) {
    try {
      const existing = fs.readdirSync(targetDir);
      if (existing.length === entries.length) {
        return { ok: true, skipped: true, count: existing.length };
      }
    } catch { /* 目录读不了就重建 */ }
  }

  fs.mkdirSync(targetDir, { recursive: true });
  let n = 0;
  for (const rel of entries) {
    const buf = read(`${prefix}/${rel}`);
    if (!buf) continue;
    const dest = path.join(targetDir, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, buf);
    n++;
  }
  return { ok: true, skipped: false, count: n };
}

module.exports = { hasEmbedded, read, list, materialize };
