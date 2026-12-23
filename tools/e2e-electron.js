'use strict';

/** Electron 端到端检查：窗口是否起来、页面是否加载、接口是否通 */

const path = require('path');
const { _electron } = require('playwright-core');

(async () => {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;

  const app = await _electron.launch({
    args: [path.join(__dirname, '..')],
    env,
  });

  const page = await app.firstWindow();
  await page.waitForSelector('.side', { timeout: 15000 });
  await page.waitForTimeout(2500);

  const info = await page.evaluate(() => ({
    title: document.title,
    projects: Array.from(document.querySelectorAll('.proj-item .p-name, .proj .name, .project-item')).map((e) => e.textContent.trim()).slice(0, 8),
    rows: document.querySelectorAll('tbody tr').length,
    cards: document.body.innerText.slice(0, 200),
  }));

  console.log(JSON.stringify(info, null, 2));

  await page.screenshot({ path: path.join(__dirname, '..', 'shot-window.png') });
  console.log('截图已保存');

  if (process.env.KEEP === '1') return;
  await app.close();
})().catch((e) => {
  console.error('E2E 失败：', e.message);
  process.exit(1);
});
