'use strict';

/** 验证仪表盘是否跟着侧栏的选择走 */
const { chromium } = require('playwright-core');
const path = require('path');

const snap = (page) => page.evaluate(() => {
  const kpis = [...document.querySelectorAll('#dashView .kpi')].map((k) => ({
    k: k.querySelector('.k').textContent.trim(),
    v: k.querySelector('.v').textContent.trim(),
    s: k.querySelector('.s').textContent.trim(),
  }));
  const scope = document.querySelector('.dash-scope');
  const cards = [...document.querySelectorAll('#dashView .card h3')].map((h) => h.textContent.replace(/\s+/g, ' ').trim());
  const bars = [...document.querySelectorAll('#dashView .hbar .lbl')].map((x) => x.textContent.trim());
  const empty = document.querySelector('#dashView .empty h2')?.textContent.trim() || '';
  return {
    scope: scope ? scope.textContent.replace(/\s+/g, ' ').trim() : '',
    kpis,
    cards: cards.slice(0, 2),
    bars: bars.slice(0, 4),
    empty,
  };
});

(async () => {
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));

  await page.goto('http://127.0.0.1:7788', { waitUntil: 'networkidle' });
  await page.waitForTimeout(700);
  await page.click('#seg button[data-mode="dash"]');
  await page.waitForTimeout(500);

  const show = async (label) => {
    const s = await snap(page);
    console.log(`\n【${label}】`);
    console.log('  范围条：', s.scope);
    console.log('  KPI：', s.kpis.map((x) => `${x.k}=${x.v}（${x.s}）`).join(' | '));
    console.log('  卡片：', s.cards.join(' / '));
    console.log('  分布：', s.bars.join(', '));
    return s;
  };

  const all = await show('全部票据（默认）');
  await page.screenshot({ path: path.join(__dirname, '..', 'shot-dash-all.png') });

  // 点项目：菲零科技报销项目
  await page.evaluate(() => {
    [...document.querySelectorAll('#nav .nav-item[data-kind="project"]')]
      .find((el) => el.dataset.value === '菲零科技报销项目').click();
  });
  await page.waitForTimeout(400);
  const fl = await show('菲零科技报销项目');
  await page.screenshot({ path: path.join(__dirname, '..', 'shot-dash-project.png') });

  // 点状态：待报销
  await page.evaluate(() => {
    [...document.querySelectorAll('#nav .nav-item[data-kind="status"]')]
      .find((el) => el.dataset.value === 'todo').click();
  });
  await page.waitForTimeout(400);
  const todo = await show('待报销');
  await page.screenshot({ path: path.join(__dirname, '..', 'shot-dash-todo.png') });

  // 点「看全部」
  await page.click('[data-act="clear-scope"]');
  await page.waitForTimeout(400);
  const back = await show('点「看全部」之后');

  // 断言
  const checks = [
    ['全部：21 张', all.kpis[0].s.includes('21 张')],
    ['全部：合计 2,145.17', all.kpis[0].v.includes('2,145.17')],
    ['全部：项目分布 3 个项目', all.cards[1].includes('3 个项目')],
    ['菲零：范围条含项目名', fl.scope.includes('菲零科技报销项目')],
    ['菲零：3 张', fl.kpis[0].s.includes('3 张')],
    ['菲零：合计 260.80', fl.kpis[0].v.includes('260.80')],
    ['菲零：侧卡换成报销状态分布', fl.cards[1].includes('报销状态分布')],
    ['待报销：5 张', todo.kpis[0].s.includes('5 张')],
    ['待报销：金额 350.79', todo.kpis[0].v.includes('350.79')],
    ['待报销：第二个 KPI 换成销售方', todo.kpis[1].k === '涉及销售方'],
    ['待报销：范围条含待报销', todo.scope.includes('待报销')],
    ['看全部：恢复 21 张', back.kpis[0].s.includes('21 张')],
  ];
  console.log('\n断言：');
  let bad = 0;
  for (const [name, ok] of checks) { if (!ok) bad++; console.log(`  ${ok ? '✓' : '✗'} ${name}`); }
  console.log(bad ? `\n有 ${bad} 项不符` : '\n全部符合');
  console.log('页面错误：', JSON.stringify(errors.slice(0, 3)));

  await browser.close();
})().catch((e) => { console.error('失败：', e.message); process.exit(1); });
