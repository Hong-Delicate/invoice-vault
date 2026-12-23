'use strict';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));

const state = {
  records: [],
  projectDirs: [],
  root: '',
  mode: 'list',
  filter: { project: 'ALL', status: 'ALL', q: '' },
  openId: null,
  pendingFiles: null,
  batch: false,
  selected: new Set(),
};

/* ---------------- 工具 ---------------- */

const nf = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const nf0 = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 0 });

function money(n, symbol = true) {
  if (n == null || Number.isNaN(Number(n))) return '—';
  const num = Number(n);
  const body = nf.format(Math.abs(num));
  if (!symbol) return (num < 0 ? '-' : '') + body;
  return (num < 0 ? '-¥' : '¥') + body;
}

function compact(n) {
  return Math.abs(n) >= 10000 ? `${(n / 10000).toFixed(1)}万` : nf0.format(n);
}

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

function shortDate(d) {
  return d ? d.slice(0, 10) : '—';
}

/** 附件体积：小文件用 KB，别都显示成 0.0MB */
function fmtSize(bytes) {
  const n = Number(bytes) || 0;
  if (!n) return '';
  if (n < 1024 * 1024) return ` · ${Math.max(1, Math.round(n / 1024))}KB`;
  return ` · ${(n / 1024 / 1024).toFixed(1)}MB`;
}

let toastTimer = null;
function toast(msg, ms = 2200) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), ms);
}

/* ---------------- 数据 ---------------- */

async function load() {
  const res = await fetch('/api/state');
  const data = await res.json();
  state.records = data.records || [];
  state.projectDirs = data.projectDirs || [];
  state.root = data.root || '';
  renderAll();
}

function projects() {
  const set = new Set(['未分类']);
  for (const d of state.projectDirs) set.add(d);
  for (const r of state.records) if (r.project) set.add(r.project);
  return Array.from(set).sort((a, b) => {
    if (a === '未分类') return 1;
    if (b === '未分类') return -1;
    return a.localeCompare(b, 'zh');
  });
}

function sum(list, key) {
  return list.reduce((acc, r) => acc + (Number(r[key]) || 0), 0);
}

function filtered() {
  const { project, status, q } = state.filter;
  const kw = q.trim().toLowerCase();
  return state.records.filter((r) => {
    if (project !== 'ALL' && r.project !== project) return false;
    if (status !== 'ALL' && r.status !== status) return false;
    if (!kw) return true;
    const hay = [
      r.invoiceNumber, r.invoiceCode, r.sellerName, r.project, r.note, r.remark, r.category,
      (r.items || []).map((i) => i.name).join(' '),
    ].join(' ').toLowerCase();
    return hay.includes(kw);
  });
}

/* ---------------- 渲染 ---------------- */

function renderAll() {
  $('#rootPath').textContent = state.root || '未设置目录';
  $('#rootPath').title = state.root || '';
  renderNav();
  renderList();
  renderDash();
}

function renderNav() {
  const items = [];
  const total = state.records.length;
  items.push(`<div class="nav-item ${state.filter.project === 'ALL' && state.filter.status === 'ALL' ? 'on' : ''}" data-kind="all">
    <span class="nm">全部票据</span><span class="ct">${total}</span></div>`);

  const ps = projects();
  items.push(`<div class="nav-title nav-title-row"><span>项目</span><button class="nav-add" title="新增项目" aria-label="新增项目">+</button></div>`);
  for (const p of ps) {
    const list = state.records.filter((r) => r.project === p);
    const on = state.filter.project === p ? 'on' : '';
    items.push(`<div class="nav-item ${on}" data-kind="project" data-value="${esc(p)}">
      <span class="nm" title="双击重命名，右键更多">${esc(p)}</span><span class="ct">${list.length}</span></div>`);
  }

  const st = [
    ['todo', '待报销'],
    ['submitted', '已提交'],
    ['done', '已报销'],
  ];
  items.push('<div class="nav-title">报销状态</div>');
  for (const [k, label] of st) {
    const n = state.records.filter((r) => r.status === k).length;
    const on = state.filter.status === k ? 'on' : '';
    items.push(`<div class="nav-item ${on}" data-kind="status" data-value="${k}">
      <span class="nm">${label}</span><span class="ct">${n}</span></div>`);
  }

  $('#nav').innerHTML = items.join('');
}

/** 只切换高亮，不重建 DOM——否则双击重命名会失效 */
function markActive() {
  const { project, status } = state.filter;
  $$('#nav .nav-item').forEach((el) => {
    const k = el.dataset.kind;
    let on = false;
    if (k === 'all') on = project === 'ALL' && status === 'ALL';
    else if (k === 'project') on = project === el.dataset.value;
    else if (k === 'status') on = status === el.dataset.value;
    el.classList.toggle('on', on);
  });
}

/* ---------------- 项目管理 ---------------- */

async function apiPost(url, body) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body || {}),
  });
  return res.json();
}

function startAddProject() {
  if ($('#nav .nav-item.adding')) return;
  const titles = $$('#nav .nav-title');
  const anchor = titles[titles.length - 1];
  if (!anchor) return;

  const row = document.createElement('div');
  row.className = 'nav-item adding';
  row.innerHTML = '<input class="nav-rename" placeholder="新项目名称，回车确认">';
  $('#nav').insertBefore(row, anchor);

  const input = row.querySelector('input');
  input.focus();
  let done = false;

  const commit = async () => {
    if (done) return;
    const v = input.value.trim();
    if (!v) { done = true; row.remove(); return; }
    done = true;
    const r = await apiPost('/api/projects', { name: v });
    if (!r.ok) {
      toast(r.error || '创建失败');
      row.remove();
      return;
    }
    toast(`已创建项目「${r.name}」`);
    await load();
  };
  const cancel = () => {
    if (done) return;
    done = true;
    row.remove();
  };

  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); input.blur(); }
    if (e.key === 'Escape') { e.preventDefault(); cancel(); }
  });
  input.addEventListener('blur', commit);
}

function startRename(name) {
  const el = $$('#nav .nav-item[data-kind="project"]').find((e) => e.dataset.value === name);
  if (!el) return;
  const nm = el.querySelector('.nm');
  if (!nm) return;

  const input = document.createElement('input');
  input.className = 'nav-rename';
  input.value = name;
  nm.replaceWith(input);
  input.focus();
  input.select();

  let done = false;
  const restore = () => { renderNav(); };

  const commit = async () => {
    if (done) return;
    const v = input.value.trim();
    if (!v || v === name) { done = true; restore(); return; }
    done = true;
    const r = await apiPost('/api/projects/rename', { from: name, to: v });
    if (!r.ok) {
      toast(r.error || '重命名失败');
      restore();
      return;
    }
    if (state.filter.project === name) state.filter.project = v;
    toast(`已重命名为「${r.name}」`);
    await load();
  };
  const cancel = () => {
    if (done) return;
    done = true;
    restore();
  };

  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); input.blur(); }
    if (e.key === 'Escape') { e.preventDefault(); cancel(); }
  });
  input.addEventListener('blur', () => { if (!done) commit(); });
  ['click', 'dblclick', 'mousedown'].forEach((ev) => {
    input.addEventListener(ev, (e) => e.stopPropagation());
  });
}

let menuOpenedAt = 0;

function showMenu(x, y, items, onPick) {
  const m = $('#ctxmenu');
  m._onPick = onPick;
  m.innerHTML = items.map((it) => (
    `<div class="ctx-item ${it.danger ? 'danger' : ''}" data-act="${esc(it.act)}">${esc(it.label)}</div>`
  )).join('');
  m.classList.remove('hidden');
  menuOpenedAt = Date.now();
  const rect = m.getBoundingClientRect();
  const left = Math.min(x, window.innerWidth - rect.width - 8);
  const top = Math.min(y, window.innerHeight - rect.height - 8);
  m.style.left = `${Math.max(8, left)}px`;
  m.style.top = `${Math.max(8, top)}px`;
}

function hideCtx() {
  $('#ctxmenu').classList.add('hidden');
}

let confirmHandler = null;

