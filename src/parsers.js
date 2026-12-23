'use strict';

/* ---------- 通用工具 ---------- */

function parseMoney(s) {
  if (s == null) return null;
  const cleaned = String(s).replace(/[¥￥,，\s]/g, '');
  const m = cleaned.match(/-?\d+(?:\.\d+)?/);
  if (!m) return null;
  const v = Number(m[0]);
  return Number.isFinite(v) ? Math.round(v * 100) / 100 : null;
}

function round2(v) {
  return Math.round(v * 100) / 100;
}

function normDate(s) {
  if (!s) return null;
  const m = String(s).match(/(\d{4})\s*[年\-\/.]\s*(\d{1,2})\s*[月\-\/.]\s*(\d{1,2})/);
  if (!m) return null;
  const mm = String(m[2]).padStart(2, '0');
  const dd = String(m[3]).padStart(2, '0');
  return `${m[1]}-${mm}-${dd}`;
}

function pick(text, re, group = 1) {
  const m = text.match(re);
  return m ? (m[group] || '').trim() : null;
}

function pickAll(text, re, group = 1) {
  const out = [];
  const rx = new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g');
  let m;
  while ((m = rx.exec(text)) !== null) {
    const v = (m[group] || '').trim();
    if (v) out.push(v);
    if (m.index === rx.lastIndex) rx.lastIndex++;
  }
  return out;
}

/* ---------- 发票（电子发票 / 数电票） ---------- */

const ITEM_HEADER = /项目名称|货物或应税劳务|服务名称/;
const ITEM_STOP = /^(小\s*计|合\s*计|价税合计|备\s*注|开票人|收款人|复核|销售方|购买方|共\s*\d+\s*页)/;

const UNIT_WORDS = new Set(['台', '个', '项', '片', '箱', '间夜', '张', '份', '次', '套', '米', '件', '只', '瓶', '包', '本', '块', '吨', '千克', 'kg', 'm', '平方米', '天', '晚', '人']);

function parseItemRow(line) {
  if (!line) return null;
  let rate = null;
  const rateM = line.match(/(\d{1,2})\s*%/);
  if (rateM) rate = Number(rateM[1]);

  const stripped = rateM ? line.replace(rateM[0], ' ') : line;
  const tokens = stripped.split(/\s+/).filter(Boolean);
  if (tokens.length < 3) return null;

  const numRe = /^-?[\d,]+(?:\.\d+)?$/;
  const firstNum = tokens.findIndex((t) => numRe.test(t));
  if (firstNum <= 0) return null;

  const head = tokens.slice(0, firstNum);
  const nums = tokens.slice(firstNum).map(parseMoney).filter((n) => n !== null);
  if (!nums.length) return null;

  const name = head[0] || '';
  let spec = head[1] || '';
  let unit = head[2] || '';
  if (spec && UNIT_WORDS.has(spec) && !unit) {
    unit = spec;
    spec = '';
  }

  let qty = null;
  let price = null;
  let amount = null;
  let tax = null;

  if (nums.length >= 4) {
    [qty, price, amount, tax] = nums.slice(-4);
  } else if (nums.length === 3) {
    [qty, price, amount] = nums;
  } else if (nums.length === 2) {
    [amount, tax] = nums;
  } else {
    [amount] = nums;
  }

  const rawName = name || '';
  const catMatch = rawName.match(/^\*([^*]+)\*/);
  const cat = catMatch ? catMatch[1] : '';
  const cleanName = catMatch ? rawName.slice(catMatch[0].length).trim() : rawName;

  return { name: cleanName || rawName, cat, spec, unit, qty, price, amount, tax, rate };
}

