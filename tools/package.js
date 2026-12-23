'use strict';

/**
 * 打包成免安装的桌面程序（Windows x64）。
 *
 * 产物：out/票据库-win32-x64/
 *   ├── 票据库.exe        ← 双击即开原生窗口
 *   ├── resources/app/    ← 程序代码与依赖
 *   ├── resources/cmaps/  ← pdfjs 中文字符数据
 *   └── ...               ← Electron 运行时（dll、locales 等）
 *
 * 这个目录就是「程序本体」，可以整体拷到任意位置；
 * 首次运行会在 exe 同级生成「发票库」「data」，用户数据留在程序旁边。
 *
 * 两点经验：
 * 1. 复制用 robocopy（系统工具、多线程、带重试）。Node 的 copyFileSync
 *    逐个复制 Electron 上百个文件时，偶尔会卡在某个文件上不动。
 * 2. 全程不做删除：用 /XD /XF 在复制阶段就排除不要的东西。
 *    本机安全策略会把 rm/rmSync 转成「移入回收站」，大目录经常失败。
 *    所以每次打到新目录；要重来时先把旧目录整体删掉或改名。
 */

const path = require('path');
const fs = require('fs');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'out');
const FINAL_NAME = '票据库';
const STAGE_NAME = `${FINAL_NAME}-win32-x64`;
const STAGE = path.join(OUT, STAGE_NAME);

const ELECTRON_DIST = path.join(ROOT, 'node_modules', 'electron', 'dist');
const ICON = path.join(ROOT, 'assets', 'icon.ico');
const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;

/** pdfjs 的可选依赖（canvas 渲染用的原生二进制），排掉省 37MB */
const SKIP_PACKAGES = new Set(['@napi-rs/canvas', '@napi-rs/canvas-win32-x64-msvc']);

/** 只保留中文和英文语言包，其余 50 多个语言省 40MB */
const KEEP_LOCALES = /^(zh-CN|zh-TW|en-US|en-GB)\.pak$/;

/** pdfjs 里只在浏览器端用得到的部分，Node 文本提取不需要 */
const PDFJS_DROP_DIRS = ['build', 'web', 'types', 'image_decoders'];

/** robocopy 只认反斜杠路径，混合斜杠会导致 /XD 静默失效 */
const winPath = (p) => p.replace(/\//g, '\\');

/** robocopy 返回码 0/1/2/3 都算成功，>=8 才是真失败 */
function robocopy(src, dest, { xd = [], xf = [], mt = true } = {}) {
  fs.mkdirSync(dest, { recursive: true });
  const args = [winPath(src), winPath(dest), '/E', '/NFL', '/NDL', '/NJH', '/NJS', '/NP', '/R:1', '/W:1'];
  if (mt) args.push('/MT:8');
  for (const d of xd) args.push('/XD', winPath(d));
  for (const f of xf) args.push('/XF', f);
  try {
    execFileSync('robocopy', args, { stdio: 'ignore', windowsHide: true });
  } catch (e) {
    if (typeof e.status === 'number' && e.status < 8) return;
    throw new Error(`复制失败（robocopy ${e.status}）：${src} → ${dest}`);
  }
}

function copyFile(src, dest) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(src, dest);
}

function prodDeps() {
  const out = execFileSync('npm', ['ls', '--omit=dev', '--parseable', '--all'], {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    maxBuffer: 32 * 1024 * 1024,
    shell: true,
  });
  return out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)
    .filter((p) => p !== ROOT && p.includes(`${path.sep}node_modules${path.sep}`));
}

function dirSize(dir) {
  let total = 0;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) total += dirSize(p);
    else if (e.isFile()) total += fs.statSync(p).size;
  }
  return total;
}

