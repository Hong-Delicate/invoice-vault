const { chromium } = require('playwright-core');
const path = require('path');
const fs = require('fs');

const PORT = process.env.PORT || 7788;
const BASE = `http://127.0.0.1:${PORT}`;

(async () => {
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  const errors = [];
  page.on('pageerror', (e) => errors.push('PAGEERROR: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });

  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.waitForTimeout(800);

  // 记录原始摘要，便于收尾还原
  const before = await page.$eval('#listView tbody tr:first-child td:nth-child(4)', (e) => e.textContent.trim());

  // 打开第一张发票
  await page.click('#listView tbody tr:first-child');
  await page.waitForTimeout(700);

  const rowCount = await page.$$eval('#itemsTbl tbody tr', (els) => els.length);
  const header = await page.$eval('#drawer', (e) => (e.querySelector('.sec-title') || {}).textContent || '');
  console.log('商品明细行数:', rowCount, '| 段落标题:', header.trim());

  // 改名第一个商品
  const nameInput = '#itemsTbl tbody tr:first-child [data-k="name"]';
  await page.fill(nameInput, '改名测试-HDMI线');
  await page.$eval(nameInput, (e) => e.blur());
  await page.waitForTimeout(900);

  const afterList = await page.$eval('#listView tbody tr:first-child td:nth-child(4)', (e) => e.textContent.trim());
  console.log('列表摘要:', JSON.stringify(before), '→', JSON.stringify(afterList));

  // 刷新验证是否落盘
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForTimeout(900);
  const afterReload = await page.$eval('#listView tbody tr:first-child td:nth-child(4)', (e) => e.textContent.trim());
  console.log('刷新后列表摘要:', JSON.stringify(afterReload));

  // 再开抽屉确认输入框里是新值
  await page.click('#listView tbody tr:first-child');
  await page.waitForTimeout(700);
  const val = await page.$eval(nameInput, (e) => e.value);
  console.log('刷新后输入框值:', JSON.stringify(val));

  // 添加一行 + 删除刚添加的行
  const rowsBefore = await page.$$eval('#itemsTbl tbody tr', (els) => els.length);
  await page.click('#addItemBtn');
  await page.waitForTimeout(200);
  const rowsAfterAdd = await page.$$eval('#itemsTbl tbody tr', (els) => els.length);
  await page.fill('#itemsTbl tbody tr:last-child [data-k="name"]', '临时新增行');
  await page.$eval('#itemsTbl tbody tr:last-child [data-k="name"]', (e) => e.blur());
  await page.waitForTimeout(800);
  await page.click('#itemsTbl tbody tr:last-child [data-delitem]');
  await page.waitForTimeout(800);
  const rowsAfterDel = await page.$$eval('#itemsTbl tbody tr', (els) => els.length);
  console.log('行数 原:', rowsBefore, '加后:', rowsAfterAdd, '删后:', rowsAfterDel);

  // 邮件弹窗：3 天默认
  await page.click('#closeDrawer');
  await page.waitForTimeout(300);
  await page.click('#btnMail');
  await page.waitForTimeout(900);
  const opts = await page.$$eval('#mailDays option', (els) => els.map((o) => ({ v: o.value, t: o.textContent.trim(), sel: o.selected })));
  const shown = await page.$eval('#mailDays', (e) => e.options[e.selectedIndex].textContent.trim());
  console.log('时间范围:', JSON.stringify(opts));
  console.log('默认显示:', shown);

  // 截图
  await page.screenshot({ path: path.join(__dirname, 'shot-mail-default3.png') });
  await page.click('#mailCancel');
  await page.waitForTimeout(300);
  await page.click('#listView tbody tr:first-child');
  await page.waitForTimeout(700);
  await page.screenshot({ path: path.join(__dirname, 'shot-items-edit.png') });

  // 还原名称
  await page.fill(nameInput, before.split('、')[0]);
  await page.$eval(nameInput, (e) => e.blur());
  await page.waitForTimeout(700);

  console.log('errors:', JSON.stringify(errors));

  const api = await fetch(`${BASE}/api/state`).then((r) => r.json());
  const rec = api.records.find((x) => x.fileName);
  console.log('记录数:', api.records.length, '| 首条 items:', JSON.stringify(api.records[0].items && api.records[0].items.map((i) => i.name)));
  await browser.close();
})().catch((e) => {
  console.error('失败:', e.message);
  process.exit(1);
});