function parseInvoiceText(extracted) {
  const lines = extracted.lines.map((l) => l.text);
  const text = lines.join('\n');
  const flat = text.replace(/\n/g, ' ');

  const warnings = [];
  const number = pick(flat, /发票号码[:：]\s*([0-9]{8,20})/) ||
    pick(flat, /(?:^|\s)(\d{20})(?:\s|$)/);
  const code = pick(flat, /发票代码[:：]\s*([0-9]{10,12})/);
  const issueDate = normDate(pick(flat, /开票日期[:：]\s*([^\s]+)/) || '') ||
    normDate(pick(flat, /(\d{4}年\d{1,2}月\d{1,2}日)/) || '');

  const names = pickAll(text, /名称[:：]\s*([^\s]+)/);
  const taxNos = pickAll(text, /(?:统一社会信用代码|纳税人识别号)[:：\/]?\s*([0-9A-Z]{15,20})/i);

  const buyerName = names[0] || null;
  const sellerName = names[1] || null;
  const buyerTaxNo = taxNos[0] || null;
  const sellerTaxNo = taxNos[1] || null;

  let totalAmount = pick(flat, /[（(]小写[）)]\s*[¥￥]?\s*(-?[\d,]+\.\d{2})/);
  totalAmount = parseMoney(totalAmount);
  if (totalAmount === null) {
    const big = flat.match(/价税合计[^0-9\-]{0,20}(-?[\d,]+\.\d{2})/);
    totalAmount = parseMoney(big && big[1]);
  }

  let amountExTax = null;
  let taxAmount = null;
  const sumLine = flat.match(/合\s*计\s*[¥￥]?\s*(-?[\d,]+\.\d{2})\s*[¥￥]?\s*(-?[\d,]+\.\d{2})/);
  if (sumLine) {
    amountExTax = parseMoney(sumLine[1]);
    taxAmount = parseMoney(sumLine[2]);
  }
  if (totalAmount !== null && amountExTax !== null && taxAmount === null) {
    taxAmount = Math.round((totalAmount - amountExTax) * 100) / 100;
  }

  const items = [];
  const hIdx = lines.findIndex((l) => ITEM_HEADER.test(l) && /数\s*量|单\s*价|金\s*额/.test(l));
  if (hIdx >= 0) {
    for (let i = hIdx + 1; i < lines.length; i++) {
      const line = lines[i];
      if (/^--- 第 \d+ 页 ---$/.test(line)) continue;
      if (ITEM_STOP.test(line)) break;
      if (ITEM_HEADER.test(line) && /数\s*量/.test(line)) continue;
      const row = parseItemRow(line);
      if (!row || !row.name) continue;

      // 数电票的折扣行：只有金额和税额、没有数量，合并到上一条
      if (items.length && row.qty == null && row.price == null && row.amount != null && row.amount < 0) {
        const prev = items[items.length - 1];
        prev.amount = round2((prev.amount || 0) + row.amount);
        if (row.tax != null && prev.tax != null) prev.tax = round2(prev.tax + row.tax);
        continue;
      }
      items.push(row);
    }
  }

  let category = '电子发票（普通发票）';
  if (/行程单/.test(text)) category = '航空运输电子客票行程单';
  else if (/增值税专用发票|专用发票/.test(text)) category = '增值税专用发票';
  else if (/普通发票/.test(text)) category = '电子发票（普通发票）';

  const remark = pick(flat, /备\s*注[:：]\s*(.+?)(?:\s+开票人|$)/);
  const isRed = /红字|冲红|负数/.test(text) || (totalAmount !== null && totalAmount < 0);

  const fields = { number, issueDate, sellerName, totalAmount };
  const found = Object.values(fields).filter((v) => v !== null && v !== '').length;

  return {
    kind: 'invoice',
    category,
    invoiceNumber: number,
    invoiceCode: code,
    issueDate,
    buyerName,
    buyerTaxNo,
    sellerName,
    sellerTaxNo,
    amountExTax,
    taxAmount,
    totalAmount,
    remark: remark || '',
    isRed,
    items,
    confidence: Math.round((found / 4) * 100),
    warnings,
  };
}

/* ---------- 航空运输电子客票行程单 ---------- */

