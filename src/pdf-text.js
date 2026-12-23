'use strict';

const { CMAP_DIR, STANDARD_FONT_DIR } = require('./paths');

let libPromise = null;

/**
 * 预定义 CMap（UniGB-UCS2-H / GBK-EUC-H 等）的中文字符要靠 pdfjs 自带的
 * cmaps 数据文件才能解码，否则整份 PDF 的中文会被静默丢弃。
 * 哈啰、高德这类出行平台的行程单常用 STSong-Light 不嵌 ToUnicode，就是这个情况。
 */
function toUrlPath(dir) {
  return dir.replace(/\\/g, '/').replace(/\/+$/, '') + '/';
}

const CMAP_URL = toUrlPath(CMAP_DIR);
const STANDARD_FONT_URL = toUrlPath(STANDARD_FONT_DIR);

/**
 * pdfjs 默认用动态 import() 去加载 worker 模块。打包成 exe 后代码运行在受限的
 * 上下文里，动态 import 不可用，会报 "A dynamic import callback was not specified"。
 * pdfjs 自身留了一个出口：只要 globalThis.pdfjsWorker 存在，它就跳过动态加载
 * 直接复用这个模块。所以构建时把 worker 预编译成 CommonJS 挂到全局即可。
 */
try {
  // eslint-disable-next-line global-require
  const worker = require('../build/pdf-worker.cjs');
  if (worker && typeof worker.WorkerMessageHandler === 'function') {
    globalThis.pdfjsWorker = worker;
  }
} catch {
  // 开发环境没构建过 worker 时，pdfjs 会自己从 node_modules 加载
}

function loadPdfjs() {
  if (!libPromise) {
    libPromise = import('pdfjs-dist/legacy/build/pdf.mjs').then((m) => {
      const lib = m.getDocument ? m : m.default;
      if (!lib || typeof lib.getDocument !== 'function') {
        throw new Error('pdfjs 加载失败');
      }
      return lib;
    });
  }
  return libPromise;
}

const Y_TOLERANCE = 2.6;

/**
 * 把 pdf.js 的文字碎片按 Y 坐标聚成行，行内按 X 排序。
 * 发票版式的关键在于「同一行的标签和值必须拼在一起」。
 */
function groupLines(items) {
  const glyphs = [];
  for (const it of items) {
    const str = (it.str || '').replace(/\u00a0/g, ' ');
    if (!str.trim()) continue;
    const tr = it.transform || [1, 0, 0, 1, 0, 0];
    const x = tr[4];
    const y = tr[5];
    const h = Math.abs(tr[3]) || it.height || 10;
    glyphs.push({ str, x, y, h, w: it.width || 0 });
  }
  if (!glyphs.length) return [];

  glyphs.sort((a, b) => (b.y - a.y) || (a.x - b.x));

  const lines = [];
  let cur = null;
  for (const g of glyphs) {
    if (!cur) {
      cur = { y: g.y, h: g.h, parts: [g] };
      continue;
    }
    const tol = Math.max(Y_TOLERANCE, Math.min(cur.h, g.h) * 0.45);
    if (Math.abs(g.y - cur.y) <= tol) {
      cur.parts.push(g);
    } else {
      lines.push(cur);
      cur = { y: g.y, h: g.h, parts: [g] };
    }
  }
  if (cur) lines.push(cur);

  return {
    lines: lines
      .map((l) => {
        const parts = l.parts.sort((a, b) => a.x - b.x);
        let text = '';
        let prevEnd = null;
        for (const p of parts) {
          if (prevEnd !== null && p.x - prevEnd > Math.max(1.2, p.h * 0.22)) {
            text += ' ';
          }
          text += p.str;
          prevEnd = p.x + (p.w || 0);
        }
        return {
          y: Math.round(l.y * 10) / 10,
          x: Math.round(parts[0].x * 10) / 10,
          text: text.replace(/\s+/g, ' ').trim(),
        };
      })
      .filter((l) => l.text),
    segments: glyphs.map((g) => ({
      x: Math.round(g.x * 10) / 10,
      y: Math.round(g.y * 10) / 10,
      text: g.str.trim(),
    })).filter((s) => s.text),
  };
}

async function extractPdfText(buffer) {
  const pdfjs = await loadPdfjs();
  const task = pdfjs.getDocument({
    data: new Uint8Array(buffer),
    useSystemFonts: true,
    isEvalSupported: false,
    disableFontFace: true,
    useWorkerFetch: false,
    verbosity: 0,
    cMapUrl: CMAP_URL,
    cMapPacked: true,
    standardFontDataUrl: STANDARD_FONT_URL,
  });
  const doc = await task.promise;

  const pages = [];
  const segments = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const content = await page.getTextContent();
    const pageData = groupLines(content.items);
    pages.push(pageData.lines);
    segments.push(...pageData.segments);
    page.cleanup();
  }
  await task.destroy();

  const lines = [];
  pages.forEach((p, idx) => {
    if (idx > 0) lines.push({ y: 0, x: 0, text: `--- 第 ${idx + 1} 页 ---` });
    lines.push(...p);
  });

  return {
    pageCount: pages.length,
    lines,
    segments,
    text: lines.map((l) => l.text).join('\n'),
  };
}

module.exports = { extractPdfText };
