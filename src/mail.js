'use strict';

/**
 * 从邮箱里把发票 PDF 掏出来。
 *
 * 走标准 IMAP：不模拟登录网页、不需要浏览器，直接用邮箱提供的
 * 「授权码」连 imap.xxx.com:993，只读收件箱。
 *
 * 发票在邮件里有两种存在方式，两条路都得走：
 *   1. 直接带 PDF 附件（航司、部分商家）
 *   2. 正文里给一个「点击下载电子发票」的链接（淘宝/天猫/京东常见）
 *      —— 这种邮件本身一个附件都没有，只有一段 HTML
 *
 * 拿到 PDF 后统一走平常的导入流程（解析字段、按规则命名、查重）。
 * 凭据只存在 data/mail.json，不上传任何地方。
 */

const fs = require('fs');
const path = require('path');
const { DATA_DIR } = require('./paths');

const CFG_FILE = path.join(DATA_DIR, 'mail.json');
const SEEN_FILE = path.join(DATA_DIR, 'mail-seen.json');

/** 常见邮箱的服务器地址，用户不用自己查 */
const PRESETS = [
  { host: 'imap.qq.com', label: 'QQ 邮箱', hint: '设置 → 账号 → 开启 IMAP，生成授权码' },
  { host: 'imap.exmail.qq.com', label: '腾讯企业邮', hint: '设置 → 收发信设置 → 开启 IMAP' },
  { host: 'imap.163.com', label: '网易 163', hint: '设置 → POP3/SMTP/IMAP → 开启 IMAP' },
  { host: 'imap.126.com', label: '网易 126', hint: '设置 → POP3/SMTP/IMAP → 开启 IMAP' },
  { host: 'imap.aliyun.com', label: '阿里邮箱', hint: '设置 → 客户端设置 → 开启 IMAP' },
  { host: 'imap.gmail.com', label: 'Gmail', hint: '需开启两步验证并使用应用专用密码' },
  { host: 'outlook.office365.com', label: 'Outlook / Microsoft 365', hint: '需开启 IMAP 并使用应用密码' },
];

const MAX_ATTACHMENT = 40 * 1024 * 1024;
/** 一次扫描最多读多少封邮件的正文（读正文比只读结构慢一个量级） */
const MAX_BODIES = 30;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

function ensureDir() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
}

function loadConfig() {
  try {
    const cfg = JSON.parse(fs.readFileSync(CFG_FILE, 'utf8'));
    return {
      user: String(cfg.user || ''),
      pass: String(cfg.pass || ''),
      host: String(cfg.host || 'imap.qq.com'),
      port: Number(cfg.port) || 993,
    };
  } catch {
    return { user: '', pass: '', host: 'imap.qq.com', port: 993 };
  }
}

function publicConfig() {
  const cfg = loadConfig();
  return {
    configured: Boolean(cfg.user && cfg.pass),
    user: cfg.user,
    host: cfg.host,
    port: cfg.port,
    presets: PRESETS,
  };
}

function saveConfig(input) {
  const cfg = loadConfig();
  const next = {
    user: String((input && input.user) || cfg.user || '').trim(),
    pass: String((input && input.pass) || cfg.pass || '').trim(),
    host: String((input && input.host) || cfg.host || 'imap.qq.com').trim(),
    port: Number((input && input.port) || cfg.port) || 993,
  };
  if (!next.user) throw new Error('请填写邮箱地址');
  if (!next.pass) throw new Error('请填写授权码');
  if (!next.host) throw new Error('请填写 IMAP 服务器');
  ensureDir();
  fs.writeFileSync(CFG_FILE, JSON.stringify(next, null, 2), 'utf8');
  return publicConfig();
}

/* ---------- 已导入记录（按邮件 Message-ID 判重） ---------- */

function loadSeen() {
  try { return JSON.parse(fs.readFileSync(SEEN_FILE, 'utf8')) || {}; } catch { return {}; }
}

function saveSeen(obj) {
  ensureDir();
  fs.writeFileSync(SEEN_FILE, JSON.stringify(obj, null, 2), 'utf8');
}

function seenKey(mail) {
  return mail.messageId || `${mail.folder}:${mail.uid}`;
}

/* ---------- 连接 ---------- */