function parseItineraryText(extracted) {
  const text = extracted.lines.map((l) => l.text).join('\n');
  const flat = text.replace(/\n/g, ' ');

  const ticketNo = pick(flat, /电子客票号码[:：]\s*([\d\-]{8,25})/);
  const passenger = pick(flat, /旅客姓名[:：]\s*([^\s　]+)/);
  const flight = pick(flat, /航班号[:：]\s*([A-Z0-9]{2,8}\d{0,4})/i);
  const dep = pick(flat, /自[:：]\s*([^\s　]+)/);
  const arr = pick(flat, /至[:：]\s*([^\s　]+)/);
  const issueDate = normDate(pick(flat, /日期[:：]\s*([^\s　]+)/) || '');
  const fare = parseMoney(pick(flat, /票价[:：]\s*([\d,]+\.\d{2})/));
  const fund = parseMoney(pick(flat, /民航发展基金[:：]\s*([\d,]+\.\d{2})/));
  const fuel = parseMoney(pick(flat, /燃油附加费[:：]\s*([\d,]+\.\d{2})/));
  let totalAmount = parseMoney(pick(flat, /合\s*计[:：]\s*([\d,]+\.\d{2})/));
  if (totalAmount === null && fare !== null) {
    totalAmount = Math.round(((fare || 0) + (fund || 0) + (fuel || 0)) * 100) / 100;
  }
  const carrier = pick(flat, /承运人[:：]\s*([^\s　]+)/);

  const title = [dep, arr].filter(Boolean).join(' → ');
  const items = [{
    name: `机票 ${flight || ''} ${title}`.trim(),
    spec: flight || '',
    unit: '张',
    qty: 1,
    price: fare,
    amount: totalAmount,
    tax: null,
    rate: null,
  }];

  const fields = { ticketNo, issueDate, totalAmount, dep };
  const found = Object.values(fields).filter((v) => v !== null && v !== '').length;

  return {
    kind: 'itinerary',
    category: '航空运输电子客票行程单',
    invoiceNumber: ticketNo,
    invoiceCode: null,
    issueDate,
    buyerName: passenger,
    buyerTaxNo: null,
    sellerName: carrier,
    sellerTaxNo: null,
    amountExTax: fare,
    taxAmount: null,
    totalAmount,
    remark: [flight, title].filter(Boolean).join(' '),
    isRed: false,
    items,
    confidence: Math.round((found / 4) * 100),
    warnings: ['行程单不可抵扣进项税，已按票面合计入账'],
    extra: { passenger, flight, dep, arr, fare, fund, fuel, carrier, ticketNo },
  };
}

/* ---------- 网约车 / 顺风车 / 出租车行程单 ---------- */

const RIDE_PLATFORMS = [
  { code: 'HL', re: /哈啰|哈罗|Hello\s*Travel/i, name: '哈啰出行' },
  { code: 'GD', re: /高德|AMAP/i, name: '高德地图' },
  { code: 'DD', re: /滴滴|DiDi/i, name: '滴滴出行' },
  { code: 'T3', re: /T3\s*出行/i, name: 'T3出行' },
  { code: 'CC', re: /曹操出行/i, name: '曹操出行' },
  { code: 'HXZ', re: /花小猪/i, name: '花小猪打车' },
  { code: 'SQ', re: /首汽约车/i, name: '首汽约车' },
  { code: 'MT', re: /美团打车/i, name: '美团打车' },
  { code: 'SG', re: /享道出行/i, name: '享道出行' },
  { code: 'QC', re: /出租车|打的/i, name: '出租车' },
];

const RIDE_VEHICLE = /顺风车|快车|专车|出租车|拼车|豪华车|特惠|优享|快车|礼橙|企业版|舒适型|经济型/;