function openConfirm(opts) {
  $('#cfmTitle').textContent = opts.title || '确认';
  $('#cfmDesc').textContent = opts.desc || '';

  const note = $('#cfmNote');
  note.innerHTML = opts.note || '';
  note.classList.toggle('hidden', !opts.note);

  $('#cfmCheckWrap').classList.toggle('hidden', !opts.requireCheck);
  $('#cfmCheck').checked = false;

  const wrap = $('#cfmInputWrap');
  wrap.classList.toggle('hidden', !opts.input);
  if (opts.input) {
    $('#cfmInputLabel').textContent = opts.input.label || '名称';
    const inp = $('#cfmInput');
    inp.value = opts.input.value || '';
    inp.placeholder = opts.input.placeholder || '';
  }

  const ok = $('#cfmOk');
  ok.textContent = opts.okText || '确认';
  ok.classList.toggle('danger', opts.danger !== false);
  ok.disabled = !!opts.requireCheck;

  confirmHandler = opts.onOk;
  $('#confirmWrap').classList.remove('hidden');
  if (opts.input) setTimeout(() => $('#cfmInput').focus(), 40);
}

/** 彻底删除（不可恢复），必须勾选确认 */
function askDeleteInvoices(ids) {
  const recs = state.records.filter((r) => ids.includes(r.id));
  if (!recs.length) return;
  const total = recs.reduce((a, r) => a + (Number(r.totalAmount) || 0), 0);
  const lines = recs.slice(0, 6)
    .map((r) => `· ${esc(r.sellerName || r.fileName)}　${money(r.totalAmount)}`)
    .join('<br>');
  const more = recs.length > 6 ? `<br>· 等共 ${recs.length} 张` : '';

  openConfirm({
    title: `彻底删除 ${recs.length} 张发票`,
    desc: `合计 ${money(total)}。PDF 文件会从硬盘删除，不进回收站，无法撤销。`,
    note: lines + more,
    requireCheck: true,
    okText: '彻底删除',
    onOk: async () => {
      const r = await apiPost('/api/records/delete', { ids });
      if (!r.ok) { toast(r.error || '删除失败'); return; }
      ids.forEach((id) => state.selected.delete(id));
      closeDrawer();
      toast(`已彻底删除 ${r.deleted} 张发票`);
      await load();
    },
  });
}

async function doMove(ids, project) {
  const r = await apiPost('/api/records/move', { ids, project });
  if (!r.ok) { toast(r.error || '移动失败'); return; }
  ids.forEach((id) => state.selected.delete(id));
  toast(`已移动 ${r.moved} 张到「${r.target}」`);
  await load();
}

function askBatchStatus(anchor) {
  const ids = Array.from(state.selected);
  if (!ids.length) return;
  const rect = anchor.getBoundingClientRect();
  showMenu(rect.left, rect.bottom + 4, [
    { label: '标记为 未报销', act: 'todo' },
    { label: '标记为 已提交', act: 'submitted' },
    { label: '标记为 已报销', act: 'done' },
  ], async (act) => {
    const r = await apiPost('/api/records/status', { ids, status: act });
    if (!r.ok) { toast(r.error || '修改失败'); return; }
    toast(`已将 ${r.updated} 张标记为「${statusLabel(act)}」`);
    await load();
  });
}

function askBatchMove(anchor) {
  const ids = Array.from(state.selected);
  if (!ids.length) return;
  const rect = anchor.getBoundingClientRect();
  const ps = projects().filter((p) => p !== '未分类');
  const items = ps.map((p) => ({ label: p, act: `p:${p}` }));
  items.push({ label: '＋ 新建项目并移入…', act: '__new' });

  showMenu(rect.left, rect.bottom + 4, items, async (act) => {
    if (act === '__new') {
      openConfirm({
        title: `移动 ${ids.length} 张发票`,
        desc: '新建一个项目，并把选中的发票移进去。',
        input: { label: '新项目名称', placeholder: '例如：装修-老房改造' },
        danger: false,
        okText: '创建并移动',
        onOk: async (name) => {
          if (!name) { toast('项目名不能为空'); return; }
          const c = await apiPost('/api/projects', { name });
          if (!c.ok) { toast(c.error || '创建失败'); return; }
          await doMove(ids, c.name);
        },
      });
      return;
    }
    if (act.startsWith('p:')) await doMove(ids, act.slice(2));
  });
}

/** 按「项目名-序号-金额.pdf」重命名（先预览，再执行） */
async function askNormalize() {
  const plan = await apiPost('/api/normalize', { dryRun: true });
  if (!plan.ok) { toast(plan.error || '读取失败'); return; }
  if (!plan.total) { toast('库里还没有发票'); return; }
  if (!plan.changes) { toast(`全部 ${plan.total} 张发票都符合命名规则`); return; }

  const rows = (plan.examples || []).map((p) => {
    const oldName = p.from.split('/').pop();
    const newName = p.to.split('/').pop();
    return `<div class="name-row"><span class="name-old">${esc(oldName)}</span><span class="name-new">${esc(newName)}</span></div>`;
  }).join('');
  const more = plan.changes > (plan.examples || []).length
    ? `<div class="name-old" style="margin-top:6px">… 等共 ${plan.changes} 张</div>` : '';

  const extra = [];
  if (plan.movesFolder) extra.push(`${plan.movesFolder} 张的所在文件夹与项目不一致，会一并移到对应项目文件夹`);
  if (plan.same) extra.push(`${plan.same} 张已符合规则，不会变动`);
  if (plan.skipped && plan.skipped.length) extra.push(`${plan.skipped.length} 张没识别到金额，保持原名`);

  openConfirm({
    title: '按规则重命名发票',
    desc: `${plan.changes} 张发票将改名为「项目名-序号-金额.pdf」，序号按开票日期从早到晚排。`,
    note: rows + more + (extra.length
      ? `<div style="margin-top:9px;font-size:11px;color:var(--ink-3);line-height:1.6">${extra.join('；')}。</div>` : ''),
    danger: false,
    okText: '开始重命名',
    onOk: async () => {
      const r = await apiPost('/api/normalize', {});
      if (!r.ok) { toast(r.error || '重命名失败'); return; }
      const bits = [`已重命名 ${r.renamed} 张`];
      if (r.same) bits.push(`${r.same} 张无需变动`);
      if (r.failed && r.failed.length) bits.push(`${r.failed.length} 张失败`);
      if (r.skipped && r.skipped.length) bits.push(`${r.skipped.length} 张缺金额跳过`);
      toast(bits.join('，'));
      await load();
    },
  });
}

async function revealSelected() {
  const ids = Array.from(state.selected);
  if (!ids.length) return;
  const res = await fetch('/api/reveal-batch', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ids }),
  });
  if (!res.ok) toast('文件不存在或已被移动');
}

function toggleBatch(on) {
  state.batch = on;
  if (!on) state.selected.clear();
  const btn = $('#btnBatch');
  btn.textContent = on ? '退出批量' : '批量管理';
  btn.classList.toggle('on', on);
  renderList();
}

function askDeleteProject(name) {
  const recs = state.records.filter((r) => r.project === name);
  const total = recs.reduce((a, r) => a + (Number(r.totalAmount) || 0), 0);
  const isEmpty = !recs.length;

  openConfirm({
    title: `删除项目「${name}」`,
    desc: isEmpty
      ? '这个项目下还没有发票，删除后会移除对应文件夹。'
      : `这个项目下有 ${recs.length} 张发票，合计 ${money(total)}。`,
    note: isEmpty
      ? '此操作只删除空文件夹，不会影响任何文件。'
      : `确认后，这 ${recs.length} 张发票会移到「未分类」，发票号码、状态、备注、标签全部保留，文件不会被删除。<br><br>如果需要彻底删除文件，请用左下角「打开目录」在资源管理器里操作。`,
    danger: true,
    okText: '确认删除',
    onOk: async () => {
      const r = await apiPost('/api/projects/delete', { name });
      if (!r.ok) { toast(r.error || '删除失败'); return; }
      if (state.filter.project === name) state.filter.project = 'ALL';
      if (r.moved) toast(`已删除项目，${r.moved} 张发票移到「未分类」`);
      else toast('项目已删除');
      if (r.folderKept) toast('目录里还有非 PDF 文件，文件夹已保留');
      await load();
    },
  });
}

function statusLabel(s) {
  return s === 'done' ? '已报销' : s === 'submitted' ? '已提交' : '未报销';
}

