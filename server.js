'use strict';

const express = require('express');
const fs = require('fs');
const path = require('path');
const { exec } = require('child_process');
const store = require('./src/store');
const assets = require('./src/assets');
const mail = require('./src/mail');
const xlsx = require('./src/xlsx');
const {
  ASSET_DIR, IS_PACKED, APP_DIR, CMAP_DIR, STANDARD_FONT_DIR,
} = require('./src/paths');

const app = express();
const PORT = Number(process.env.PORT) || 7788;

app.use(express.json({ limit: '2mb' }));

const PUBLIC_DIR = path.join(ASSET_DIR, 'public');

const MIME = {
  html: 'text/html; charset=utf-8',
  css: 'text/css; charset=utf-8',
  js: 'application/javascript; charset=utf-8',
  json: 'application/json; charset=utf-8',
  svg: 'image/svg+xml',
};

/**
 * 前端页面在打包时内联进了 exe，直接从内存返回，
 * 不再依赖 express.static 去读打包器虚构的文件路径。
 */
if (IS_PACKED && assets.hasEmbedded()) {
  app.get('/', (req, res) => res.type('html').send(assets.read('public/index.html')));
  app.get('/index.html', (req, res) => res.type('html').send(assets.read('public/index.html')));
  for (const rel of assets.list('public')) {
    if (rel === 'index.html') continue;
    const ext = rel.split('.').pop().toLowerCase();
    app.get(`/${rel}`, (req, res) => {
      const buf = assets.read(`public/${rel}`);
      if (!buf) return res.status(404).end();
      res.set('Content-Type', MIME[ext] || 'application/octet-stream').send(buf);
    });
  }
} else {
  // 界面文件（html/js/css）一律不缓存：升级后重新载入就能拿到新代码，
  // 不会被 Electron 的磁盘缓存留住旧版界面。
  app.use(express.static(PUBLIC_DIR, {
    etag: false,
    lastModified: false,
    setHeaders(res, filePath) {
      if (/\.(html|js|css)$/i.test(filePath)) res.setHeader('Cache-Control', 'no-store');
    },
  }));
}

// pdfjs 的中文字符依赖 CMap 数据，这些文件内联在 exe 里，启动时展开到磁盘
if (IS_PACKED && assets.hasEmbedded()) {
  const cm = assets.materialize('cmaps', CMAP_DIR);
  const sf = assets.materialize('standard_fonts', STANDARD_FONT_DIR);
  console.log(`  CMap 数据 ${cm.count} 个${cm.skipped ? '（已存在）' : ''}，字体 ${sf.count} 个${sf.skipped ? '（已存在）' : ''}`);
}

// 运行环境自检：打包成 exe 后资源是否就位，出问题时先看这里
app.get('/api/health', (req, res) => {
  const idx = path.join(PUBLIC_DIR, 'index.html');
  const list = (p) => {
    try { return fs.readdirSync(p).slice(0, 30); } catch (e) { return [`ERR ${e.code}`]; }
  };
  res.json({
    packed: IS_PACKED,
    appDir: APP_DIR,
    assetDir: ASSET_DIR,
    publicDir: PUBLIC_DIR,
    publicExists: fs.existsSync(PUBLIC_DIR),
    indexExists: fs.existsSync(idx),
    cmapDir: CMAP_DIR,
    cmapExists: fs.existsSync(CMAP_DIR),
    cmapCount: fs.existsSync(CMAP_DIR) ? fs.readdirSync(CMAP_DIR).length : 0,
    worker: Boolean(globalThis.pdfjsWorker),
    assetList: list(ASSET_DIR),
    snapshotList: list(path.dirname(ASSET_DIR)),
  });
});

app.get('/api/state', (req, res) => {
  const cfg = store.loadConfig();
  const records = store.markDuplicates(store.allRecords());
  const exists = fs.existsSync(cfg.root);
  res.json({
    root: cfg.root,
    rootExists: exists,
    projectDirs: exists ? store.projectDirs() : [],
    records,
    scannedAt: new Date().toISOString(),
  });
});