/** 表头列名归一：不同平台对同一列的叫法不同，统一后再取数。 */
const COLUMN_ALIAS = [
  [/^序号$|^#$/],
  [/车型|车辆类型|服务类型/],
  [/城市/],
  [/出发时间|上车时间|开始时间|行程开始/],
  [/到达时间|下车时间|结束时间|行程结束/],
  [/起点|上车地点|出发地/],
  [/终点|下车地点|目的地/],
  [/费用类型|费用项目|项目/],
  [/金额|费用|实付|合计/],
];

/**
 * 用表头各列的 x 坐标把表格数据块还原成列。
 * 关键点：单元格文字多为居中，x 会落到表头左边界左侧，
 * 所以必须以「相邻两个表头 x 的中点」作为分列边界，而不是直接用表头 x。
 */
function buildRideRows(extracted) {
  const segs = (extracted.segments || []).filter((s) => s.text && s.text.trim());
  if (!segs.length) return { rows: [], columns: [] };

  const headerSeg = segs.find((s) => /^序号$/.test(s.text));
  if (!headerSeg) return { rows: [], columns: [] };
  const headerY = headerSeg.y;

  const headerCols = segs
    .filter((s) => Math.abs(s.y - headerY) <= 1.5 && s.x >= headerSeg.x - 2)
    .sort((a, b) => a.x - b.x);
  if (headerCols.length < 2) return { rows: [], columns: [] };

  const columns = headerCols.map((c) => {
    let key = null;
    for (let i = 0; i < COLUMN_ALIAS.length; i++) {
      if (COLUMN_ALIAS[i].some((re) => re.test(c.text))) { key = i; break; }
    }
    return { name: c.text, key, x: c.x };
  });

  const bounds = columns.map((c, i) => (
    i === 0 ? -Infinity : (columns[i - 1].x + c.x) / 2
  ));
  const columnOf = (x) => {
    let idx = 0;
    for (let i = 0; i < bounds.length; i++) if (x >= bounds[i]) idx = i;
    return idx;
  };

  const dataSegs = segs.filter((s) => s.y < headerY - 2);
  if (!dataSegs.length) return { rows: [], columns };

  // 同一表格行的单元格可能因文字折行而 y 略有差异，按 y 聚簇还原成行
  const sorted = [...dataSegs].sort((a, b) => b.y - a.y);
  const groups = [];
  let cur = null;
  for (const s of sorted) {
    if (!cur || Math.abs(cur.y - s.y) > 9) {
      cur = { y: s.y, items: [s] };
      groups.push(cur);
    } else {
      cur.items.push(s);
      cur.y = (cur.y * (cur.items.length - 1) + s.y) / cur.items.length;
    }
  }

  const rows = [];
  for (const g of groups) {
    const cells = new Array(columns.length).fill(null).map(() => []);
    for (const s of g.items.sort((a, b) => b.y - a.y || a.x - b.x)) {
      cells[columnOf(s.x)].push(s);
    }
    const joined = cells.map((arr) => {
      let out = '';
      let prevX = null;
      for (const s of arr) {
        // 同一列内：起点 x 基本重合说明是文字折行，直接续写；否则是并列的独立字段，补空格
        if (prevX !== null && Math.abs(s.x - prevX) >= 3) out += ' ';
        out += s.text;
        prevX = s.x;
      }
      return out.replace(/\s+/g, ' ').trim();
    });
    const seq = joined[0];
    // 只保留以纯数字序号开头的行，页码、脚注等会被排除
    if (!/^\d+$/.test(seq)) continue;
    if (/页码|第\s*\d+\s*页/.test(joined.join(' '))) continue;

    const val = (keyName) => {
      const idx = columns.findIndex((c) => c.key === keyName);
      return idx >= 0 ? joined[idx] : '';
    };
    rows.push({
      seq: Number(seq),
      vehicle: val(1),
      city: val(2),
      startTime: val(3),
      endTime: val(4),
      from: val(5),
      to: val(6),
      feeType: val(7),
      amountText: val(8),
    });
  }
  return { rows, columns };
}

function parseRideText(extracted) {
  const text = extracted.lines.map((l) => l.text).join('\n');
  const flat = text.replace(/\n/g, ' ');

  const platform = RIDE_PLATFORMS.find((p) => p.re.test(flat)) || null;

  const phone = pick(flat, /手机号\s*[:：]?\s*(\d{11})/);
  const applyDate = normDate(pick(flat, /申请(?:日期|时间)\s*[:：]?\s*(\d{4}[-/年.]\d{1,2}[-/月.]\d{1,2})/) || '');
  const tripStart = pick(flat, /(?:行程起止日期|行程时间|乘车时间)\s*[:：]?\s*(\d{4}[-/.]\d{1,2}[-/.]\d{1,2}(?:\s+\d{1,2}:\d{2}(?::\d{2})?)?)/);
  const tripEnd = pick(flat, /至\s*(\d{4}[-/.]\d{1,2}[-/.]\d{1,2}(?:\s+\d{1,2}:\d{2}(?::\d{2})?)?)/);
  const tripCount = parseMoney(pick(flat, /共\s*(?:计)?\s*(\d+)\s*(?:个|单|笔)?\s*行程/));
  let total = parseMoney(pick(flat, /合\s*计\s*[:：]?\s*(?:人民币)?\s*([\d,]+\.\d{1,2})/));

  const { rows } = buildRideRows(extracted);

  const items = rows.map((r) => {
    const amount = parseMoney(r.amountText);
    const route = [r.from, r.to].filter(Boolean).join(' → ');
    const head = [r.vehicle || (r.feeType ? '' : ''), route].filter(Boolean).join(' ');
    return {
      name: head || r.feeType || '行程',
      spec: [r.city, r.vehicle].filter(Boolean).join(' '),
      unit: '次',
      qty: 1,
      price: amount,
      amount,
      tax: null,
      rate: null,
    };
  });

  if (total === null) {
    const sum = items.reduce((a, i) => a + (i.amount || 0), 0);
    if (sum > 0) total = round2(sum);
  }

  // 行程单没有发票号码，用「平台+手机号+首程开始时间」生成稳定的行程单号，
  // 这样重复导入同一份行程单仍能被查重拦下。
  const firstRow = rows[0];
  const stamp = (firstRow && firstRow.startTime ? firstRow.startTime : tripStart || applyDate || '')
    .replace(/[^\d]/g, '').slice(0, 14);
  const tripNo = stamp ? `${platform ? platform.code : 'TRIP'}-${phone || 'NA'}-${stamp}` : null;

  const issueDate = applyDate || normDate(tripStart || '');
  const route = firstRow ? [firstRow.from, firstRow.to].filter(Boolean).join(' → ') : '';
  const remark = [
    platform ? platform.name : '网约车',
    firstRow && firstRow.vehicle ? firstRow.vehicle : '',
    route,
    tripCount ? `共 ${Math.round(tripCount)} 程` : '',
  ].filter(Boolean).join(' · ');

  const fields = { tripNo, issueDate, total, phone };
  const found = Object.values(fields).filter((v) => v !== null && v !== '').length;

  return {
    kind: 'ride',
    category: platform ? `${platform.name}行程单` : '网约车行程单',
    invoiceNumber: tripNo,
    invoiceCode: null,
    issueDate,
    buyerName: phone ? `手机号 ${phone}` : null,
    buyerTaxNo: null,
    sellerName: platform ? platform.name : null,
    sellerTaxNo: null,
    amountExTax: null,
    taxAmount: null,
    totalAmount: total,
    remark,
    isRed: false,
    items,
    confidence: Math.round((found / 4) * 100),
    warnings: ['网约车行程单不可抵扣进项税，已按票面合计入账'],
    extra: {
      platform: platform ? platform.name : null,
      phone, tripStart, tripEnd,
      tripCount: tripCount === null ? null : Math.round(tripCount),
      trips: rows,
    },
  };
}

/* ---------- 入口 ---------- */

function parseExtracted(extracted) {
  const text = extracted.lines.map((l) => l.text).join('\n');

  // 航空行程单：有电子客票号码或航班信息
  if (/电子客票号码|航空运输电子客票|航班号/.test(text)) {
    return parseItineraryText(extracted);
  }
  // 网约车 / 顺风车行程单：表格里有「序号」列，抬头写明行程单
  if (/行程单/.test(text) && (/序号/.test(text) || /行程人手机号/.test(text))) {
    return parseRideText(extracted);
  }
  if (/行程单/.test(text) && !/发票号码/.test(text)) {
    return parseItineraryText(extracted);
  }
  if (/发票|价税合计|纳税人识别号/.test(text)) {
    return parseInvoiceText(extracted);
  }
  if (/行程单/.test(text)) return parseItineraryText(extracted);
  return {
    kind: 'unknown',
    category: '未识别',
    invoiceNumber: null,
    invoiceCode: null,
    issueDate: null,
    buyerName: null,
    buyerTaxNo: null,
    sellerName: null,
    sellerTaxNo: null,
    amountExTax: null,
    taxAmount: null,
    totalAmount: null,
    remark: '',
    isRed: false,
    items: [],
    confidence: 0,
    warnings: ['未能识别票种，请手动补录'],
  };
}

module.exports = { parseExtracted, parseMoney, normDate };