function renderList() {
  const el = $('#listView');
  const rows = filtered();

  if (!state.records.length) {
    el.innerHTML = `<div class="empty">
      <h2>还没有票据</h2>
      <p>把发票 PDF 拖到这个窗口，或者点左上角「导入 PDF」。</p>
      <p>文件会原样留在你的本地文件夹里，这里只是给它建索引。</p>
    </div>`;
    return;
  }

  if (!rows.length) {
    let title = '没有匹配的票据';
    let desc = '换个关键词，或切回「全部票据」。';
    if (state.filter.q) {
      title = '没有匹配的票据';
      desc = `没有找到包含「${esc(state.filter.q)}」的发票。`;
    } else if (state.filter.project !== 'ALL') {
      title = `「${esc(state.filter.project)}」还没有发票`;
      desc = '把 PDF 拖进窗口，或在导入时选择这个项目。';
    } else if (state.filter.status !== 'ALL') {
      title = '这个状态下没有票据';
      desc = '试试「未报销」或「全部票据」。';
    }
    el.innerHTML = `<div class="empty"><h2>${title}</h2><p>${desc}</p></div>`;
    return;
  }

  const batch = state.batch;
  const sel = state.selected;
  // 全部票据看的是跨项目的分布，这一列给「项目」；进了单个项目，项目名都一样没信息量，改成看「发票抬头」
  const inProject = state.filter.project !== 'ALL';

  const batchbar = batch ? `<div class="batchbar">
      <span>已选 <b class="sum" id="batchCount">0</b> 张</span>
      <span class="sep"></span>
      <span class="sum" id="batchTotal">¥0.00</span>
      <div class="spacer"></div>
      <button id="bStatus" disabled>修改状态</button>
      <button id="bMove" disabled>移动到项目</button>
      <button id="bReveal" disabled>打开所在位置</button>
      <button id="bDelete" class="danger" disabled>彻底删除</button>
    </div>` : '';

  const body = rows.map((r) => {
    const summary = (r.items || []).map((i) => i.name).filter(Boolean).join('、') || r.remark || '—';
    const neg = Number(r.totalAmount) < 0;
    const flag = r.duplicate ? '<span class="tagdot" title="疑似重复发票"></span>' : '';
    const redTag = r.isRed ? '<span class="pill dup" style="margin-left:6px">红字</span>' : '';
    const checkCell = batch
      ? `<td class="act"><input type="checkbox" class="rowcheck" data-check="${r.id}" ${sel.has(r.id) ? 'checked' : ''}></td>`
      : '';
    return `<tr data-id="${r.id}" class="${r.duplicate ? 'flagged' : ''} ${sel.has(r.id) ? 'selected' : ''}">
      ${checkCell}
      <td class="mono">${shortDate(r.issueDate)}</td>
      <td class="mono">${flag}${esc(r.invoiceNumber || '—')}${redTag}</td>
      <td><div class="seller">${esc(r.sellerName || '—')}</div></td>
      <td><div class="summary" title="${esc(summary)}">${esc(summary)}</div></td>
      <td>${inProject
        ? `<div class="clip buyer" title="${esc(r.buyerName || '—')}">${esc(r.buyerName || '—')}</div>`
        : `<div class="clip" title="${esc(r.project || '未分类')}">${esc(r.project || '未分类')}</div>`}</td>
      <td class="num"><span class="amount ${neg ? 'neg' : ''}">${money(r.totalAmount)}</span></td>
      <td><span class="pill ${r.status}">${statusLabel(r.status)}</span></td>
      <td class="act"><button class="icon-btn" data-reveal="${r.id}" title="打开所在位置">${FOLDER_ICON}</button></td>
    </tr>`;
  }).join('');

  el.innerHTML = `${batchbar}<div class="table-wrap">
    <table>
      <thead><tr>
        ${batch ? '<th style="width:34px"><input type="checkbox" class="rowcheck" id="checkAll" title="全选"></th>' : ''}
        <th style="width:92px">开票日期</th>
        <th style="width:200px">发票号码</th>
        <th>销售方</th>
        <th>商品 / 摘要</th>
        ${inProject
          ? '<th style="width:150px">发票抬头</th>'
          : '<th style="width:110px">项目</th>'}
        <th class="num" style="width:110px">价税合计</th>
        <th style="width:86px">状态</th>
        <th style="width:34px"></th>
      </tr></thead>
      <tbody>${body}</tbody>
    </table>
  </div>`;

  if (batch) updateSelectionUI();
}

const FOLDER_ICON = '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M1.8 4.2c0-.6.5-1.1 1.1-1.1h3l1.3 1.5h5.9c.6 0 1.1.5 1.1 1.1v6.2c0 .6-.5 1.1-1.1 1.1H2.9c-.6 0-1.1-.5-1.1-1.1V4.2z" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/></svg>';

function updateSelectionUI() {
  const sel = state.selected;
  $$('#listView tbody tr[data-id]').forEach((tr) => {
    const on = sel.has(tr.dataset.id);
    tr.classList.toggle('selected', on);
    const cb = tr.querySelector('.rowcheck');
    if (cb) cb.checked = on;
  });
  const picked = state.records.filter((r) => sel.has(r.id));
  const total = picked.reduce((a, r) => a + (Number(r.totalAmount) || 0), 0);
  const c = $('#batchCount');
  const t = $('#batchTotal');
  if (c) c.textContent = picked.length;
  if (t) t.textContent = money(total);
  ['bStatus', 'bMove', 'bReveal', 'bDelete'].forEach((k) => {
    const b = $('#' + k);
    if (b) b.disabled = !picked.length;
  });
  const all = $('#checkAll');
  if (all) {
    const vis = filtered();
    all.checked = vis.length > 0 && vis.every((r) => sel.has(r.id));
  }
}

function toggleSelect(id) {
  if (state.selected.has(id)) state.selected.delete(id);
  else state.selected.add(id);
  updateSelectionUI();
}

/* ---------------- 图表 ---------------- */

function monthKeys(records) {
  const set = new Set();
  for (const r of records) if (r.issueDate) set.add(r.issueDate.slice(0, 7));
  const keys = Array.from(set).sort();
  if (keys.length < 2) return keys;
  const out = [];
  let [y, m] = keys[0].split('-').map(Number);
  const end = keys[keys.length - 1];
  for (let i = 0; i < 24; i++) {
    const k = `${y}-${String(m).padStart(2, '0')}`;
    out.push(k);
    if (k === end) break;
    m++;
    if (m > 12) { m = 1; y++; }
  }
  return out;
}

function barChart(records) {
  const keys = monthKeys(records);
  if (!keys.length) return '<p class="summary" style="padding:20px 0">暂无数据</p>';

  const sums = keys.map((k) => sum(records.filter((r) => (r.issueDate || '').slice(0, 7) === k), 'totalAmount'));
  const max = Math.max(...sums, 1);
  const W = 620;
  const H = 190;
  const padL = 46;
  const padB = 26;
  const padT = 14;
  const plotH = H - padB - padT;
  const plotW = W - padL - 10;
  const slot = plotW / keys.length;
  const bw = Math.min(34, slot * 0.52);

  const grid = [0, 0.25, 0.5, 0.75, 1].map((f) => {
    const y = padT + plotH - plotH * f;
    const v = max * f;
    return `<line x1="${padL}" y1="${y}" x2="${W - 10}" y2="${y}" stroke="#eeebe3" stroke-width="1"/>
      <text x="${padL - 8}" y="${y + 3}" text-anchor="end" font-size="9.5" fill="#8d8a82">${compact(v)}</text>`;
  }).join('');

  const bars = keys.map((k, i) => {
    const v = sums[i];
    const h = Math.max(v === 0 ? 0 : 2, (v / max) * plotH);
    const x = padL + slot * i + (slot - bw) / 2;
    const y = padT + plotH - h;
    const label = k.slice(2).replace('-', '/');
    const val = v ? `<text x="${x + bw / 2}" y="${y - 5}" text-anchor="middle" font-size="9.5" fill="#5c5a54">${compact(v)}</text>` : '';
    return `${val}
      <rect x="${x}" y="${y}" width="${bw}" height="${h}" rx="3" fill="${v < 0 ? '#a32d2d' : '#185fa5'}" opacity="0.88"><title>${k} ${money(v)}</title></rect>
      <text x="${x + bw / 2}" y="${H - 8}" text-anchor="middle" font-size="9.5" fill="#8d8a82">${label}</text>`;
  }).join('');

  return `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="月度开票金额">
    ${grid}${bars}</svg>`;
}

function hbars(map, total, ordered) {
  let entries = Object.entries(map);
  if (!ordered) entries.sort((a, b) => b[1] - a[1]);
  if (!entries.length) return '<p class="summary" style="padding:12px 0">暂无数据</p>';
  const max = Math.max(...entries.map((e) => Math.abs(e[1])), 1);
  return entries.map(([name, v]) => {
    // 0 元不画色块，否则会留一截无意义的小方块
    const pct = v === 0 ? 0 : Math.max(2, (Math.abs(v) / max) * 100);
    return `<div class="hbar">
      <div class="lbl" title="${esc(name)}">${esc(name)}</div>
      <div class="track"><div class="fill" style="width:${pct}%"></div></div>
      <div class="val">${money(v)}</div>
    </div>`;
  }).join('');
}

