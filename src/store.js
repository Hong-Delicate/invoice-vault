'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { extractPdfText } = require('./pdf-text');
const { parseExtracted } = require('./parsers');
const { DATA_DIR, DEFAULT_ROOT } = require('./paths');

const CONFIG_FILE = path.join(DATA_DIR, 'config.json');
const INDEX_FILE = path.join(DATA_DIR, 'index.json');

/** 解析逻辑版本：改动解析器时 +1，重新扫描会自动重解析全部票据 */
const PARSE_VERSION = 3;

const BUSINESS_FIELDS = [
  'category', 'invoiceNumber', 'invoiceCode', 'issueDate',
  'buyerName', 'buyerTaxNo', 'sellerName', 'sellerTaxNo',
  'amountExTax', 'taxAmount', 'totalAmount', 'remark', 'items',
];

function ensureData() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJson(file, obj) {
  ensureData();
  fs.writeFileSync(file, JSON.stringify(obj, null, 2), 'utf8');
}

function loadConfig() {
  const cfg = readJson(CONFIG_FILE, {});
  return { root: cfg.root || DEFAULT_ROOT };
}

function saveConfig(cfg) {
  writeJson(CONFIG_FILE, cfg);
}

function loadIndex() {
  const idx = readJson(INDEX_FILE, {});
  return { version: 2, records: {}, ...idx };
}

let indexCache = null;
function index() {
  if (!indexCache) indexCache = loadIndex();
  return indexCache;
}

function saveIndex() {
  writeJson(INDEX_FILE, index());
}

function toPosix(p) {
  return p.split(path.sep).join('/');
}

function walkPdfs(dir, base, out = []) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (e.name.startsWith('.') || e.name === 'node_modules') continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      walkPdfs(full, base, out);
    } else if (/\.pdf$/i.test(e.name)) {
      out.push(toPosix(path.relative(base, full)));
    }
  }
  return out;
}

function hashOf(relPath) {
  return crypto.createHash('sha1').update(relPath).digest('hex').slice(0, 12);
}

function deriveProject(relPath) {
  const parts = relPath.split('/');
  return parts.length > 1 ? parts[0] : '未分类';
}

function fileSignature(abs) {
  const buf = fs.readFileSync(abs);
  return crypto.createHash('md5').update(buf).digest('hex');
}

async function parseFile(abs) {
  const buf = fs.readFileSync(abs);
  const extracted = await extractPdfText(buf);
  const parsed = parseExtracted(extracted);
  return { parsed, extracted };
}

/**
 * 重新解析单个文件：只覆盖 parsed，manual 里的用户修改永远保留。
 */
async function reparse(relPath) {
  const cfg = loadConfig();
  const abs = path.join(cfg.root, relPath);
  const rec = index().records[relPath] || {
    id: hashOf(relPath),
    relPath,
    manual: { tags: [], status: 'todo', note: '' },
    createdAt: new Date().toISOString(),
  };
  const { parsed, extracted } = await parseFile(abs);
  const st = fs.statSync(abs);
  rec.parsed = parsed;
  rec.rawText = extracted.text;
  rec.size = st.size;
  rec.mtime = st.mtimeMs;
  rec.hash = fileSignature(abs);
  rec.parseVersion = PARSE_VERSION;
  rec.updatedAt = new Date().toISOString();
  index().records[relPath] = rec;
  return rec;
}

async function scan() {
  const cfg = loadConfig();
  if (!fs.existsSync(cfg.root)) {
    return { ok: false, error: `目录不存在：${cfg.root}`, added: 0, updated: 0, removed: 0, total: 0 };
  }
  const files = walkPdfs(cfg.root, cfg.root);
  const seen = new Set(files);
  let added = 0;
  let updated = 0;
  let removed = 0;

  for (const rel of files) {
    const abs = path.join(cfg.root, rel);
    const rec = index().records[rel];
    let sig;
    try {
      sig = fileSignature(abs);
    } catch {
      continue;
    }
    if (!rec) {
      await reparse(rel);
      added++;
    } else if (rec.hash !== sig || rec.parseVersion !== PARSE_VERSION) {
      await reparse(rel);
      updated++;
    } else if (!rec.parsed) {
      await reparse(rel);
      updated++;
    }
  }

  for (const rel of Object.keys(index().records)) {
    if (!seen.has(rel)) {
      delete index().records[rel];
      removed++;
    }
  }

  saveIndex();
  return { ok: true, added, updated, removed, total: files.length };
}

