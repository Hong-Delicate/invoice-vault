const path = require('path');
const fs = require('fs');
(async () => {
  const { resedit } = await import('@electron/packager/resedit');
  const VERSION = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8')).version;
  const exe = path.join(__dirname, '..', 'out', '票据库-win32-x64', '票据库.exe');
  const icon = path.join(__dirname, '..', 'assets', 'icon.ico');
  console.log('目标:', exe, fs.existsSync(exe));
  const opts = {
    productVersion: VERSION,
    fileVersion: VERSION,
    productName: '票据库',
    win32Metadata: {
      ProductName: '票据库',
      FileDescription: '票据库 · 本地发票管理',
      InternalName: '票据库',
      OriginalFilename: '票据库.exe',
    },
  };
  if (fs.existsSync(icon)) opts.iconPath = icon;
  await resedit(exe, opts);
  console.log('写入成功');
})().catch((e) => { console.error('失败:', e.message); process.exit(1); });