/** 当前侧栏选的到底是什么范围，给仪表盘当标题用 */
function scopeLabel() {
  const { project, status, q } = state.filter;
  const bits = [];
  if (project !== 'ALL') bits.push(project);
  if (status !== 'ALL') bits.push({ todo: '待报销', submitted: '已提交', done: '已报销' }[status] || status);
  if (q && q.trim()) bits.push(`含「${q.trim()}」`);
  return bits.length ? bits.join(' · ') : '全部票据';
}

const STATUS_LABEL = { todo: '未报销', submitted: '已提交', done: '已报销' };

function renderDash() {
  const el = $('#dashView');
  if (!state.records.length) {
    el.innerHTML = `<div class="empty"><h2>还没有数据</h2><p>导入发票后，这里会自动生成统计。</p></div>`;
    return;
  }

  // 跟着左边侧栏走：选了项目就只看这个项目，选了状态就只看这个状态
  const recs = filtered();
  const scope = scopeLabel();
  const scoped = scope !== '全部票据';

  if (!recs.length) {
    el.innerHTML = `<div class="empty">
      <h2>这个范围里没有票据</h2>
      <p>「${esc(scope)}」下暂时还没有发票。</p>
      ${scoped ? '<button class="btn" data-act="clear-scope" style="margin-top:12px">查看全部票据</button>' : ''}
    </div>`;
    return;
  }

  const total = sum(recs, 'totalAmount');
  const pendingRecs = recs.filter((r) => r.status !== 'done');
  const pending = sum(pendingRecs, 'totalAmount');
  const deductible = sum(recs.filter((r) => /专用发票/.test(r.category || '')), 'taxAmount');
  const dupCount = recs.filter((r) => r.duplicate).length;
  const reviewCount = recs.filter((r) => (r.confidence || 0) < 80 || !r.invoiceNumber).length;

  // 只看单个项目时，「项目分布」没意义，换成报销状态分布
  const onlyOneProject = state.filter.project !== 'ALL';
  let sideTitle = '项目分布';
  let sideSub = '';
  let sideMap = {};
  let sideOrdered = false;

  if (onlyOneProject) {
    sideTitle = '报销状态分布';
    sideSub = `${recs.length} 张`;
    sideMap = { 未报销: 0, 已提交: 0, 已报销: 0 };
    for (const r of recs) {
      const k = STATUS_LABEL[r.status] || '未报销';
      sideMap[k] += Number(r.totalAmount) || 0;
    }
    sideOrdered = true;
  } else {
    for (const r of recs) {
      const k = r.project || '未分类';
      sideMap[k] = (sideMap[k] || 0) + (Number(r.totalAmount) || 0);
    }
    // 只数当前范围内的项目，别把全库的都算上
    sideSub = `${Object.keys(sideMap).length} 个项目`;
  }

  const sellerMap = {};
  for (const r of recs) sellerMap[r.sellerName || '未知'] = (sellerMap[r.sellerName || '未知'] || 0) + (Number(r.totalAmount) || 0);
  const topSellers = Object.entries(sellerMap).sort((a, b) => b[1] - a[1]).slice(0, 6);

  const kpi = (k, v, s) => `<div class="kpi"><div class="k">${k}</div><div class="v">${v}</div><div class="s">${s}</div></div>`;

  // 已经按状态筛选时，「待报销金额」跟总额是同一个数，换成销售方信息更有用
  const sellerCount = new Set(recs.map((r) => r.sellerName || '未知')).size;
  const topSeller = Object.entries(sellerMap).sort((a, b) => b[1] - a[1])[0] || ['—', 0];
  const secondKpi = state.filter.status !== 'ALL'
    ? kpi('涉及销售方', `${sellerCount} 家`, sellerCount ? `金额最高：${topSeller[0]}` : '暂无销售方')
    : kpi('待报销金额', money(pending), `${pendingRecs.length} 张未完成报销`);

  el.innerHTML = `
    <div class="dash-scope">
      <span class="lbl">当前范围</span>
      <b>${esc(scope)}</b>
      <span class="n">${recs.length} 张 · ${money(total)}</span>
      ${scoped ? '<button class="link" data-act="clear-scope">看全部</button>' : ''}
    </div>
    <div class="kpis">
      ${kpi('价税合计总额', money(total), `含 ${recs.length} 张票据，红字已冲抵`)}
      ${secondKpi}
      ${kpi('可抵扣税额', money(deductible), '仅统计增值税专用发票')}
      ${kpi('平均单票金额', money(recs.length ? total / recs.length : 0), `按 ${recs.length} 张票据平均`)}
    </div>
    <div class="grid2">
      <div class="card">
        <h3>月度开票金额 <span>按价税合计</span></h3>
        ${barChart(recs)}
      </div>
      <div class="card">
        <h3>${sideTitle} <span>${sideSub}</span></h3>
        ${hbars(sideMap, total, sideOrdered)}
      </div>
    </div>
    <div class="grid2">
      <div class="card">
        <h3>销售方金额 TOP <span>按金额排序</span></h3>
        ${topSellers.map(([n, v]) => `<div class="rank"><span class="nm">${esc(n)}</span><span class="amount">${money(v)}</span></div>`).join('')}
      </div>
      <div class="card">
        <h3>需要处理</h3>
        ${dupCount ? `<div class="attention" data-act="dup"><span class="n">${dupCount}</span><div><div>疑似重复发票</div><div class="d">同一号码出现多次，建议核对后删除重复文件</div></div></div>` : ''}
        ${reviewCount ? `<div class="attention" data-act="review"><span class="n">${reviewCount}</span><div><div>字段待确认</div><div class="d">识别置信度低或缺少发票号码，请手动核对</div></div></div>` : ''}
        ${!dupCount && !reviewCount ? `<p class="summary" style="padding:8px 0">${scoped ? '这个范围内' : '全部'}票据字段完整，没有发现重复。</p>` : ''}
      </div>
    </div>`;
}

function monthSum(recs) {
  const m = new Date().toISOString().slice(0, 7);
  return sum(recs.filter((r) => (r.issueDate || '').slice(0, 7) === m), 'totalAmount');
}

/* ---------------- 抽屉 ---------------- */