function effectiveRecord(rec) {
  const manual = rec.manual || {};
  const overrides = manual.fields || {};
  const out = {
    id: rec.id,
    relPath: rec.relPath,
    fileName: rec.relPath.split('/').pop(),
    size: rec.size || 0,
    mtime: rec.mtime || 0,
    parsedAt: rec.updatedAt,
    createdAt: rec.createdAt,
    confidence: 0,
    warnings: [],
    isRed: false,
    items: [],
  };
  for (const f of BUSINESS_FIELDS) {
    out[f] = rec.parsed ? rec.parsed[f] : null;
    out.confidence = rec.parsed ? rec.parsed.confidence : 0;
    out.warnings = rec.parsed ? rec.parsed.warnings || [] : [];
    out.isRed = rec.parsed ? !!rec.parsed.isRed : false;
    out.kind = rec.parsed ? rec.parsed.kind : 'unknown';
    if (Object.prototype.hasOwnProperty.call(overrides, f)) out[f] = overrides[f];
  }
  out.project = manual.project || deriveProject(rec.relPath);
  out.tags = manual.tags || [];
  out.status = manual.status || 'todo';
  out.note = manual.note || '';
  out.edited = Object.keys(overrides);
  out.hasManualProject = !!manual.project;
  return out;
}

function allRecords() {
  const recs = Object.values(index().records).map(effectiveRecord);
  recs.sort((a, b) => (b.issueDate || '').localeCompare(a.issueDate || '') ||
    b.totalAmount - a.totalAmount);
  return recs;
}

function dupKey(r) {
  if (!r.invoiceNumber) return null;
  return `${r.invoiceCode || ''}|${r.invoiceNumber}`;
}

function markDuplicates(recs) {
  const map = new Map();
  for (const r of recs) {
    const k = dupKey(r);
    if (!k) continue;
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(r);
  }
  for (const [, group] of map) {
    if (group.length > 1) {
      const sorted = [...group].sort((a, b) =>
        String(a.createdAt || '').localeCompare(String(b.createdAt || '')) ||
        a.relPath.localeCompare(b.relPath));
      sorted.forEach((r, i) => {
        r.duplicate = i > 0;
        r.duplicateOf = i > 0 ? sorted[0].id : null;
        r.duplicateCount = group.length;
      });
    }
  }
  return recs;
}

function updateManual(id, patch) {
  const idx = index();
  const rec = Object.values(idx.records).find((r) => r.id === id);
  if (!rec) return null;
  rec.manual = rec.manual || { tags: [], status: 'todo', note: '' };
  const fields = ['category', 'invoiceNumber', 'invoiceCode', 'issueDate', 'buyerName',
    'sellerName', 'amountExTax', 'taxAmount', 'totalAmount', 'remark'];
  rec.manual.fields = rec.manual.fields || {};
  for (const [k, v] of Object.entries(patch)) {
    if (k === 'tags') rec.manual.tags = Array.isArray(v) ? v : [];
    else if (k === 'status') rec.manual.status = v;
    else if (k === 'note') rec.manual.note = v;
    else if (k === 'project') rec.manual.project = v;
    else if (k === 'items') {
      // 商品明细整表覆盖：只留认识的字段，去掉全空的空行
      const list = Array.isArray(v) ? v : [];
      const cleaned = list
        .map((it) => ({
          name: String(it && it.name != null ? it.name : '').trim(),
          cat: it && it.cat ? String(it.cat) : null,
          spec: String(it && it.spec != null ? it.spec : ''),
          qty: it && it.qty !== '' && it.qty != null && Number.isFinite(Number(it.qty)) ? Number(it.qty) : null,
          unit: it && it.unit ? String(it.unit) : '',
          amount: it && it.amount !== '' && it.amount != null && Number.isFinite(Number(it.amount)) ? Number(it.amount) : null,
          rate: it && it.rate !== '' && it.rate != null && Number.isFinite(Number(it.rate)) ? Number(it.rate) : null,
        }))
        .filter((it) => it.name || it.spec || it.amount != null);
      if (cleaned.length) rec.manual.fields.items = cleaned;
      else delete rec.manual.fields.items;
    }
    else if (fields.includes(k)) rec.manual.fields[k] = v;
  }
  rec.updatedAt = new Date().toISOString();
  // 改项目 = 文件跟着搬进那个项目文件夹，并顺手按规则改名
  if (Object.prototype.hasOwnProperty.call(patch, 'project')) {
    const target = cleanSegment(patch.project);
    if (target && target !== deriveProject(rec.relPath)) renameToPattern(rec, target);
  }
  saveIndex();
  return effectiveRecord(rec);
}