function friendlyError(err) {
  const raw = (err && (err.responseText || err.message)) || err || '';
  const msg = String(raw);
  if ((err && err.authenticationFailed)
    || /AUTHENTICATIONFAILED|LOGIN failed|Invalid credentials|login error|auth/i.test(msg)
    || /密码|授权码|登录/i.test(msg)) {
    return '登录被拒绝：请确认邮箱已开启 IMAP 服务，且填的是网页端生成的「授权码」而不是登录密码。QQ 邮箱在「设置 → 账号 → IMAP/SMTP 服务」里开通。';
  }
  if (/certificate|self.signed|CERT_/i.test(msg)) return '服务器证书校验失败，请检查 IMAP 服务器地址是否正确';
  if (/ENOTFOUND|EAI_AGAIN|getaddrinfo/i.test(msg)) return '找不到邮件服务器，请检查网络或服务器地址';
  if (/ETIMEDOUT|ECONNRESET|ECONNREFUSED|timeout/i.test(msg)) return '连接邮箱超时，请检查网络后重试';
  return msg && msg !== 'Command failed' ? msg : '连接失败，请检查邮箱地址、授权码和服务器设置';
}

async function withClient(fn, override) {
  const cfg = { ...loadConfig(), ...(override || {}) };
  if (!cfg.user || !cfg.pass) throw new Error('还没有配置邮箱');

  // eslint-disable-next-line global-require
  const { ImapFlow } = require('imapflow');

  const client = new ImapFlow({
    host: cfg.host,
    port: cfg.port || 993,
    secure: true,
    auth: { user: cfg.user, pass: cfg.pass },
    logger: false,
    // QQ / 网易都要求客户端标识，缺了会被判成不安全登录
    clientInfo: { name: '票据库', version: '1.3.0', vendor: 'invoice-vault' },
    socketTimeout: 60000,
  });

  try {
    await client.connect();
  } catch (e) {
    throw new Error(friendlyError(e));
  }
  try {
    return await fn(client);
  } finally {
    try { await client.logout(); } catch { /* 已断开 */ }
  }
}

async function testConnection(override) {
  return withClient(async (client) => {
    const boxes = await client.list();
    return {
      ok: true,
      user: loadConfig().user,
      folders: boxes
        .filter((b) => !b.flags || !b.flags.has('\\Noselect'))
        .map((b) => ({ path: b.path, name: b.name, special: b.specialUse || '' })),
    };
  }, override);
}

async function listFolders() {
  return withClient(async (client) => {
    const boxes = await client.list();
    return boxes
      .filter((b) => !b.flags || !b.flags.has('\\Noselect'))
      .map((b) => ({ path: b.path, name: b.name, special: b.specialUse || '' }));
  });
}

/* ---------- 找附件 ---------- */

/**
 * 递归翻邮件结构，挑出所有附件（正文 text/* 不算）。
 * 发票的 PDF 有时是 attachment，有时是 inline，两种都收。
 */
function collectAttachments(node, acc) {
  if (!node) return acc;
  const type = String(node.type || '').toLowerCase();
  const name = (node.dispositionParameters && node.dispositionParameters.filename)
    || (node.parameters && node.parameters.name)
    || '';
  const looksLikeFile = Boolean(name)
    || (node.disposition && /attachment/i.test(node.disposition))
    || type === 'application/pdf';
  if (looksLikeFile && node.part && !type.startsWith('text/')) {
    acc.push({
      part: node.part,
      filename: name || `未命名-${node.part}`,
      size: Number(node.size) || 0,
      isPdf: type === 'application/pdf' || /\.pdf$/i.test(name),
    });
  }
  for (const child of node.childNodes || []) collectAttachments(child, acc);
  return acc;
}

/** 正文所在的分段：单段邮件的顶层没有 part 编号，IMAP 里用 "1" 取 */
function collectTextParts(node, acc = []) {
  if (!node) return acc;
  if (/^text(\/|$)/i.test(node.type || '')) {
    acc.push({ part: node.part || '1', type: String(node.type).toLowerCase() });
  }
  for (const c of node.childNodes || []) collectTextParts(c, acc);
  return acc;
}

/* ---------- 正文里的下载链接 ---------- */

/** 标题/发件人像发票，才值得去读正文。读正文比只读结构慢得多 */
const TEXT_HINT = /发票|电子票|开票|票据|行程单|报销|invoice|receipt/i;
/** 这些地址肯定不是发票下载 */
const LINK_DENY = /unsubscribe|退订|amo[s]?\.alicdn|img\.alicdn|\.(png|jpe?g|gif|webp|svg|css|js|ico)(\?|$)/i;
/** 文案或地址里出现这些词，才算发票下载候选 */
const LINK_HINT = /下载|电子发票|发票|开票|票据|invoice|download|pdf|receipt/i;