function openDrawer(id) {
  const r = state.records.find((x) => x.id === id);
  if (!r) return;
  state.openId = id;

  const pj = projects();
  const opts = Array.from(new Set([...pj, r.project || '未分类', '未分类']))
    .map((p) => `<option value="${esc(p)}" ${p === (r.project || '未分类') ? 'selected' : ''}>${esc(p)}</option>`)
    .join('');

  const items = (r.items || []);
  // 商品明细可直接改：列表里的「商品 / 摘要」就是这里的商品名称，改完自动保存
  const itemRow = (i, ix) => `<tr data-ix="${ix}">
        <td><div class="name-cell">${i.cat ? `<span class="cat-tag">${esc(i.cat)}</span>` : ''}<input class="cell-input" data-k="name" value="${esc(i.name || '')}" placeholder="商品名称"></div></td>
        <td><input class="cell-input mono" data-k="spec" value="${esc(i.spec || '')}" placeholder="规格"></td>
        <td><input class="cell-input mono" data-k="qty" type="number" step="any" value="${i.qty == null ? '' : i.qty}" placeholder="数量"></td>
        <td><input class="cell-input mono num" data-k="amount" type="number" step="0.01" value="${i.amount == null ? '' : i.amount}" placeholder="金额"></td>
        <td><input class="cell-input mono num" data-k="rate" type="number" step="any" value="${i.rate == null ? '' : i.rate}" placeholder="税率"></td>
        <td class="act"><button class="icon-btn" data-delitem="${ix}" title="删除这行">×</button></td>
      </tr>`;
  const itemsHtml = `<table class="items-tbl" id="itemsTbl">
      <thead><tr><th>商品名称</th><th style="width:74px">规格</th><th style="width:56px">数量</th><th style="width:76px;text-align:right">金额</th><th style="width:56px;text-align:right">税率</th><th style="width:28px"></th></tr></thead>
      <tbody>${items.map(itemRow).join('')}</tbody>
    </table>
    <div class="items-actions">
      <button class="btn" id="addItemBtn">＋ 添加一行</button>
      <span class="items-hint">商品名称就是列表里的「商品 / 摘要」，改完自动保存</span>
    </div>`;

  const isRide = r.kind === 'ride';

  const warn = r.duplicate
    ? `<div class="attention" style="margin-bottom:14px"><span class="pill dup">重复</span><div class="d">${isRide ? '该行程单号' : '该发票号码'}共出现 ${r.duplicateCount} 次，可能重复入账</div></div>`
    : '';

  $('#drawer').innerHTML = `
    <div class="drawer-head">
      <div class="row">
        <div style="min-width:0">
          <h2>${esc(r.sellerName || '未识别销售方')}</h2>
          <div class="sub">
            <span>${esc(r.category || '—')}</span>
            <span>·</span>
            <span class="mono">${shortDate(r.issueDate)}</span>
            <span>·</span>
            <span style="overflow:hidden;text-overflow:ellipsis">${esc(r.fileName)}</span>
          </div>
        </div>
        <div style="display:flex;gap:10px;align-items:flex-start">
          <div class="big ${Number(r.totalAmount) < 0 ? 'amount neg' : ''}" style="font-size:22px">${money(r.totalAmount)}</div>
          <button class="close" id="closeDrawer" aria-label="关闭">×</button>
        </div>
      </div>
    </div>
    <div class="drawer-body">
      ${warn}
      <div class="fields">
        <label class="field"><span>${isRide ? '申请日期' : '开票日期'}</span>
          <input type="date" data-f="issueDate" value="${esc(r.issueDate || '')}"></label>
        <label class="field"><span>${isRide ? '行程单号' : '发票号码'}</span>
          <input data-f="invoiceNumber" value="${esc(r.invoiceNumber || '')}"></label>
        <label class="field"><span>${isRide ? '出行平台' : '销售方'}</span>
          <input data-f="sellerName" value="${esc(r.sellerName || '')}"></label>
        <label class="field"><span>${isRide ? '乘车人' : '发票抬头'}</span>
          <input data-f="buyerName" value="${esc(r.buyerName || '')}"></label>
        <label class="field"><span>${isRide ? '合计金额' : '价税合计'}</span>
          <input type="number" step="0.01" data-f="totalAmount" value="${r.totalAmount == null ? '' : r.totalAmount}"></label>
        <label class="field"><span>税额</span>
          <input type="number" step="0.01" data-f="taxAmount" value="${r.taxAmount == null ? '' : r.taxAmount}"${isRide ? ' disabled placeholder="行程单不含税额"' : ''}></label>
        <label class="field"><span>归入项目</span>
          <select data-f="project">${opts}</select></label>
        <label class="field"><span>报销状态</span>
          <select data-f="status">
            <option value="todo" ${r.status === 'todo' ? 'selected' : ''}>未报销</option>
            <option value="submitted" ${r.status === 'submitted' ? 'selected' : ''}>已提交</option>
            <option value="done" ${r.status === 'done' ? 'selected' : ''}>已报销</option>
          </select></label>
        <label class="field full"><span>标签（逗号分隔）</span>
          <input data-f="tags" value="${esc((r.tags || []).join(', '))}"></label>
        <label class="field full"><span>备注</span>
          <textarea data-f="note">${esc(r.note || '')}</textarea></label>
      </div>

      <p class="sec-title">商品明细</p>
      ${itemsHtml}

      <details>
        <summary style="cursor:pointer;font-size:11.5px;color:var(--ink-3);margin-bottom:8px">查看 PDF 提取的原文</summary>
        <pre class="raw" id="rawBox">读取中…</pre>
      </details>
    </div>
    <div class="drawer-foot">
      <button class="btn" id="btnOpenPdf">打开 PDF</button>
      <button class="btn" id="btnRevealFile">在文件夹中显示</button>
      <button class="btn" id="btnNameIt">按规则命名</button>
      <div class="spacer"></div>
      <button class="btn-danger-text" id="btnDeleteInvoice">彻底删除</button>
      <span class="save-hint" id="saveHint">已保存</span>
    </div>`;

  $('#mask').classList.remove('hidden');
  $('#drawer').classList.remove('hidden');

  $('#closeDrawer').onclick = closeDrawer;
  $('#btnOpenPdf').onclick = () => window.open(`/api/pdf/${r.id}`, '_blank');
  $('#btnRevealFile').onclick = () => fetch(`/api/reveal/${r.id}`, { method: 'POST' });
  $('#btnNameIt').onclick = async () => {
    const res = await apiPost('/api/normalize', { ids: [r.id] });
    if (!res.ok) { toast(res.error || '重命名失败'); return; }
    if (!res.renamed) {
      toast(res.failed && res.failed.length ? (res.failed[0].error || '重命名失败') : '文件名已符合规则');
      return;
    }
    toast(`已重命名为 ${res.names[0]}`);
    closeDrawer();
    await load();
  };
  $('#btnDeleteInvoice').onclick = () => askDeleteInvoices([r.id]);

  $$('#drawer [data-f]').forEach((input) => {
    const ev = input.tagName === 'SELECT' || input.type === 'date' || input.type === 'number' ? 'change' : 'blur';
    input.addEventListener(ev, () => saveField(r.id, input));
  });

  // ---- 商品明细：直接编辑，改完自动保存 ----
  const readItems = () => $$('#itemsTbl tbody tr').map((tr) => {
    const val = (k) => {
      const el = tr.querySelector(`[data-k="${k}"]`);
      return el ? el.value.trim() : '';
    };
    const cat = tr.querySelector('.cat-tag');
    return {
      name: val('name'),
      spec: val('spec'),
      qty: val('qty'),
      amount: val('amount'),
      rate: val('rate'),
      cat: cat ? cat.textContent : null,
    };
  });

  const saveItems = async () => {
    const res = await fetch(`/api/record/${r.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ items: readItems() }),
    });
    if (!res.ok) { toast('商品明细保存失败'); return; }
    const updated = await res.json();
    const i = state.records.findIndex((x) => x.id === r.id);
    if (i >= 0) state.records[i] = { ...state.records[i], ...updated };
    const hint = $('#saveHint');
    if (hint) { hint.classList.add('on'); setTimeout(() => hint.classList.remove('on'), 1200); }
    renderList();
    renderDash();
  };

  const tbl = $('#itemsTbl');
  if (tbl) {
    tbl.addEventListener('change', (e) => {
      if (e.target.matches('[data-k]')) saveItems();
    });
    tbl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && e.target.matches('[data-k]')) e.target.blur();
    });
    // blur 不冒泡，用捕获阶段监听文本输入
    tbl.addEventListener('blur', (e) => {
      if (e.target.matches('[data-k="name"],[data-k="spec"]')) saveItems();
    }, true);
    tbl.addEventListener('click', (e) => {
      const del = e.target.closest('[data-delitem]');
      if (!del) return;
      del.closest('tr').remove();
      saveItems();
    });
  }

  $('#addItemBtn').onclick = () => {
    const body = $('#itemsTbl tbody');
    const ix = body.children.length;
    body.insertAdjacentHTML('beforeend', itemRow({}, ix));
    const first = body.lastElementChild.querySelector('[data-k="name"]');
    if (first) first.focus();
  };

  $('.drawer-body details').addEventListener('toggle', async (e) => {
    if (!e.target.open) return;
    const box = $('#rawBox');
    if (box.dataset.loaded) return;
    try {
      const d = await fetch(`/api/raw/${r.id}`).then((x) => x.json());
      box.textContent = d.rawText || '（无文本层，可能是扫描件）';
      box.dataset.loaded = '1';
    } catch {
      box.textContent = '读取失败';
    }
  });
}

async function saveField(id, input) {
  const f = input.dataset.f;
  let v = input.value;
  if (f === 'totalAmount' || f === 'taxAmount') {
    v = v === '' ? null : Number(v);
  } else if (f === 'tags') {
    v = v.split(/[,，\s]+/).map((s) => s.trim()).filter(Boolean);
  }
  const res = await fetch(`/api/record/${id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ [f]: v }),
  });
  if (!res.ok) { toast('保存失败'); return; }
  const updated = await res.json();
  const idx = state.records.findIndex((x) => x.id === id);
  if (idx >= 0) state.records[idx] = { ...state.records[idx], ...updated };

  // 改项目会让文件搬进新项目并改名，id 随之变化，详情面板得关掉重开
  if (updated.id && updated.id !== id) {
    closeDrawer();
    toast(`已归入「${updated.project}」，文件重命名为 ${updated.fileName}`);
    await load();
    return;
  }

  const hint = $('#saveHint');
  hint.classList.add('on');
  setTimeout(() => hint.classList.remove('on'), 1200);

  renderNav();
  renderList();
  renderDash();
}

