'use strict';

/**
 * 票据库 · 桌面版主进程
 *
 * 界面不再交给浏览器：内置的 Express 服务只监听 127.0.0.1 的随机端口，
 * 由 Electron 自己的窗口加载，用户看到的只有这一个程序窗口。
 */

const path = require('path');
const fs = require('fs');
const { app, BrowserWindow, Menu, shell, dialog, session } = require('electron');

const { APP_DIR, IS_ELECTRON_DEV } = require('../src/paths');

// 便携化：用户数据、缓存都放在程序目录，整个文件夹可以直接拷走
const PORTABLE_DATA = path.join(APP_DIR, '.userdata');
try { fs.mkdirSync(PORTABLE_DATA, { recursive: true }); } catch { /* 只读目录时退回默认位置 */ }
if (fs.existsSync(PORTABLE_DATA)) {
  app.setPath('userData', PORTABLE_DATA);
  app.setPath('sessionData', PORTABLE_DATA);
}

const { startServer } = require('../server');

const STATE_FILE = path.join(APP_DIR, 'data', 'window.json');

let mainWindow = null;
let serverHandle = null;
let appUrl = '';

function loadWindowState() {
  try {
    const s = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    if (s && Number.isFinite(s.width) && Number.isFinite(s.height)) return s;
  } catch { /* 首次运行没有这个文件 */ }
  return { width: 1220, height: 820 };
}

function saveWindowState() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const b = mainWindow.getNormalBounds();
  try {
    fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
    fs.writeFileSync(STATE_FILE, JSON.stringify({
      width: b.width, height: b.height, x: b.x, y: b.y,
      maximized: mainWindow.isMaximized(),
    }));
  } catch { /* 记不住尺寸不影响使用 */ }
}

/** PDF 用独立窗口打开，走 Chromium 自带的阅读器 */
function openPdfWindow(url, title) {
  const win = new BrowserWindow({
    width: 900,
    height: 1000,
    title: title || '发票预览',
    backgroundColor: '#3a3a3a',
    autoHideMenuBar: true,
    webPreferences: {
      plugins: true,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.setMenuBarVisibility(false);
  win.loadURL(url);
  return win;
}

function createWindow() {
  const st = loadWindowState();
  mainWindow = new BrowserWindow({
    width: st.width,
    height: st.height,
    x: Number.isFinite(st.x) ? st.x : undefined,
    y: Number.isFinite(st.y) ? st.y : undefined,
    minWidth: 940,
    minHeight: 620,
    title: '票据库',
    backgroundColor: '#f7f6f2',
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });

  mainWindow.setMenuBarVisibility(false);
  if (st.maximized) mainWindow.maximize();

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
    mainWindow.focus();
  });

  // 站内新窗口（PDF 预览、导出）在这里分流；外部链接交给系统浏览器
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith(appUrl)) {
      const rel = url.slice(appUrl.length);
      if (rel.startsWith('/api/pdf/')) {
        const id = rel.slice('/api/pdf/'.length).split('?')[0];
        openPdfWindow(url, `发票预览 · ${id}`);
        return { action: 'deny' };
      }
      // 导出（xlsx / csv）直接交给下载流程，别为它开一个空白窗口
      if (rel.startsWith('/api/export')) {
        mainWindow.webContents.downloadURL(url);
        return { action: 'deny' };
      }
      return { action: 'allow', overrideBrowserWindowOptions: { autoHideMenuBar: true, webPreferences: { sandbox: true } } };
    }
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  // 右键菜单：桌面程序里没有浏览器自带的那一套，补一个基本版
  mainWindow.webContents.on('context-menu', (_e, params) => {
    const items = [];
    if (params.isEditable) {
      items.push({ role: 'cut', label: '剪切' }, { role: 'copy', label: '复制' }, { role: 'paste', label: '粘贴' });
    } else if (params.selectionText && params.selectionText.trim()) {
      items.push({ role: 'copy', label: '复制' });
    }
    if (items.length) Menu.buildFromTemplate(items).popup({ window: mainWindow });
  });

  // 拖入文件时不要导航，页面自己处理拖放
  mainWindow.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith(appUrl)) e.preventDefault();
  });

  // F12 开发者工具，方便以后排查问题
  mainWindow.webContents.on('before-input-event', (e, input) => {
    if (input.type === 'keyDown' && input.key === 'F12') {
      mainWindow.webContents.toggleDevTools();
      e.preventDefault();
    }
  });

  mainWindow.on('close', saveWindowState);
  mainWindow.on('closed', () => { mainWindow = null; });

  mainWindow.loadURL(appUrl);
  return mainWindow;
}

function buildMenu() {
  // 菜单栏不显示，但保留编辑/视图的默认快捷键（复制粘贴、缩放、重载）
  const template = [
    { role: 'editMenu', label: '编辑' },
    { role: 'viewMenu', label: '视图' },
    { role: 'windowMenu', label: '窗口' },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// 只允许一个实例：重复双击 exe 就唤起已有窗口
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    buildMenu();

    // 导出文件：弹系统保存框，默认存到桌面（Excel / CSV 各用各的过滤器）
    session.defaultSession.on('will-download', (event, item) => {
      const suggested = item.getFilename() || '发票BOM.xlsx';
      const isXlsx = /\.xlsx$/i.test(suggested);
      item.setSaveDialogOptions({
        title: isXlsx ? '保存 BOM 表' : '保存发票清单',
        defaultPath: path.join(app.getPath('desktop'), suggested),
        filters: isXlsx
          ? [{ name: 'Excel 工作簿', extensions: ['xlsx'] }]
          : [{ name: 'CSV 表格', extensions: ['csv'] }],
      });
    });

    try {
      serverHandle = await startServer({ port: 0 });
      appUrl = `http://127.0.0.1:${serverHandle.port}`;
    } catch (err) {
      dialog.showErrorBox('票据库启动失败', `本地服务没能启动：\n${err.message}`);
      app.quit();
      return;
    }

    createWindow();
  });

  app.on('activate', () => {
    if (!BrowserWindow.getAllWindows().length && appUrl) createWindow();
  });

  app.on('window-all-closed', () => {
    app.quit();
  });

  app.on('before-quit', () => {
    saveWindowState();
    if (serverHandle && serverHandle.server) {
      try { serverHandle.server.close(); } catch { /* 进程即将退出 */ }
    }
  });
}

if (IS_ELECTRON_DEV) {
  // 开发时把渲染进程的报错打到终端，方便排查
  app.on('web-contents-created', (_e, contents) => {
    contents.on('console-message', (_ev, level, message) => {
      if (level >= 2) console.log('[renderer]', message);
    });
  });
}