async function main() {
  const t0 = Date.now();

  if (!fs.existsSync(ELECTRON_DIST)) {
    throw new Error('找不到 Electron 运行时，请先执行 npm install');
  }
  if (fs.existsSync(STAGE)) {
    throw new Error(`输出目录已存在：${STAGE}\n请先把 out 删掉或改名，再重新打包。`);
  }

  console.log('1/4 复制 Electron 运行时…');
  robocopy(ELECTRON_DIST, STAGE, {
    xd: [path.join(ELECTRON_DIST, 'locales')],
    xf: ['default_app.asar'],
  });

  const srcLocales = path.join(ELECTRON_DIST, 'locales');
  if (fs.existsSync(srcLocales)) {
    for (const f of fs.readdirSync(srcLocales)) {
      if (KEEP_LOCALES.test(f)) copyFile(path.join(srcLocales, f), path.join(STAGE, 'locales', f));
    }
  }

  console.log('2/4 组装程序代码与依赖…');
  const appDir = path.join(STAGE, 'resources', 'app');
  fs.mkdirSync(appDir, { recursive: true });
  for (const f of ['server.js', 'package.json', 'README.md']) {
    const src = path.join(ROOT, f);
    if (fs.existsSync(src)) copyFile(src, path.join(appDir, f));
  }
  for (const d of ['src', 'public', 'electron']) {
    robocopy(path.join(ROOT, d), path.join(appDir, d));
  }

  const deps = prodDeps();
  let copied = 0;
  for (const dep of deps) {
    const rel = path.relative(ROOT, dep);
    // 取 node_modules 之后的包名（含 @scope/name），npm ls 输出是正斜杠
    const segs = rel.split(/[\\/]/);
    const nmIdx = segs.lastIndexOf('node_modules');
    const pkgName = segs.slice(nmIdx + 1).join('/');
    if (SKIP_PACKAGES.has(pkgName)) continue;
    const xd = pkgName === 'pdfjs-dist' ? PDFJS_DROP_DIRS.map((d) => path.join(dep, d)) : [];
    robocopy(dep, path.join(appDir, rel), { xd });
    copied++;
  }
  console.log(`      依赖 ${copied} 个包`);

  // pdfjs 的中文字符数据，路径由 src/paths.js 指向 resources 根下
  for (const dir of ['cmaps', 'standard_fonts']) {
    robocopy(path.join(ROOT, 'node_modules', 'pdfjs-dist', dir), path.join(STAGE, 'resources', dir));
  }

  console.log('3/4 写入图标与版本信息…');
  const tmpExe = path.join(STAGE, 'InvoiceVault.exe');
  fs.renameSync(path.join(STAGE, 'electron.exe'), tmpExe);
  const { resedit } = await import('@electron/packager/resedit');
  const opts = {
    productVersion: VERSION,
    fileVersion: VERSION,
    productName: FINAL_NAME,
    win32Metadata: {
      ProductName: FINAL_NAME,
      FileDescription: '票据库 · 本地发票管理',
      InternalName: FINAL_NAME,
      OriginalFilename: `${FINAL_NAME}.exe`,
    },
  };
  if (fs.existsSync(ICON)) opts.iconPath = ICON;
  // 杀软/索引器偶尔会临时占用刚复制出来的 exe，重试两次再放弃
  let ok = false;
  for (let attempt = 1; attempt <= 3 && !ok; attempt++) {
    try {
      await resedit(tmpExe, opts);
      ok = true;
    } catch (e) {
      console.log(`      第 ${attempt} 次写入失败：${e.message}`);
      await new Promise((r) => setTimeout(r, 800 * attempt));
    }
  }
  if (!ok) console.log('      ⚠ 图标与版本未能写入，exe 仍是默认图标（可运行 tools/fix-exe.js 补写）');
  const exe = path.join(STAGE, `${FINAL_NAME}.exe`);
  fs.renameSync(tmpExe, exe);

  console.log('4/4 完成');
  const size = (dirSize(STAGE) / 1024 / 1024).toFixed(0);
  console.log(`\n用时 ${((Date.now() - t0) / 1000).toFixed(0)} 秒`);
  console.log(`程序目录  →  ${STAGE}（${size} MB）`);
  console.log(`启动文件  →  ${exe}`);
}

main().catch((e) => {
  console.error('打包失败：', e.message);
  process.exit(1);
});