function closeDrawer() {
  state.openId = null;
  $('#drawer').classList.add('hidden');
  $('#mask').classList.add('hidden');
}

/* ---------------- 导入 ---------------- */

function openImport(files) {
  if (!files || !files.length) return;
  state.pendingFiles = Array.from(files).filter((f) => /\.pdf$/i.test(f.name));
  if (!state.pendingFiles.length) { toast('只支持 PDF 文件'); return; }

  const pj = projects();
  $('#importProject').innerHTML = ['未分类', ...pj]
    .map((p) => `<option value="${esc(p)}">${esc(p)}</option>`).join('');
  $('#importNewProject').value = state.filter.project !== 'ALL' ? state.filter.project : '';
  $('#modalDesc').textContent = `已选择 ${state.pendingFiles.length} 个文件，将复制到数据目录下对应项目的文件夹。`;
  $('#modalWrap').classList.remove('hidden');
}

async function doImport() {
  const files = state.pendingFiles || [];
  const custom = $('#importNewProject').value.trim();
  const project = custom || $('#importProject').value || '未分类';
  const btn = $('#modalOk');
  btn.disabled = true;
  btn.textContent = '导入中…';

  let ok = 0;
  let renamed = 0;
  let noName = 0;
  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    btn.textContent = `导入中 ${i + 1}/${files.length}`;
    try {
      const res = await fetch(`/api/import?name=${encodeURIComponent(f.name)}&project=${encodeURIComponent(project)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: f,
      });
      if (res.ok) {
        ok++;
        const rec = await res.json().catch(() => null);
        if (rec && rec.renameError) noName++;
        else if (rec) renamed++;
      }
    } catch { /* 单个失败继续 */ }
  }

  btn.disabled = false;
  btn.textContent = '开始导入';
  $('#modalWrap').classList.add('hidden');
  $('#importNewProject').value = '';
  state.pendingFiles = null;
  toast(`导入完成 ${ok}/${files.length}${renamed ? `，${renamed} 张已按规则命名` : ''}${noName ? `，${noName} 张未识别金额保留原名` : ''}`);
  await load();
}

/* ---------------- 邮箱导入 ---------------- */

const mailState = { cfg: null, mails: [], picked: new Set() };

const mailKey = (m) => `${m.folder || 'INBOX'}:${m.uid}`;

function mailErr(msg) {
  return `<div class="mail-err">${esc(msg)}</div>`;
}

async function openMail() {
  $('#mailWrap').classList.remove('hidden');
  $('#mailTitle').textContent = '从邮箱导入发票';
  $('#mailDesc').textContent = '连接邮箱的 IMAP 服务，把带 PDF 附件、或正文里有「点击下载电子发票」的邮件挑出来导入。授权码只保存在本机。';
  $('#mailBody').innerHTML = '<div class="mail-loading"><span class="spin"></span>正在读取设置…</div>';
  $('#mailFoot').innerHTML = '';
  try {
    const cfg = await fetch('/api/mail/config').then((r) => r.json());
    mailState.cfg = cfg;
    if (cfg.configured) renderMailScan();
    else renderMailSetup(cfg);
  } catch (e) {
    renderMailSetup(null, `读取设置失败：${e.message}`);
  }
}

function closeMail() {
  $('#mailWrap').classList.add('hidden');
  mailState.mails = [];
  mailState.picked = new Set();
}

function renderMailSetup(cfg, err) {
  const presets = (cfg && cfg.presets) || [];
  const host = (cfg && cfg.host) || 'imap.qq.com';
  const cur = presets.find((p) => p.host === host);
  $('#mailBody').innerHTML = `
    ${err ? mailErr(err) : ''}
    <label class="field"><span>邮箱地址</span>
      <input id="mailUser" placeholder="you@qq.com" value="${esc((cfg && cfg.user) || '')}" autocomplete="off" spellcheck="false">
    </label>
    <div class="mail-row">
      <label class="field"><span>IMAP 服务器</span>
        <select id="mailHost">
          ${presets.map((p) => `<option value="${esc(p.host)}"${p.host === host ? ' selected' : ''}>${esc(p.label)}</option>`).join('')}
        </select>
      </label>
      <label class="field"><span>授权码</span>
        <input id="mailPass" type="password" placeholder="不是登录密码" autocomplete="off" spellcheck="false">
      </label>
    </div>
    <div class="mail-tip" id="mailHint">
      <b>${esc(cur ? cur.label : '邮箱')}</b>：${esc(cur ? cur.hint : '请填写邮箱服务商提供的 IMAP 地址')}
      <ol>
        <li>登录邮箱网页版，进「设置 → 账号」</li>
        <li>开启「IMAP/SMTP 服务」，按提示生成<b>授权码</b>（16 位字母）</li>
        <li>把授权码填在上面，不是邮箱登录密码</li>
      </ol>
    </div>`;
  $('#mailFoot').innerHTML = `
    <button class="btn" id="mailCancel">取消</button>
    <button class="btn-primary" id="mailSaveBtn">测试并保存</button>`;

  $('#mailCancel').onclick = closeMail;
  $('#mailHost').onchange = () => {
    const p = presets.find((x) => x.host === $('#mailHost').value);
    const hint = $('#mailHint');
    const first = hint.querySelector('b');
    if (first) first.textContent = p ? p.label : '邮箱';
    hint.childNodes[1].nodeValue = `：${p ? p.hint : '请填写邮箱服务商提供的 IMAP 地址'}`;
  };
  $('#mailSaveBtn').onclick = mailSave;
}

async function mailSave() {
  const user = ($('#mailUser').value || '').trim();
  const pass = ($('#mailPass').value || '').trim();
  const host = $('#mailHost').value;
  if (!user) return toast('请填写邮箱地址');
  if (!pass && !(mailState.cfg && mailState.cfg.configured)) return toast('请填写授权码');

  const btn = $('#mailSaveBtn');
  btn.disabled = true;
  btn.textContent = '正在连接…';
  try {
    const t = await fetch('/api/mail/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ user, pass, host, port: 993 }),
    }).then((r) => r.json());
    if (!t.ok) {
      renderMailSetup({ ...mailState.cfg, user, host }, t.error || '连接失败');
      return;
    }
    await fetch('/api/mail/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ user, pass, host, port: 993 }),
    });
    mailState.cfg = { ...mailState.cfg, configured: true, user, host };
    toast('邮箱已连接');
    renderMailScan();
  } catch (e) {
    renderMailSetup({ ...mailState.cfg, user, host }, e.message);
  }
}

async function renderMailScan() {
  const cfg = mailState.cfg || {};
  $('#mailBody').innerHTML = `
    <div class="mail-acct">
      <span>已连接 <b>${esc(cfg.user || '')}</b></span>
      <button class="link" id="mailReconfig">修改设置</button>
    </div>
    <div class="mail-row">
      <label class="field"><span>时间范围</span>
        <select id="mailDays">
          <option value="3" selected>最近 3 天</option>
          <option value="7">最近 7 天</option>
          <option value="30">最近 30 天</option>
          <option value="60">最近 60 天</option>
          <option value="180">最近半年</option>
          <option value="365">最近一年</option>
        </select>
      </label>
      <label class="field"><span>邮件文件夹</span>
        <select id="mailFolder"><option value="INBOX">收件箱</option></select>
      </label>
    </div>
    <div id="mailResult"></div>`;
  $('#mailFoot').innerHTML = `
    <button class="btn" id="mailCancel">关闭</button>
    <button class="btn-primary" id="mailScanBtn">扫描邮箱</button>`;
  $('#mailCancel').onclick = closeMail;
  $('#mailReconfig').onclick = () => renderMailSetup(cfg);
  $('#mailScanBtn').onclick = mailScan;

  // 后端可能已经有配置，顺便把文件夹列表补齐
  fetch('/api/mail/folders').then((r) => r.json()).then((r) => {
    if (!r.ok || !r.folders) return;
    const sel = $('#mailFolder');
    if (!sel) return;
    sel.innerHTML = r.folders.map((f) => {
      const label = f.name || f.path;
      return `<option value="${esc(f.path)}"${f.path === 'INBOX' ? ' selected' : ''}>${esc(label)}</option>`;
    }).join('') || '<option value="INBOX">收件箱</option>';
  }).catch(() => {});
}

async function mailScan() {
  const days = Number($('#mailDays').value);
  const folder = $('#mailFolder').value;
  const box = $('#mailResult');
  box.innerHTML = `<div class="mail-loading"><span class="spin"></span>正在扫描最近 ${days} 天的邮件…</div>`;
  const btn = $('#mailScanBtn');
  btn.disabled = true;
  try {
    const r = await fetch('/api/mail/scan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ days, folder }),
    }).then((x) => x.json());
    if (!r.ok) { box.innerHTML = mailErr(r.error || '扫描失败'); return; }
    mailState.mails = r.mails || [];
    mailState.stats = r.stats || null;
    renderMailList();
  } catch (e) {
    box.innerHTML = mailErr(e.message);
  } finally {
    btn.disabled = false;
  }
}

function renderMailList() {
  const mails = mailState.mails;
  const linkMails = mails.filter((m) => m.kind === 'link').length;
  mailState.picked = new Set(mails.filter((m) => !m.imported).map(mailKey));

  if (!mails.length) {
    const s = mailState.stats || {};
    const bits = [];
    if (s.scanned) bits.push(`扫描了 ${s.scanned} 封邮件`);
    if (s.otherFiles) bits.push(`${s.otherFiles} 个非 PDF 附件（压缩包、图片暂不支持）`);
    if (s.bodiesRead) bits.push(`读了 ${s.bodiesRead} 封正文，没找到下载链接`);
    if (s.bodiesSkipped) bits.push(`${s.bodiesSkipped} 封超出单次上限未读正文`);
    $('#mailResult').innerHTML = `<div class="mail-loading">这个范围内没有找到能取到 PDF 的邮件${bits.length ? `<br><span style="font-size:11px">${esc(bits.join('，'))}</span>` : ''}</div>`;
    $('#mailFoot').innerHTML = '<button class="btn" id="mailCancel">关闭</button><button class="btn" id="mailAgain">换个范围</button>';
    $('#mailCancel').onclick = closeMail;
    $('#mailAgain').onclick = renderMailScan;
    return;
  }

  const stats = mailState.stats;
  const parts = [];
  if (mails.length - linkMails) parts.push(`${mails.length - linkMails} 封带 PDF 附件`);
  if (linkMails) parts.push(`${linkMails} 封正文里有下载链接`);
  $('#mailResult').innerHTML = `
    <div class="mail-sum">
      <span>找到 ${mails.length} 封邮件：${parts.join('、')}${stats ? `（扫描了 ${stats.scanned} 封）` : ''}</span>
      <button class="link" id="mailToggleAll">全选 / 全不选</button>
    </div>
    <div class="mail-list">
      ${mails.map((m) => {
        const k = mailKey(m);
        const on = mailState.picked.has(k);
        const isLink = m.kind === 'link';
        const nAtt = (m.attachments || []).length;
        const nLink = (m.links || []).length;
        const size = isLink ? '' : fmtSize(m.totalSize);
        const amount = m.meta && m.meta.amount ? `¥${esc(m.meta.amount)}` : '';
        const badge = isLink
          ? `<span class="mail-badge link" title="${esc((m.links || []).map((l) => l.label).join(' / '))}">链接下载${nLink > 1 ? ` ×${nLink}` : ''}</span>`
          : `<span class="mail-badge att">${nAtt} 个 PDF${size}</span>`;
        return `<label class="mail-item${m.imported ? ' done' : ''}" data-key="${esc(k)}">
          <input type="checkbox" data-key="${esc(k)}"${on ? ' checked' : ''}>
          <span class="txt">
            <span class="subj">${esc(m.subject)}</span>
            <span class="meta">
              <span>${esc(m.from)}</span>
              <span>${esc(shortDate(m.date))}</span>
              ${badge}
              ${amount ? `<span class="mail-badge amt">${amount}</span>` : ''}
              ${m.imported ? '<span class="mail-badge">已导入</span>' : ''}
            </span>
          </span>
        </label>`;
      }).join('')}
    </div>
    <div class="mail-row" style="margin-top:12px">
      <label class="field" style="margin-bottom:0"><span>归入项目</span>
        <select id="mailProject">
          ${['未分类', ...projects()].map((p) => `<option value="${esc(p)}"${p === state.filter.project ? ' selected' : ''}>${esc(p)}</option>`).join('')}
        </select>
      </label>
      <label class="field" style="margin-bottom:0"><span>或新建项目</span>
        <input id="mailNewProject" placeholder="留空则用左边项目">
      </label>
    </div>`;

  $('#mailFoot').innerHTML = `
    <button class="btn" id="mailCancel">取消</button>
    <button class="btn-primary" id="mailImportBtn">导入选中</button>`;
  $('#mailCancel').onclick = closeMail;
  $('#mailImportBtn').onclick = mailImport;

  // 用 onchange 赋值而不是 addEventListener：重复扫描时不会叠加监听器
  $('#mailResult').onchange = (e) => {
    const cb = e.target.closest('input[type="checkbox"][data-key]');
    if (!cb) return;
    if (cb.checked) mailState.picked.add(cb.dataset.key);
    else mailState.picked.delete(cb.dataset.key);
    syncMailCount();
  };

  $('#mailToggleAll').onclick = () => {
    // 只全选「没导入过」的，避免手一抖把历史邮件重复导一遍
    const pool = mails.filter((m) => !m.imported).map(mailKey);
    const allOn = pool.length > 0 && pool.every((k) => mailState.picked.has(k));
    mailState.picked = allOn ? new Set() : new Set(pool);
    $$('#mailResult input[type="checkbox"][data-key]').forEach((cb) => {
      cb.checked = mailState.picked.has(cb.dataset.key);
    });
    syncMailCount();
  };
  syncMailCount();
}

function syncMailCount() {
  const btn = $('#mailImportBtn');
  if (!btn) return;
  const n = mailState.picked.size;
  btn.textContent = n ? `导入选中（${n} 封）` : '导入选中';
  btn.disabled = n === 0;
}

async function mailImport() {
  const picked = mailState.mails.filter((m) => mailState.picked.has(mailKey(m)));
  if (!picked.length) return toast('先勾选要导入的邮件');

  const custom = ($('#mailNewProject') && $('#mailNewProject').value.trim()) || '';
  const project = custom || ($('#mailProject') ? $('#mailProject').value : '未分类');

  const btn = $('#mailImportBtn');
  btn.disabled = true;
  const hasLink = picked.some((m) => m.kind === 'link');
  btn.textContent = hasLink ? '正在取发票…' : '正在下载附件…';

  const failBlock = (list) => {
    if (!list || !list.length) return '';
    return `<div class="mail-err"><b>${list.length} 个没取到：</b><ul style="margin:6px 0 0;padding-left:16px">${
      list.slice(0, 6).map((e) => `<li>${esc(e.subject || '')} — ${esc(e.reason || e.error || '')}</li>`).join('')
    }${list.length > 6 ? `<li>……还有 ${list.length - 6} 个</li>` : ''}</ul></div>`;
  };

  try {
    const r = await fetch('/api/mail/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ project, mails: picked }),
    }).then((x) => x.json());

    const errs = [...(r.errors || []), ...(r.failed || [])];

    if (!r.ok) {
      btn.disabled = false;
      btn.textContent = '导入选中';
      if (errs.length) $('#mailResult').insertAdjacentHTML('afterbegin', failBlock(errs));
      toast(r.error || '导入失败');
      return;
    }

    const noName = (r.records || []).filter((x) => x.renameError).length;
    let msg = `从邮箱导入 ${r.imported} 张发票${noName ? `，${noName} 张未识别金额保留原名` : ''}`;

    if (errs.length) {
      // 有失败就停在弹窗里，把原因写清楚，别让用户以为全成功了
      msg += `，${errs.length} 个没取到`;
      btn.disabled = false;
      btn.textContent = '导入选中';
      mailState.mails = mailState.mails.map((m) =>
        picked.some((p) => mailKey(p) === mailKey(m)) ? { ...m, imported: true } : m);
      renderMailList();
      $('#mailResult').insertAdjacentHTML('afterbegin', failBlock(errs));
      await load();
      toast(msg);
      return;
    }

    closeMail();
    await load();
    toast(msg);
  } catch (e) {
    btn.disabled = false;
    btn.textContent = '导入选中';
    toast(`导入失败：${e.message}`);
  }
}

/* ---------------- 事件绑定 ---------------- */

function bind() {
  $('#btnMail').onclick = openMail;
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !$('#mailWrap').classList.contains('hidden')) closeMail();
  });

  $('#seg').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    state.mode = b.dataset.mode;
    $$('#seg button').forEach((x) => x.classList.toggle('on', x === b));
    $('#listView').classList.toggle('hidden', state.mode !== 'list');
    $('#dashView').classList.toggle('hidden', state.mode !== 'dash');
  });

  $('#nav').addEventListener('click', (e) => {
    if (e.target.closest('.nav-add')) {
      e.stopPropagation();
      startAddProject();
      return;
    }
    if (e.target.closest('.nav-item.adding') || e.target.tagName === 'INPUT') return;
    const item = e.target.closest('.nav-item');
    if (!item) return;
    const kind = item.dataset.kind;
    if (kind === 'all') state.filter = { project: 'ALL', status: 'ALL', q: state.filter.q };
    if (kind === 'project') state.filter = { project: item.dataset.value, status: 'ALL', q: state.filter.q };
    if (kind === 'status') state.filter = { project: 'ALL', status: item.dataset.value, q: state.filter.q };
    markActive();
    renderList();
    renderDash();
  });

  $('#nav').addEventListener('dblclick', (e) => {
    const item = e.target.closest('.nav-item[data-kind="project"]');
    if (!item || e.target.closest('input')) return;
    e.preventDefault();
    startRename(item.dataset.value);
  });

  $('#nav').addEventListener('contextmenu', (e) => {
    const item = e.target.closest('.nav-item[data-kind="project"]');
    if (!item) return;
    e.preventDefault();
    const name = item.dataset.value;
    showMenu(e.clientX, e.clientY, [
      { label: '重命名', act: 'rename' },
      { label: '删除项目', act: 'delete', danger: true },
    ], (act) => {
      if (act === 'rename') startRename(name);
      if (act === 'delete') askDeleteProject(name);
    });
  });

  $('#ctxmenu').addEventListener('click', (e) => {
    const el = e.target.closest('.ctx-item');
    if (!el) return;
    const pick = $('#ctxmenu')._onPick;
    hideCtx();
    if (pick) pick(el.dataset.act);
  });

  document.addEventListener('click', (e) => {
    if (e.target.closest('#ctxmenu')) return;
    if (Date.now() - menuOpenedAt < 200) return;
    hideCtx();
  });
  window.addEventListener('blur', hideCtx);
  window.addEventListener('scroll', hideCtx, true);

  $('#cfmCancel').onclick = () => $('#confirmWrap').classList.add('hidden');

  $('#search').addEventListener('input', (e) => {
    state.filter.q = e.target.value;
    renderList();
    renderDash();
  });

  $('#listView').addEventListener('click', (e) => {
    if (e.target.closest('#bStatus')) { askBatchStatus(e.target.closest('#bStatus')); return; }
    if (e.target.closest('#bMove')) { askBatchMove(e.target.closest('#bMove')); return; }
    if (e.target.closest('#bReveal')) { revealSelected(); return; }
    if (e.target.closest('#bDelete')) { askDeleteInvoices(Array.from(state.selected)); return; }

    const rev = e.target.closest('[data-reveal]');
    if (rev) {
      e.stopPropagation();
      fetch(`/api/reveal/${rev.dataset.reveal}`, { method: 'POST' });
      return;
    }
    if (e.target.classList.contains('rowcheck') || e.target.id === 'checkAll') return;

    const tr = e.target.closest('tr[data-id]');
    if (!tr) return;
    if (state.batch) toggleSelect(tr.dataset.id);
    else openDrawer(tr.dataset.id);
  });

  $('#listView').addEventListener('change', (e) => {
    if (e.target.id === 'checkAll') {
      const vis = filtered();
      if (e.target.checked) vis.forEach((r) => state.selected.add(r.id));
      else vis.forEach((r) => state.selected.delete(r.id));
      updateSelectionUI();
      return;
    }
    if (e.target.classList.contains('rowcheck') && e.target.dataset.check) {
      toggleSelect(e.target.dataset.check);
    }
  });

  $('#btnBatch').onclick = () => toggleBatch(!state.batch);

  $('#cfmCheck').addEventListener('change', (e) => {
    $('#cfmOk').disabled = !e.target.checked;
  });

  $('#cfmOk').onclick = () => {
    const hasInput = !$('#cfmInputWrap').classList.contains('hidden');
    const val = hasInput ? $('#cfmInput').value.trim() : null;
    $('#confirmWrap').classList.add('hidden');
    const h = confirmHandler;
    confirmHandler = null;
    if (h) h(val);
  };

  $('#dashView').addEventListener('click', (e) => {
    // 「看全部」：清掉范围回到全库视图
    if (e.target.closest('[data-act="clear-scope"]')) {
      state.filter = { project: 'ALL', status: 'ALL', q: '' };
      const q = $('#search');
      if (q) q.value = '';
      markActive();
      renderNav();
      renderList();
      renderDash();
      return;
    }
    const a = e.target.closest('.attention');
    if (!a) return;
    if (a.dataset.act === 'dup') {
      toast('重复的发票在列表中带红点标记');
      $('#seg button[data-mode="list"]').click();
    }
    if (a.dataset.act === 'review') {
      // 保留当前项目范围，只把状态和搜索放开
      state.filter = { project: state.filter.project, status: 'ALL', q: '' };
      const q = $('#search');
      if (q) q.value = '';
      $('#seg button[data-mode="list"]').click();
      markActive(); renderList(); renderDash();
    }
  });

  $('#mask').addEventListener('click', closeDrawer);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      hideCtx();
      closeDrawer();
      $('#modalWrap').classList.add('hidden');
      $('#confirmWrap').classList.add('hidden');
    }
  });

  $('#btnImport').onclick = () => $('#filePicker').click();
  $('#filePicker').addEventListener('change', (e) => {
    openImport(e.target.files);
    e.target.value = '';
  });

  $('#modalCancel').onclick = () => {
    $('#modalWrap').classList.add('hidden');
    state.pendingFiles = null;
  };
  $('#modalOk').onclick = doImport;

  $('#btnScan').onclick = async () => {
    const b = $('#btnScan');
    b.disabled = true;
    b.textContent = '扫描中…';
    try {
      const r = await fetch('/api/scan', { method: 'POST' }).then((x) => x.json());
      if (!r.ok) toast(r.error || '扫描失败');
      else toast(`扫描完成：新增 ${r.added}，更新 ${r.updated}，移除 ${r.removed}`);
      await load();
    } finally {
      b.disabled = false;
      b.textContent = '重新扫描';
    }
  };

  $('#btnExport').onclick = () => {
    const p = new URLSearchParams({
      project: state.filter.project || 'ALL',
      status: state.filter.status || 'ALL',
      q: state.filter.q || '',
    });
    toast('正在生成 BOM 表…');
    // 用隐藏链接触发下载，避免 window.open 在 Electron 里弹出一个空白窗口
    const d = new Date();
    const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
    const a = document.createElement('a');
    a.href = `/api/export.xlsx?${p.toString()}`;
    a.download = `发票BOM-${stamp}.xlsx`;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    setTimeout(() => a.remove(), 1000);
  };
  $('#btnNormalize').onclick = askNormalize;
  $('#btnRevealRoot').onclick = () => fetch('/api/reveal-root', { method: 'POST' });
  $('#btnChangeRoot').onclick = async () => {
    const p = prompt('输入新的发票目录（绝对路径）', state.root);
    if (!p) return;
    const r = await fetch('/api/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ root: p.trim() }),
    }).then((x) => x.json());
    if (r.ok) { await fetch('/api/scan', { method: 'POST' }); await load(); toast('目录已切换'); }
    else toast(r.error || '切换失败');
  };

  let dragDepth = 0;
  window.addEventListener('dragenter', (e) => {
    if (!e.dataTransfer || !Array.from(e.dataTransfer.types).includes('Files')) return;
    dragDepth++;
    document.body.classList.add('drag-over');
  });
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('dragleave', () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) document.body.classList.remove('drag-over');
  });
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    dragDepth = 0;
    document.body.classList.remove('drag-over');
    if (e.dataTransfer && e.dataTransfer.files.length) openImport(e.dataTransfer.files);
  });
}

bind();
load().catch((e) => {
  document.body.innerHTML = `<div class="empty"><h2>无法连接本地服务</h2><p>${esc(e.message)}</p></div>`;
});