function decodeEntities(s) {
  return String(s || '')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, ' ');
}

function htmlToText(html) {
  return decodeEntities(String(html || '')
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' '))
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/\s*\n\s*/g, '\n')
    .trim();
}

function pickLinks(body, isHtml) {
  const found = new Map();
  const add = (url, label) => {
    const u = decodeEntities(String(url || '')).trim();
    if (!/^https?:\/\//i.test(u)) return;
    if (LINK_DENY.test(u)) return;
    const text = String(label || '').trim().slice(0, 30);
    if (!LINK_HINT.test(`${u} ${text}`)) return;
    if (!found.has(u)) found.set(u, { url: u, label: text || '下载链接' });
  };

  const src = String(body || '');
  if (isHtml) {
    const re = /<a\b[^>]*?href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
    let m;
    while ((m = re.exec(src))) add(m[1], htmlToText(m[2]));
  }
  // 有些邮件把地址直接写成文字
  for (const u of src.match(/https?:\/\/[^\s"'<>]+/g) || []) add(u, '');
  return [...found.values()].slice(0, 5);
}

/**
 * 从正文里认出发票要素，列表上直接能看到金额。
 *
 * 淘宝这类邮件把「发票金额」这些标签印在背景图里，HTML 里只剩一串值，
 * 所以先按标签取，取不到再按值本身的特征兜底：20 位发票号码、
 * 唯一的两位小数金额。金额拿不准时宁可留空，别显示错的。
 */
function guessMeta(text) {
  const t = String(text || '');

  const labeled = {
    amount: (t.match(/发票金额[：:\s]*[¥￥]?\s*([0-9]+(?:\.[0-9]{1,2})?)/) || [])[1] || '',
    invoiceNo: (t.match(/发票号码[：:\s]*([0-9]{8,})/) || [])[1] || '',
    invoiceDate: (t.match(/开票(?:日期|时间)[：:\s]*([0-9]{4}[-/.][0-9]{1,2}[-/.][0-9]{1,2})/) || [])[1] || '',
  };

  const invoiceNo = labeled.invoiceNo || (t.match(/(?:^|\D)(\d{20})(?:\D|$)/) || [])[1] || '';
  const invoiceDate = labeled.invoiceDate || (t.match(/(?:^|\D)(20\d{2}[-/.]\d{1,2}[-/.]\d{1,2})(?:\D|$)/) || [])[1] || '';

  let amount = labeled.amount;
  if (!amount) {
    // 排除掉日期里的数字，只留「X.XX」这种金额写法
    const tokens = [...new Set((t.match(/(?:^|[^\d.])(\d{1,7}\.\d{2})(?![\d.])/g) || [])
      .map((x) => (x.match(/(\d{1,7}\.\d{2})/) || [])[1])
      .filter(Boolean))];
    if (tokens.length === 1) [amount] = tokens;
  }

  return { amount: amount || '', invoiceNo, invoiceDate };
}

/* ---------- 下载 ---------- */

function streamToBuffer(stream) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    stream.on('data', (c) => chunks.push(c));
    stream.on('end', () => resolve(Buffer.concat(chunks)));
    stream.on('error', reject);
  });
}

/** Content-Disposition 里的文件名，淘宝给的值前面还带个冒号 */
function nameFromDisposition(cd) {
  if (!cd) return '';
  let name = '';
  const star = /filename\*\s*=\s*([^;]+)/i.exec(cd);
  if (star) {
    const v = star[1].trim().replace(/^["']|["']$/g, '');
    const m = /^[^']*'[^']*'(.+)$/.exec(v);
    try { name = m ? decodeURIComponent(m[1]) : decodeURIComponent(v); } catch { name = v; }
  } else {
    const m = /filename\s*=\s*("([^"]*)"|[^;]+)/i.exec(cd);
    if (m) name = (m[2] !== undefined ? m[2] : m[1] || '').trim().replace(/^["']|["']$/g, '');
  }
  return name.replace(/^[:：]\s*/, '');
}

/**
 * 顺着「点击下载电子发票」的链接把 PDF 拿回来。
 * 淘宝给的是个带 token 的接口地址，直接 GET 就返回 PDF；
 * 个别商家会先跳一层网页，所以允许再跟一跳。
 */
async function fetchPdfFromLink(url, depth = 0) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 30000);
  let res;
  let buf;
  try {
    res = await fetch(url, {
      redirect: 'follow',
      signal: ctrl.signal,
      headers: { 'User-Agent': UA, Accept: '*/*,application/pdf' },
    });
    buf = Buffer.from(await res.arrayBuffer());
  } catch (e) {
    throw new Error(e.name === 'AbortError' ? '下载超时（30 秒）' : `打不开链接：${e.message}`);
  } finally {
    clearTimeout(timer);
  }

  if (buf.length > MAX_ATTACHMENT) throw new Error('文件太大，超过 40MB');

  if (buf.slice(0, 5).toString('latin1') === '%PDF-') {
    return {
      name: nameFromDisposition(res.headers.get('content-disposition')) || `邮件发票-${Date.now()}.pdf`,
      buffer: buf,
    };
  }

  if (res.status >= 400) throw new Error(`链接返回 ${res.status}，可能已失效`);

  const ct = String(res.headers.get('content-type') || '').toLowerCase();
  const text = buf.toString('utf8');

  // 接口型地址失败时会返回 JSON
  if (ct.includes('json') || /^\s*[{[]/.test(text)) {
    let msg = '';
    try {
      const j = JSON.parse(text);
      msg = j.message || j.msg || j.error || j.errMsg || '';
    } catch { /* 不是合法 JSON */ }
    if (/IllegalBlockSize|decrypt|token/i.test(msg)) {
      throw new Error('下载链接已失效（令牌解不开），请在邮箱里重新打开这封邮件再试');
    }
    throw new Error(msg ? `发票服务返回：${String(msg).slice(0, 60)}` : '发票服务返回了错误');
  }

  // 先跳一层网页，里面再有真正的 PDF 地址
  if (depth < 1 && /html|xml/i.test(ct)) {
    const nested = pickLinks(text, true).filter((l) => l.url !== url);
    for (const n of nested) {
      try { return await fetchPdfFromLink(n.url, depth + 1); } catch { /* 试下一个 */ }
    }
    throw new Error('链接打开的是网页，里面没有直接的 PDF 地址');
  }

  throw new Error('链接返回的不是 PDF');
}

/* ---------- 扫描 ---------- */

/**
 * 扫描最近的邮件，返回「能拿到发票」的那些：
 * 带 PDF 附件的，以及正文里有下载链接的。
 */
async function scan({ folder = 'INBOX', days = 60, max = 120 } = {}) {
  const seen = loadSeen();
  const stats = {
    scanned: 0, pdfMails: 0, linkMails: 0, pdfFiles: 0, links: 0,
    otherFiles: 0, bodiesRead: 0, bodiesSkipped: 0,
  };

  const mails = await withClient(async (client) => {
    const lock = await client.getMailboxLock(folder);
    try {
      const since = new Date(Date.now() - Math.max(1, days) * 86400000);
      let uids = await client.search({ since }, { uid: true });
      if (!uids || !uids.length) return [];
      uids = uids.slice(-max);

      // 第一步：只读信封和结构，把可能带发票的邮件挑出来。
      // 注意必须等这一轮 fetch 流走完再发下载命令，边遍历边下载会互相卡住。
      const raw = [];
      const range = uids.join(',');
      for await (const msg of client.fetch(range, {
        uid: true, envelope: true, bodyStructure: true, internalDate: true,
      }, { uid: true })) {
        stats.scanned++;
        const env = msg.envelope || {};
        const from = (env.from || []).map((a) => a.name || a.address).filter(Boolean).join(', ');
        const subject = env.subject || '（无主题）';
        const all = collectAttachments(msg.bodyStructure, []);
        const pdfs = all.filter((a) => a.isPdf).map(({ part, filename, size }) => ({ part, filename, size }));
        stats.otherFiles += all.length - pdfs.length;

        raw.push({
          uid: msg.uid,
          subject,
          from,
          messageId: env.messageId || '',
          date: new Date(env.date || msg.internalDate || new Date()).toISOString(),
          attachments: pdfs,
          bodyStructure: msg.bodyStructure,
        });
      }

      // 第二步：没有 PDF 附件的，去正文里找「下载电子发票」按钮。
      // 正文比结构大得多，所以只挑标题/发件人像发票的，且限量。
      for (const r of raw) {
        if (r.attachments.length) continue;
        if (!TEXT_HINT.test(`${r.subject} ${r.from}`)) continue;
        if (stats.bodiesRead >= MAX_BODIES) { stats.bodiesSkipped++; continue; }
        const parts = collectTextParts(r.bodyStructure);
        const pick = parts.find((p) => p.type.includes('html')) || parts.find((p) => p.type.includes('plain'));
        if (!pick) continue;
        stats.bodiesRead++;
        let links = [];
        let meta = {};
        try {
          const { content } = await client.download(String(r.uid), pick.part, { uid: true });
          const body = (await streamToBuffer(content)).toString('utf8');
          const isHtml = pick.type.includes('html');
          links = pickLinks(body, isHtml);
          meta = guessMeta(isHtml ? htmlToText(body) : body);
        } catch { /* 单封读正文失败就跳过 */ }
        r.links = links;
        r.meta = meta;
      }

      const out = [];
      for (const r of raw) {
        const links = r.links || [];
        if (!r.attachments.length && !links.length) continue;
        out.push({
          uid: r.uid,
          folder,
          messageId: r.messageId,
          subject: r.subject,
          from: r.from || '（未知发件人）',
          date: r.date,
          attachments: r.attachments,
          links,
          meta: r.meta || {},
          kind: r.attachments.length ? 'attach' : 'link',
          totalSize: r.attachments.reduce((s, p) => s + p.size, 0),
          imported: Boolean(seen[seenKey({ messageId: r.messageId, folder, uid: r.uid })]),
        });
      }
      out.sort((a, b) => new Date(b.date) - new Date(a.date));
      return out;
    } finally {
      lock.release();
    }
  });

  stats.pdfMails = mails.filter((m) => m.kind === 'attach').length;
  stats.linkMails = mails.filter((m) => m.kind === 'link').length;
  stats.pdfFiles = mails.reduce((s, m) => s + m.attachments.length, 0);
  stats.links = mails.reduce((s, m) => s + m.links.length, 0);
  return { mails, stats };
}

/**
 * 把选中的邮件变成一个个 PDF 文件。
 * 附件直接下载，链接型邮件顺着正文里的地址去取。
 */
async function fetchFiles(mails) {
  if (!mails || !mails.length) return { files: [], errors: [] };
  const files = [];
  const errors = [];

  const needAttachment = mails.some((m) => (m.attachments || []).length);
  const grabLinks = async () => {
    for (const mail of mails) {
      const list = (mail.links || []).slice(0, 3);
      for (const l of list) {
        try {
          const got = await fetchPdfFromLink(l.url);
          files.push({
            name: got.name,
            buffer: got.buffer,
            subject: mail.subject,
            messageId: mail.messageId,
            folder: mail.folder || 'INBOX',
            uid: mail.uid,
            via: 'link',
          });
        } catch (e) {
          errors.push({ subject: mail.subject, from: l.label, reason: e.message });
        }
      }
    }
  };

  if (needAttachment) {
    await withClient(async (client) => {
      const byFolder = new Map();
      for (const m of mails) {
        if (!(m.attachments || []).length) continue;
        const f = m.folder || 'INBOX';
        if (!byFolder.has(f)) byFolder.set(f, []);
        byFolder.get(f).push(m);
      }

      for (const [folder, list] of byFolder) {
        const lock = await client.getMailboxLock(folder);
        try {
          for (const mail of list) {
            for (const att of mail.attachments || []) {
              if (att.size && att.size > MAX_ATTACHMENT) {
                errors.push({ subject: mail.subject, from: att.filename, reason: '附件超过 40MB，已跳过' });
                continue;
              }
              try {
                const res = await client.download(String(mail.uid), att.part, { uid: true });
                if (!res || !res.content) continue;
                const buf = await streamToBuffer(res.content);
                if (!buf.length) continue;
                files.push({
                  name: att.filename || 'invoice.pdf',
                  buffer: buf,
                  subject: mail.subject,
                  messageId: mail.messageId,
                  folder,
                  uid: mail.uid,
                  via: 'attach',
                });
              } catch (e) {
                errors.push({ subject: mail.subject, from: att.filename, reason: `附件下载失败：${e.message}` });
              }
            }
          }
        } finally {
          lock.release();
        }
      }
    });
  }

  // 链接和附件互不依赖，附件下载完再取链接（共用一次连接也无所谓）
  await grabLinks();

  return { files, errors };
}

/** 兼容旧调用 */
async function downloadPdfs(mails) {
  const { files } = await fetchFiles(mails);
  return files;
}

function markSeen(mails) {
  const seen = loadSeen();
  const now = new Date().toISOString();
  for (const m of mails) {
    seen[seenKey(m)] = { importedAt: now, subject: m.subject || '' };
  }
  saveSeen(seen);
}

module.exports = {
  PRESETS, loadConfig, publicConfig, saveConfig,
  testConnection, listFolders, scan, fetchFiles, downloadPdfs, markSeen,
  friendlyError, fetchPdfFromLink,
};