function findById(id) {
  return Object.values(index().records).find((r) => r.id === id) || null;
}

function absPathOf(id) {
  const cfg = loadConfig();
  const rec = findById(id);
  if (!rec) return null;
  return path.join(cfg.root, rec.relPath);
}

function uniquePath(dir, fileName) {
  const ext = path.extname(fileName);
  const stem = path.basename(fileName, ext);
  let candidate = path.join(dir, fileName);
  let i = 1;
  while (fs.existsSync(candidate)) {
    candidate = path.join(dir, `${stem}(${i})${ext}`);
    i++;
  }
  return candidate;
}

async function importFiles(files) {
  const cfg = loadConfig();
  const results = [];
  for (const f of files) {
    const project = (f.project || '未分类').replace(/[\\/:*?"<>|]/g, '');
    const dir = path.join(cfg.root, project);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const safeName = (f.name || 'invoice.pdf').replace(/[\\/:*?"<>|]/g, '_');
    const target = uniquePath(dir, safeName);
    fs.writeFileSync(target, f.buffer);
    const rel = toPosix(path.relative(cfg.root, target));
    const rec = await reparse(rel);
    // 解析完才知道金额，所以先落地成原名，再按规则改名
    const named = renameToPattern(rec, project);
    results.push({ ...effectiveRecord(rec), renameError: named.ok ? null : named.error });
  }
  saveIndex();
  return results;
}

/* ---------- 项目管理（项目 = 发票库下的一级文件夹） ---------- */

const ILLEGAL_NAME = /[\\/:*?"<>|]/;

function validProjectName(name) {
  const n = String(name == null ? '' : name).trim();
  if (!n) return '项目名不能为空';
  if (ILLEGAL_NAME.test(n)) return '项目名不能包含 \\ / : * ? " < > |';
  if (n === '.' || n === '..') return '项目名不合法';
  if (n.length > 40) return '项目名最多 40 个字符';
  return null;
}

function projectDirs() {
  const cfg = loadConfig();
  if (!fs.existsSync(cfg.root)) return [];
  try {
    return fs.readdirSync(cfg.root, { withFileTypes: true })
      .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
      .map((d) => d.name)
      .sort((a, b) => a.localeCompare(b, 'zh'));
  } catch {
    return [];
  }
}

function applyMapping(mapping) {
  const idx = index();
  const next = {};
  for (const [rel, rec] of Object.entries(idx.records)) {
    const newRel = mapping[rel] || rel;
    rec.relPath = newRel;
    rec.id = hashOf(newRel);
    next[newRel] = rec;
  }
  idx.records = next;
}

function hasAnyFile(dir) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return false;
  }
  for (const e of entries) {
    if (e.isDirectory()) {
      if (hasAnyFile(path.join(dir, e.name))) return true;
    } else {
      return true;
    }
  }
  return false;
}

function createProject(name) {
  const err = validProjectName(name);
  if (err) return { ok: false, error: err };
  const clean = String(name).trim();
  const cfg = loadConfig();
  const dir = path.join(cfg.root, clean);
  if (fs.existsSync(dir)) return { ok: false, error: '已存在同名项目' };
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch (e) {
    return { ok: false, error: e.message };
  }
  return { ok: true, name: clean };
}

function renameProject(from, to) {
  const err = validProjectName(to);
  if (err) return { ok: false, error: err };
  const clean = String(to).trim();
  if (clean === from) return { ok: true, name: clean, moved: 0 };

  const cfg = loadConfig();
  const src = path.join(cfg.root, from);
  const dst = path.join(cfg.root, clean);
  if (!fs.existsSync(src)) return { ok: false, error: '项目不存在' };
  if (fs.existsSync(dst)) return { ok: false, error: '已存在同名项目' };

  try {
    fs.renameSync(src, dst);
  } catch (e) {
    return { ok: false, error: '重命名失败：' + e.message };
  }

  const mapping = {};
  for (const rel of Object.keys(index().records)) {
    if (rel.startsWith(from + '/')) mapping[rel] = clean + rel.slice(from.length);
  }
  applyMapping(mapping);
  for (const rec of Object.values(index().records)) {
    if (rec.manual && rec.manual.project === from) rec.manual.project = clean;
  }
  // 项目改名后，文件名里的项目前缀也得跟上
  let renamed = 0;
  const affected = Object.values(index().records).filter((r) => deriveProject(r.relPath) === clean);
  for (const rec of affected) {
    const r = renameToPattern(rec, clean);
    if (r.ok && !r.unchanged) renamed++;
  }
  saveIndex();
  return { ok: true, name: clean, moved: Object.keys(mapping).length, renamed };
}

/**
 * 删除项目：发票文件全部移到「未分类」，绝不删除文件。
 * 文件夹只有在完全清空（连非 PDF 附件也没有）时才移除。
 */
function removeProject(name) {
  if (name === '未分类') return { ok: false, error: '「未分类」是默认项目，不能删除' };
  const cfg = loadConfig();
  const src = path.join(cfg.root, name);
  if (!fs.existsSync(src)) return { ok: false, error: '项目不存在' };

  const files = walkPdfs(src, cfg.root);
  const mapping = {};
  let moved = 0;

  for (const rel of files) {
    const absOld = path.join(cfg.root, rel);
    const tail = rel.slice(name.length);
    let absNew = path.join(cfg.root, '未分类' + tail);
    if (fs.existsSync(absNew)) absNew = uniquePath(path.dirname(absNew), path.basename(absNew));
    fs.mkdirSync(path.dirname(absNew), { recursive: true });
    try {
      fs.renameSync(absOld, absNew);
      mapping[rel] = toPosix(path.relative(cfg.root, absNew));
      moved++;
    } catch {
      /* 单个文件失败就留在原地，由 rescan 兜底 */
    }
  }

  applyMapping(mapping);
  for (const rec of Object.values(index().records)) {
    if (rec.manual && rec.manual.project === name) rec.manual.project = '未分类';
  }
  // 到了「未分类」，文件名前缀也跟着换
  for (const rec of Object.values(index().records)) {
    if (deriveProject(rec.relPath) === '未分类') renameToPattern(rec, '未分类');
  }
  saveIndex();

  let folderKept = false;
  if (hasAnyFile(src)) {
    folderKept = true;
  } else {
    try {
      fs.rmSync(src, { recursive: true, force: true });
    } catch {
      folderKept = true;
    }
  }
  return { ok: true, moved, folderKept };
}

/* ---------- 发票级操作（删除 / 移动） ---------- */

function pruneEmptyDirs(dir, stopAt) {
  let cur = dir;
  while (cur.startsWith(stopAt) && cur !== stopAt) {
    try {
      const left = fs.readdirSync(cur);
      if (left.length) break;
      fs.rmdirSync(cur);
    } catch {
      break;
    }
    cur = path.dirname(cur);
  }
}

/** 彻底删除：连文件一起删，不可恢复 */
function deleteRecords(ids) {
  const cfg = loadConfig();
  const idx = index();
  const list = Array.isArray(ids) ? ids : [];
  const failed = [];
  let deleted = 0;

  for (const id of list) {
    const rec = Object.values(idx.records).find((r) => r.id === id);
    if (!rec) continue;
    const abs = path.join(cfg.root, rec.relPath);
    try {
      if (fs.existsSync(abs)) fs.unlinkSync(abs);
      delete idx.records[rec.relPath];
      deleted++;
      pruneEmptyDirs(path.dirname(abs), cfg.root);
    } catch (e) {
      failed.push({ relPath: rec.relPath, error: e.message });
    }
  }
  saveIndex();
  return { ok: true, deleted, failed };
}

/** 批量移动：保持项目内的年月子目录结构 */
function moveRecords(ids, target) {
  const err = validProjectName(target);
  if (err) return { ok: false, error: err };
  const clean = String(target).trim();
  const cfg = loadConfig();
  const idx = index();
  const destRoot = path.join(cfg.root, clean);
  fs.mkdirSync(destRoot, { recursive: true });

  const mapping = {};
  const movedRecs = [];
  let moved = 0;

  for (const id of (Array.isArray(ids) ? ids : [])) {
    const rec = Object.values(idx.records).find((r) => r.id === id);
    if (!rec) continue;
    const segs = rec.relPath.split('/');
    const tail = segs.slice(1).join('/');
    let absNew = path.join(destRoot, tail || segs[segs.length - 1]);
    fs.mkdirSync(path.dirname(absNew), { recursive: true });
    if (fs.existsSync(absNew)) {
      absNew = uniquePath(path.dirname(absNew), path.basename(absNew));
    }
    const absOld = path.join(cfg.root, rec.relPath);
    try {
      fs.renameSync(absOld, absNew);
      mapping[rec.relPath] = toPosix(path.relative(cfg.root, absNew));
      movedRecs.push(rec);
      moved++;
      pruneEmptyDirs(path.dirname(absOld), cfg.root);
    } catch {
      /* 单个失败跳过 */
    }
  }

  applyMapping(mapping);
  for (const rec of movedRecs) {
    if (rec.manual) rec.manual.project = clean;
  }
  // 换了项目，文件名里的项目前缀和序号重新算
  let renamed = 0;
  for (const rec of movedRecs) {
    const r = renameToPattern(rec, clean);
    if (r.ok && !r.unchanged) renamed++;
  }
  saveIndex();
  return { ok: true, moved, target: clean, renamed };
}

/* ---------- 文件命名：项目名-序号-金额.pdf ---------- */

/** 形如「自由泳打腿装置-01-15.23.pdf」 */
const NAMED_FILE = /^(.*)-(\d{2,4})-(-?\d+\.\d{2})\.pdf$/i;

function cleanSegment(s) {
  return String(s == null ? '' : s).replace(/[\\/:*?"<>|]/g, '_').replace(/\s+/g, ' ').trim();
}

function amountPart(n) {
  const v = Number(n);
  return Number.isFinite(v) ? v.toFixed(2) : null;
}

function seqPart(n) {
  return String(n).padStart(2, '0');
}

/** 从文件名里取序号，取不到返回 0 */
function seqFromFileName(fileName) {
  const m = String(fileName || '').match(NAMED_FILE);
  return m ? Number(m[2]) : 0;
}

/** 记录真正归属的项目（人工指定优先，其次文件夹名） */
function projectOf(rec) {
  return cleanSegment((rec.manual && rec.manual.project) || deriveProject(rec.relPath)) || '未分类';
}

function usedSeqs(project, excludeRel) {
  const set = new Set();
  for (const rec of Object.values(index().records)) {
    if (excludeRel && rec.relPath === excludeRel) continue;
    if (projectOf(rec) !== project) continue;
    const s = seqFromFileName(rec.relPath.split('/').pop());
    if (s) set.add(s);
  }
  return set;
}

/** 取一个没被占用的序号与文件名（preferSeq 可用则沿用） */
function freeTarget(project, amount, preferSeq, excludeRel) {
  const cfg = loadConfig();
  const used = usedSeqs(project, excludeRel);
  const selfAbs = excludeRel ? path.join(cfg.root, excludeRel) : null;
  let seq = preferSeq > 0 ? preferSeq : Math.max(0, ...used) + 1;
  for (let guard = 0; guard < 2000; guard++) {
    if (!used.has(seq)) {
      const name = `${project}-${seqPart(seq)}-${amount}.pdf`;
      const abs = path.join(cfg.root, project, name);
      if (!fs.existsSync(abs) || abs === selfAbs) return { seq, name, rel: `${project}/${name}` };
    }
    seq++;
  }
  return null;
}

function rekeyRecord(rec, newRel) {
  const idx = index();
  if (rec.relPath === newRel) return;
  if (idx.records[rec.relPath] === rec) delete idx.records[rec.relPath];
  delete idx.records[newRel];
  rec.relPath = newRel;
  rec.id = hashOf(newRel);
  idx.records[newRel] = rec;
}

/**
 * 把单张发票改成「项目-序号-金额.pdf」。
 * forceProject 用于「改项目」场景：文件同时搬到该项目文件夹。
 */
function renameToPattern(rec, forceProject) {
  const cfg = loadConfig();
  const eff = effectiveRecord(rec);
  const project = cleanSegment(forceProject || projectOf(rec)) || '未分类';
  const amount = amountPart(eff.totalAmount);
  if (amount === null) return { ok: false, error: '没识别到价税合计，先补上金额再命名' };

  const curName = rec.relPath.split('/').pop();
  const curSeq = seqFromFileName(curName);
  // 只有已经在该项目文件夹里、且序号没被占用时才沿用旧序号
  const inPlace = deriveProject(rec.relPath) === project;
  const keepSeq = inPlace && curSeq && !usedSeqs(project, rec.relPath).has(curSeq) ? curSeq : 0;
  const target = freeTarget(project, amount, keepSeq, rec.relPath);
  if (!target) return { ok: false, error: '找不到可用的文件名' };
  if (target.rel === rec.relPath) {
    return { ok: true, unchanged: true, relPath: rec.relPath, fileName: curName };
  }

  const absOld = path.join(cfg.root, rec.relPath);
  const absNew = path.join(cfg.root, target.rel);
  if (!fs.existsSync(absOld)) return { ok: false, error: '源文件不存在' };
  try {
    fs.mkdirSync(path.dirname(absNew), { recursive: true });
    fs.renameSync(absOld, absNew);
  } catch (e) {
    return { ok: false, error: '重命名失败：' + e.message };
  }
  const oldRel = rec.relPath;
  rekeyRecord(rec, target.rel);
  saveIndex();
  return {
    ok: true, relPath: target.rel, fileName: target.name,
    seq: target.seq, from: oldRel, movedFolder: oldRel.split('/')[0] !== project,
  };
}

/**
 * 全库重命名标准化：项目内按开票日期升序编号 01、02…
 * dryRun 只返回计划，不动磁盘。
 */
function normalizeAll(opts = {}) {
  const cfg = loadConfig();
  if (!fs.existsSync(cfg.root)) return { ok: false, error: '发票库目录不存在' };

  const items = Object.values(index().records).map((rec) => ({ rec, eff: effectiveRecord(rec) }));
  const groups = new Map();
  for (const it of items) {
    const p = cleanSegment(it.eff.project || '未分类') || '未分类';
    if (!groups.has(p)) groups.set(p, []);
    groups.get(p).push(it);
  }

  const plan = [];
  const skipped = [];

  for (const [project, list] of groups) {
    list.sort((a, b) =>
      String(a.eff.issueDate || '').localeCompare(String(b.eff.issueDate || '')) ||
      String(a.eff.invoiceNumber || '').localeCompare(String(b.eff.invoiceNumber || '')) ||
      a.rec.relPath.localeCompare(b.rec.relPath));
    let seq = 0;
    for (const it of list) {
      const amount = amountPart(it.eff.totalAmount);
      if (amount === null) {
        skipped.push({ relPath: it.rec.relPath, reason: '未识别到价税合计' });
        continue;
      }
      seq += 1;
      const name = `${project}-${seqPart(seq)}-${amount}.pdf`;
      plan.push({
        rec: it.rec, from: it.rec.relPath, to: `${project}/${name}`,
        project, seq, movesFolder: deriveProject(it.rec.relPath) !== project,
      });
    }
  }

  const changes = plan.filter((p) => p.from !== p.to);

  if (opts.dryRun) {
    return {
      ok: true, dryRun: true,
      total: plan.length, changes: changes.length,
      same: plan.length - changes.length,
      movesFolder: changes.filter((p) => p.movesFolder).length,
      skipped,
      examples: changes.slice(0, 8).map((p) => ({ from: p.from, to: p.to })),
    };
  }

  // 两步走：先全部挪到临时名，避免 A→B 与 B→A 互撞；再落到目标名
  const stamp = Date.now();
  const failed = [];
  let n = 0;
  for (const p of changes) {
    const absOld = path.join(cfg.root, p.from);
    if (!fs.existsSync(absOld)) { p.error = '源文件不存在'; continue; }
    const tmp = path.join(path.dirname(absOld), `.renaming-${stamp}-${n++}.tmp`);
    try {
      fs.renameSync(absOld, tmp);
      p.tmp = tmp;
    } catch (e) {
      p.error = e.message;
    }
  }

  for (const p of changes) {
    if (!p.tmp) { failed.push({ from: p.from, error: p.error || '跳过' }); continue; }
    try {
      let absNew = path.join(cfg.root, p.to);
      fs.mkdirSync(path.dirname(absNew), { recursive: true });
      if (fs.existsSync(absNew)) absNew = uniquePath(path.dirname(absNew), path.basename(absNew));
      fs.renameSync(p.tmp, absNew);
      p.actual = toPosix(path.relative(cfg.root, absNew));
    } catch (e) {
      failed.push({ from: p.from, error: e.message });
      try { fs.renameSync(p.tmp, path.join(cfg.root, p.from)); } catch { /* 尽力还原 */ }
    }
  }

  const mapping = {};
  for (const p of changes) if (p.actual) mapping[p.from] = p.actual;
  applyMapping(mapping);
  saveIndex();

  const parents = new Set(changes.map((p) => path.dirname(path.join(cfg.root, p.from))));
  for (const d of parents) {
    if (path.dirname(d) === cfg.root && path.basename(d) === '未分类') continue;
    pruneEmptyDirs(d, cfg.root);
  }

  return {
    ok: true,
    total: plan.length,
    renamed: Object.keys(mapping).length,
    same: plan.length - changes.length,
    movesFolder: changes.filter((p) => p.movesFolder && p.actual).length,
    skipped, failed,
  };
}

/** 批量改报销状态（不改文件名，不动文件） */
const STATUSES = ['todo', 'submitted', 'done'];

function setStatusMany(ids, status) {
  if (!STATUSES.includes(status)) return { ok: false, error: '状态不合法' };
  const idx = index();
  const set = new Set(Array.isArray(ids) ? ids : []);
  let updated = 0;
  for (const rec of Object.values(idx.records)) {
    if (!set.has(rec.id)) continue;
    rec.manual = rec.manual || { tags: [], status: 'todo', note: '' };
    rec.manual.status = status;
    rec.updatedAt = new Date().toISOString();
    updated++;
  }
  saveIndex();
  return { ok: true, updated, status };
}

function csvEscape(v) {
  const s = v == null ? '' : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function exportCsv() {
  const rows = markDuplicates(allRecords());
  const head = ['开票日期', '票种', '发票号码', '发票代码', '销售方', '项目', '标签',
    '商品内容', '不含税金额', '税额', '价税合计', '状态', '备注', '文件名', '相对路径'];
  const lines = [head.join(',')];
  for (const r of rows) {
    lines.push([
      r.issueDate || '', r.category || '', r.invoiceNumber || '', r.invoiceCode || '',
      r.sellerName || '', r.project || '', (r.tags || []).join(' '),
      (r.items || []).map((i) => i.name).filter(Boolean).join(' | '),
      r.amountExTax ?? '', r.taxAmount ?? '', r.totalAmount ?? '',
      r.status === 'done' ? '已报销' : r.status === 'submitted' ? '已提交' : '未报销',
      r.note || '', r.fileName || '', r.relPath || '',
    ].map(csvEscape).join(','));
  }
  return '\ufeff' + lines.join('\r\n');
}

module.exports = {
  DEFAULT_ROOT, loadConfig, saveConfig, scan, allRecords, markDuplicates,
  updateManual, findById, absPathOf, importFiles, exportCsv, reparse, index,
  projectDirs, createProject, renameProject, removeProject,
  deleteRecords, moveRecords, normalizeAll, renameToPattern, setStatusMany,
};
