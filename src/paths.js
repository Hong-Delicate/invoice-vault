'use strict';

const path = require('path');

/**
 * 路径策略：开发时数据放在项目目录，打包后数据放在 exe 所在目录。
 * 这样整个「exe + 发票库 + data」可以整体拷到任意盘符，不依赖安装位置。
 *
 * 现在有两种发行形态：
 *   1. pkg 单文件 exe（旧方案，浏览器打开界面）
 *   2. Electron 桌面程序（当前方案，界面在自己的窗口里）
 * 两者的程序目录推导方式不同，但对外暴露的常量一致。
 */
const IS_PACKED = Boolean(process.pkg);
const IS_ELECTRON = Boolean(process.versions && process.versions.electron);

/** Electron 以 `electron .` 方式运行（开发调试）时为 true */
const IS_ELECTRON_DEV = IS_ELECTRON && Boolean(process.defaultApp);

/** exe 所在目录（打包后）或项目根目录（开发时）—— 用户数据的位置 */
const APP_DIR = (IS_PACKED || (IS_ELECTRON && !IS_ELECTRON_DEV))
  ? path.dirname(process.execPath)
  : path.join(__dirname, '..');

/**
 * 代码与只读资源的根目录。
 * Electron 打包后这里是 resources/app.asar（asar 内文件对 fs 透明可读）。
 */
const ASSET_DIR = path.join(__dirname, '..');

const DATA_DIR = path.join(APP_DIR, 'data');
const DEFAULT_ROOT = path.join(APP_DIR, '发票库');

/**
 * pdfjs 的 CMap / 标准字体数据。
 * - 开发：直接读 node_modules
 * - Electron：打包时通过 extraResource 复制到 resources 下
 * - pkg：内联在 exe 里，启动时展开到程序目录下的 .runtime
 */
const RUNTIME_DIR = path.join(APP_DIR, '.runtime');

const CMAP_DIR = (() => {
  if (IS_PACKED) return path.join(RUNTIME_DIR, 'cmaps');
  if (IS_ELECTRON && !IS_ELECTRON_DEV) return path.join(process.resourcesPath, 'cmaps');
  return path.join(ASSET_DIR, 'node_modules', 'pdfjs-dist', 'cmaps');
})();

const STANDARD_FONT_DIR = (() => {
  if (IS_PACKED) return path.join(RUNTIME_DIR, 'standard_fonts');
  if (IS_ELECTRON && !IS_ELECTRON_DEV) return path.join(process.resourcesPath, 'standard_fonts');
  return path.join(ASSET_DIR, 'node_modules', 'pdfjs-dist', 'standard_fonts');
})();

module.exports = {
  IS_PACKED, IS_ELECTRON, IS_ELECTRON_DEV,
  APP_DIR, ASSET_DIR, DATA_DIR, DEFAULT_ROOT,
  RUNTIME_DIR, CMAP_DIR, STANDARD_FONT_DIR,
};
