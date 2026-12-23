const { chromium } = require('playwright-core');
const path = require('path');
const fs = require('fs');

(async () => {
  const port = process.argv[2] || 7788;
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  const ctx = await browser.newContext({ acceptDownloads: true, viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push('PAGEERROR: ' + e.message));

  await page.goto(`http://127.0.0.1:${port}`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(800);

  const label = await page.$eval('#btnExport', (e) => e.textContent.trim());
  const title = await page.$eval('#btnExport', (e) => e.title);
  console.log('按钮文字:', label, '| 提示:', title);

  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 15000 }),
    page.click('#btnExport'),
  ]);
  const name = download.suggestedFilename();
  const out = path.join(__dirname, 'dl-bom.xlsx');
  await download.saveAs(out);
  const size = fs.statSync(out).size;
  console.log('下载文件名:', name, '| 大小:', size);

  // 带搜索词导出，验证筛选条件真的传过去了
  await page.fill('#search', '绿联');
  await page.waitForTimeout(700);
  const [dl2] = await Promise.all([
    page.waitForEvent('download', { timeout: 15000 }),
    page.click('#btnExport'),
  ]);
  const out2 = path.join(__dirname, 'dl-bom-q.xlsx');
  await dl2.saveAs(out2);
  console.log('搜索后导出:', dl2.suggestedFilename(), '| 大小:', fs.statSync(out2).size);
  console.log('errors:', JSON.stringify(errors));

  await browser.close();
})().catch((e) => {
  console.error('失败:', e.message);
  process.exit(1);
});