app.post('/api/projects', (req, res) => {
  res.json(store.createProject(req.body && req.body.name));
});

app.post('/api/projects/rename', (req, res) => {
  const { from, to } = req.body || {};
  if (!from) return res.status(400).json({ ok: false, error: '缺少原项目名' });
  res.json(store.renameProject(from, to));
});

app.post('/api/projects/delete', (req, res) => {
  const { name } = req.body || {};
  if (!name) return res.status(400).json({ ok: false, error: '缺少项目名' });
  res.json(store.removeProject(name));
});

app.post('/api/scan', async (req, res) => {
  try {
    const r = await store.scan();
    res.json(r);
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

app.patch('/api/record/:id', (req, res) => {
  const r = store.updateManual(req.params.id, req.body || {});
  if (!r) return res.status(404).json({ error: '记录不存在' });
  res.json(store.markDuplicates([r])[0]);
});

app.post('/api/records/delete', (req, res) => {
  const ids = (req.body && req.body.ids) || [];
  if (!ids.length) return res.status(400).json({ ok: false, error: '没有选中发票' });
  res.json(store.deleteRecords(ids));
});

app.post('/api/records/status', (req, res) => {
  const { ids, status } = req.body || {};
  if (!ids || !ids.length) return res.status(400).json({ ok: false, error: '没有选中发票' });
  res.json(store.setStatusMany(ids, status));
});

app.post('/api/records/move', (req, res) => {
  const { ids, project } = req.body || {};
  if (!ids || !ids.length) return res.status(400).json({ ok: false, error: '没有选中发票' });
  res.json(store.moveRecords(ids, project));
});

app.post('/api/normalize', (req, res) => {
  const { ids, dryRun } = req.body || {};
  if (Array.isArray(ids) && ids.length) {
    const out = [];
    for (const id of ids) {
      const rec = store.findById(id);
      if (!rec) { out.push({ ok: false, error: '记录不存在', id }); continue; }
      out.push(store.renameToPattern(rec));
    }
    const failed = out.filter((r) => !r.ok);
    return res.json({
      ok: true, total: out.length, renamed: out.filter((r) => r.ok && !r.unchanged).length,
      same: out.filter((r) => r.unchanged).length, skipped: [],
      failed: failed.map((r) => ({ error: r.error })),
      names: out.map((r) => r.fileName).filter(Boolean),
    });
  }
  try {
    res.json(store.normalizeAll({ dryRun: !!dryRun }));
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

app.post('/api/reveal-batch', (req, res) => {
  const ids = (req.body && req.body.ids) || [];
  const abs = ids.length ? store.absPathOf(ids[0]) : null;
  if (!abs || !fs.existsSync(abs)) return res.status(404).json({ error: '文件不存在' });
  reveal(abs, true);
  res.json({ ok: true });
});

app.get('/api/pdf/:id', (req, res) => {
  const abs = store.absPathOf(req.params.id);
  if (!abs || !fs.existsSync(abs)) return res.status(404).send('文件不存在');
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(path.basename(abs))}"`);
  fs.createReadStream(abs).pipe(res);
});

app.get('/api/raw/:id', (req, res) => {
  const rec = store.findById(req.params.id);
  if (!rec) return res.status(404).json({ error: '记录不存在' });
  res.json({ relPath: rec.relPath, rawText: rec.rawText || '', parsed: rec.parsed || null });
});

app.post('/api/import', express.raw({ type: '*/*', limit: '100mb' }), async (req, res) => {
  try {
    const name = decodeURIComponent(String(req.query.name || 'invoice.pdf'));
    const project = decodeURIComponent(String(req.query.project || '未分类'));
    if (!req.body || !req.body.length) return res.status(400).json({ error: '空文件' });
    const [rec] = await store.importFiles([{ name, project, buffer: req.body }]);
    res.json(rec);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/export.csv', (req, res) => {
  const csv = store.exportCsv();
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="invoices.csv"');
  res.send(csv);
});

/**
 * 一键导出 BOM（Excel）。
 * 一行 = 一个商品明细项，同一张发票有几项就占几行；没有明细的票据（行程单等）退化成一行。
 * 支持按当前左侧范围导出：project / status / q 三个参数，与前端筛选保持一致。
 */
const BOM_STATUS = { todo: '未报销', submitted: '已提交', done: '已报销' };

app.get('/api/export.xlsx', (req, res) => {
  try {
    const project = String(req.query.project || 'ALL');
    const status = String(req.query.status || 'ALL');
    const kw = String(req.query.q || '').trim().toLowerCase();

    let recs = store.markDuplicates(store.allRecords());
    if (project !== 'ALL') recs = recs.filter((r) => r.project === project);
    if (status !== 'ALL') recs = recs.filter((r) => r.status === status);
    if (kw) {
      recs = recs.filter((r) => [
        r.invoiceNumber, r.invoiceCode, r.sellerName, r.buyerName, r.project,
        r.note, r.remark, r.category, (r.items || []).map((i) => i.name).join(' '),
      ].join(' ').toLowerCase().includes(kw));
    }

    const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
    const r2 = (n) => (n == null ? null : Math.round(n * 100) / 100);
    const rows = [];
    let seq = 0;
    let sumInc = 0;

    for (const r of recs) {
      const kind = r.category || (r.kind === 'ride' ? '行程单' : '');
      const items = (r.items || []).filter((i) => i && (i.name != null || i.amount != null || i.qty != null));
      const total = num(r.totalAmount);

      // 商品/摘要：一张票一行。重名去重，项数多时只列前 3 个 + 「等 N 项」，避免单元格被撑爆
      const names = items.map((i) => String(i.name || '').trim()).filter(Boolean);
      const uniq = [...new Set(names)];
      let summary = '';
      if (uniq.length === 1) {
        summary = names.length > 1 ? `${uniq[0]} ×${names.length}` : uniq[0];
      } else if (uniq.length > 3) {
        summary = `${uniq.slice(0, 3).join('、')} 等 ${names.length} 项`;
      } else if (uniq.length > 1) {
        summary = uniq.join('、');
      } else {
        summary = r.remark || kind || '';
      }

      // 数量：只有单位统一（或都没单位）时才求和，否则留空，免得把「件」和「米」加在一起
      const qtys = items.map((i) => num(i.qty));
      const units = [...new Set(items.map((i) => String(i.unit || '').trim()))];
      const sameUnit = units.length === 1;
      let qty = null;
      let unit = '';
      if (items.length && sameUnit && qtys.every((q) => q != null)) {
        qty = r2(qtys.reduce((a, b) => a + b, 0));
        unit = units[0];
      }

      // 不含税金额与税额优先取发票上的值，缺了才用明细推算
      let exTax = num(r.amountExTax);
      if (exTax == null && items.length) {
        const s = items.reduce((a, i) => a + (num(i.amount) || 0), 0);
        if (s) exTax = r2(s);
      }
      let tax = num(r.taxAmount);
      if (tax == null && total != null && exTax != null) tax = r2(total - exTax);

      // 税率：所有明细一致才填，混合税率留空
      const rates = [...new Set(items.map((i) => num(i.rate)).filter((v) => v != null))];
      let rate = rates.length === 1 ? rates[0] : null;
      // 有些票没解析出税率，但税额在：用 税额/不含税 反推常见档位（1/3/5/6/9/10/13）
      if (rate == null && exTax && tax) {
        const p = (tax / exTax) * 100;
        const near = [1, 3, 5, 6, 9, 10, 13].find((v) => Math.abs(p - v) < 0.25);
        if (near) rate = near;
      }
      if (tax == null && exTax != null && rate != null) tax = r2(exTax * rate / 100);
      if (exTax == null && total != null) exTax = r2(total - (tax || 0));

      // 含税金额就是发票的价税合计，天然等于仪表盘的统计口径
      const inc = total != null ? total : (exTax != null ? r2(exTax + (tax || 0)) : null);
      sumInc += inc || 0;
      seq += 1;
      rows.push({ values: [
        seq,
        r.issueDate || '',
        kind,
        r.sellerName || '',
        summary,
        items.length || null,
        qty,
        unit,
        exTax,
        rate,
        tax,
        inc,
        r.invoiceNumber || '',
        r.buyerName || '',
        r.project || '未分类',
        BOM_STATUS[r.status] || '未报销',
        r.note || '',
      ] });
    }

    const total = r2(sumInc);
    if (rows.length) {
      // 合计行：金额落在「金额(含税)」列，其余列留空
      const cells = new Array(17).fill('');
      cells[0] = '合计';
      cells[4] = `${rows.length} 张`;
      cells[11] = total;
      rows.push({ bold: true, values: cells });
    } else {
      rows.push({ values: ['这个范围里没有票据', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', ''] });
    }

    const columns = [
      { title: '序号', width: 6, type: 'int' },
      { title: '开票日期', width: 12 },
      { title: '票种', width: 20 },
      { title: '销售方', width: 34 },
      { title: '商品/摘要', width: 46 },
      { title: '明细项数', width: 9, type: 'int' },
      { title: '数量', width: 7, type: 'int' },
      { title: '单位', width: 6 },
      { title: '金额(不含税)', width: 13, type: 'money' },
      { title: '税率(%)', width: 8, type: 'int' },
      { title: '税额', width: 10, type: 'money' },
      { title: '金额(含税)', width: 13, type: 'money' },
      { title: '发票号码', width: 22 },
      { title: '发票抬头', width: 16 },
      { title: '项目', width: 18 },
      { title: '报销状态', width: 9 },
      { title: '备注', width: 24 },
    ];

    const buf = xlsx.buildXlsx({ sheetName: '发票BOM', columns, rows });

    const d = new Date();
    const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
    const cnName = `发票BOM-${stamp}.xlsx`;
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition',
      `attachment; filename="BOM-${stamp}.xlsx"; filename*=UTF-8''${encodeURIComponent(cnName)}`);
    res.setHeader('Content-Length', buf.length);
    res.end(buf);
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

/* ---------- 邮箱导入 ---------- */

app.get('/api/mail/config', (req, res) => {
  res.json(mail.publicConfig());
});

app.post('/api/mail/config', (req, res) => {
  try {
    mail.saveConfig(req.body || {});
    res.json({ ok: true, ...mail.publicConfig() });
  } catch (e) {
    res.status(400).json({ ok: false, error: e.message });
  }
});

app.post('/api/mail/test', async (req, res) => {
  try {
    const body = req.body || {};
    // 允许用表单里还没保存的凭据直接测试
    const override = body.user ? { user: body.user, pass: body.pass, host: body.host, port: body.port } : null;
    const r = await mail.testConnection(override);
    res.json(r);
  } catch (e) {
    res.status(400).json({ ok: false, error: e.message });
  }
});

app.get('/api/mail/folders', async (req, res) => {
  try {
    res.json({ ok: true, folders: await mail.listFolders() });
  } catch (e) {
    res.status(400).json({ ok: false, error: e.message });
  }
});

app.post('/api/mail/scan', async (req, res) => {
  try {
    const { folder, days, max } = req.body || {};
    const r = await mail.scan({
      folder: folder || 'INBOX',
      days: Number(days) || 3,
      max: Number(max) || 120,
    });
    res.json({ ok: true, mails: r.mails, stats: r.stats });
  } catch (e) {
    res.status(400).json({ ok: false, error: e.message });
  }
});

app.post('/api/mail/import', async (req, res) => {
  const { project, mails: picked } = req.body || {};
  if (!picked || !picked.length) return res.status(400).json({ ok: false, error: '没有选中邮件' });
  try {
    const { files, errors } = await mail.fetchFiles(picked);
    if (!files.length) {
      const first = errors[0] && errors[0].reason;
      return res.status(400).json({
        ok: false,
        error: first
          ? `没拿到 PDF：${first}`
          : '这些邮件里没读到可用的 PDF，可能附件已被删除或链接已失效',
        errors,
      });
    }

    const records = [];
    const failed = [];
    for (const f of files) {
      try {
        const [rec] = await store.importFiles([{
          name: f.name, project: project || '未分类', buffer: f.buffer,
        }]);
        if (rec) records.push(rec);
      } catch (e) {
        failed.push({ name: f.name, error: e.message });
      }
    }
    mail.markSeen(picked);

    res.json({
      ok: true,
      imported: records.length,
      failed,
      errors,
      total: files.length,
      records,
    });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

function reveal(target, selectFile) {
  if (process.platform === 'win32') {
    exec(`explorer.exe ${selectFile ? '/select,' : ''}"${target}"`, () => {});
  } else if (process.platform === 'darwin') {
    exec(`open ${selectFile ? '-R' : ''} "${target}"`, () => {});
  } else {
    exec(`xdg-open "${selectFile ? path.dirname(target) : target}"`, () => {});
  }
}

app.post('/api/reveal/:id', (req, res) => {
  const abs = store.absPathOf(req.params.id);
  if (!abs) return res.status(404).json({ error: '记录不存在' });
  reveal(abs, true);
  res.json({ ok: true });
});

app.post('/api/reveal-root', (req, res) => {
  const cfg = store.loadConfig();
  if (!fs.existsSync(cfg.root)) return res.status(404).json({ error: '目录不存在' });
  reveal(cfg.root, false);
  res.json({ ok: true });
});

app.post('/api/config', (req, res) => {
  const root = String((req.body && req.body.root) || '').trim();
  if (!root) return res.status(400).json({ error: '目录不能为空' });
  if (!fs.existsSync(root)) return res.status(400).json({ error: '目录不存在' });
  const cfg = store.loadConfig();
  cfg.root = root;
  store.saveConfig(cfg);
  res.json({ ok: true, root });
});

const openBrowser = (url) => {
  const cmd = process.platform === 'win32'
    ? `start "" "${url}"`
    : process.platform === 'darwin' ? `open "${url}"` : `xdg-open "${url}"`;
  exec(cmd, () => {});
};

/**
 * 起服务。port 传 0 表示让系统分配一个空闲端口，
 * Electron 桌面版就用这种方式，避免和其他程序抢 7788。
 */
function startServer({ port = PORT, host = '127.0.0.1' } = {}) {
  const cfg = store.loadConfig();
  store.saveConfig(cfg);
  return new Promise((resolve, reject) => {
    const server = app.listen(port, host, () => {
      resolve({ server, port: server.address().port, root: cfg.root });
    });
    server.on('error', reject);
  });
}

function main() {
  startServer({ port: PORT })
    .then(({ port, root }) => {
      const url = `http://127.0.0.1:${port}`;
      console.log('\n  ┌──────────────────────────────────────────┐');
      console.log('│   票据库 · 本地发票管理                    │');
      console.log('└──────────────────────────────────────────┘');
      console.log(`\n  界面地址  →  ${url}`);
      console.log(`  发票目录  →  ${root}`);
      console.log(`  程序目录  →  ${APP_DIR}\n`);
      console.log('  关闭这个窗口即退出程序。\n');

      // 命令行模式下按需打开浏览器；桌面版由 Electron 自己开窗口
      if (IS_PACKED || process.env.OPEN_BROWSER === '1') openBrowser(url);
    })
    .catch((err) => {
      if (err.code === 'EADDRINUSE') {
        const url = `http://127.0.0.1:${PORT}`;
        console.log(`\n  端口 ${PORT} 已被占用，票据库应该已经在运行。`);
        console.log(`  直接为你打开已有的窗口：${url}\n`);
        if (IS_PACKED) openBrowser(url);
        // 稍等让浏览器有机会接手，再退出本实例
        setTimeout(() => process.exit(0), 1200);
        return;
      }
      console.error('启动失败：', err.message);
      process.exit(1);
    });
}

if (require.main === module) main();

module.exports = { app, startServer, PORT };
