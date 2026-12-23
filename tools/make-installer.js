'use strict';

/**
 * 把 out/票据库-win32-x64 打成一份可一键安装的安装程序：
 *   dist/票据库-Setup-<version>.exe
 *
 * 需要 NSIS 3（makensis）：
 *   - 设置环境变量 MAKENSIS 指向 makensis.exe，或
 *   - 安装 NSIS 到默认位置，或把 makensis.exe 加到 PATH。
 *   NSIS 便携包：https://nsis.sourceforge.io/Download
 *
 * 前置：先执行 npm run pack 生成 out/票据库-win32-x64。
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const version = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
const srcDir = path.join(ROOT, 'out', '票据库-win32-x64');
const icon = path.join(ROOT, 'assets', 'icon.ico');
const distDir = path.join(ROOT, 'dist');
const outFile = path.join(distDir, `票据库-Setup-${version}.exe`);
const wrapper = path.join(ROOT, '.installer-build.nsi');

function findMakensis() {
  const candidates = [
    process.env.MAKENSIS,
    path.join(ROOT, 'tools', 'nsis', 'makensis.exe'),
    'C:\\Program Files (x86)\\NSIS\\makensis.exe',
    'C:\\Program Files\\NSIS\\makensis.exe',
  ].filter(Boolean);
  for (const c of candidates) if (fs.existsSync(c)) return c;
  return null; // 尝试直接调用 PATH 里的 makensis
}

function main() {
  if (!fs.existsSync(path.join(srcDir, '票据库.exe'))) {
    console.error('找不到 out/票据库-win32-x64，请先执行：npm run pack');
    process.exit(1);
  }
  // 安装包里不携带运行期缓存
  for (const junk of ['.userdata', 'data', '发票库']) {
    const p = path.join(srcDir, junk);
    if (fs.existsSync(p)) fs.rmSync(p, { recursive: true, force: true });
  }
  if (!fs.existsSync(icon)) {
    console.error('找不到 assets/icon.ico，请先执行：npm run icon');
    process.exit(1);
  }
  fs.mkdirSync(distDir, { recursive: true });
  if (fs.existsSync(outFile)) fs.rmSync(outFile, { force: true });

  const v4 = version.split('.').concat(['0', '0', '0']).slice(0, 4).join('.');
  // 生成 UTF-8 的入口脚本（本脚本所在路径为纯 ASCII），把带中文的绝对路径写进文件，
  // 避免通过命令行参数传递中文被 makensis 按 ANSI 截断。
  fs.writeFileSync(wrapper, [
    `!define APP_VERSION "${version}"`,
    `!define APP_VERSION4 "${v4}"`,
    `!define SRC_DIR "${srcDir}"`,
    `!define OUT_FILE "${outFile}"`,
    `!define ICON_FILE "${icon}"`,
    '!include "tools\\installer.nsi"',
    '',
  ].join('\n'), 'utf8');

  const makensis = findMakensis() || 'makensis';
  console.log(`NSIS: ${makensis}`);
  console.log(`输入: ${srcDir}`);
  console.log(`输出: ${outFile}`);
  const r = spawnSync(makensis, ['-INPUTCHARSET', 'UTF8', '-V2', wrapper], {
    cwd: ROOT,
    stdio: 'inherit',
    windowsHide: true,
  });
  try { fs.rmSync(wrapper, { force: true }); } catch {}

  if (r.error) {
    console.error(`\n无法运行 makensis（${r.error.message}）。请安装 NSIS 3 或设置环境变量 MAKENSIS。`);
    process.exit(1);
  }
  if (r.status !== 0 || !fs.existsSync(outFile)) {
    console.error(`\n安装包生成失败（makensis 退出码 ${r.status}）`);
    process.exit(r.status || 1);
  }
  const mb = (fs.statSync(outFile).size / 1024 / 1024).toFixed(1);
  console.log(`\n安装包完成：${outFile}（${mb} MB）`);
}

main();
