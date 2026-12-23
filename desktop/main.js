/* Open Meadow — desktop/main.js
 * The Windows app (Electron). It opens the game in its own window, with no browser around it, and:
 *   - runs on the computer's strongest graphics card (laptops with two GPUs use the fast one), with the GPU block list
 *     ignored, hardware rasterisation, no background slow-down, more memory for the game, and a higher process priority
 *   - keeps the game's files inside the app (resources/app.asar): nothing to open by hand, works offline
 *   - serves them from its own address (app://open-meadow/), so saves and settings stay put between versions
 *   - updates itself like a web browser: it looks for a new version on the GitHub releases page when it starts and every
 *     half hour, downloads it in the background, and installs it quietly the next time the game closes (or straight
 *     away from the game's Update button), then opens again
 *   - shows a small start-up card (logo, version, what it is doing) while the game loads
 *   - F11 toggles fullscreen; links to web pages open in the normal browser
 * Debug/testing: OM_DESKTOP_TEST=1 keeps the windows hidden, OM_NO_UPDATE=1 skips the update check, and
 * OM_FAKE_UPDATE=<version> pretends that version has been downloaded (to see the game's Update button). */
'use strict';
const { app, BrowserWindow, Menu, ipcMain, net, protocol, shell } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');

const GAME_DIR = path.join(__dirname, 'game');
const ICON = path.join(__dirname, 'icon.png');
const ORIGIN = 'app://open-meadow';
const TEST = process.env.OM_DESKTOP_TEST === '1';
const CHECK_EVERY = 30 * 60 * 1000;

// ------------------------------------------------------------------ performance: give the game the whole machine
app.commandLine.appendSwitch('force_high_performance_gpu');          // the discrete GPU on two-GPU laptops
app.commandLine.appendSwitch('ignore-gpu-blocklist');                // use the GPU even if the driver is on Chrome's list
app.commandLine.appendSwitch('enable-gpu-rasterization');
app.commandLine.appendSwitch('enable-zero-copy');
app.commandLine.appendSwitch('disable-renderer-backgrounding');      // full speed even when another window is in front
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
app.commandLine.appendSwitch('js-flags', '--max-old-space-size=' + Math.max(2048, Math.min(8192, Math.floor(os.totalmem() / 1048576 / 2))));   // up to half the RAM
app.setAppUserModelId('io.github.artogrulx.openmeadow');

/** Raises the priority of the app's own processes (main, game, GPU) so other programs don't slow the game down. */
function boostPriority() {
  const P = os.constants.priority;
  const set = (pid, p) => { try { os.setPriority(pid, p); } catch (e) { /* not allowed: fine */ } };
  set(process.pid, P.PRIORITY_ABOVE_NORMAL);
  for (const m of app.getAppMetrics()) if (m.type === 'GPU' || m.type === 'Tab') set(m.pid, P.PRIORITY_ABOVE_NORMAL);
}

// ------------------------------------------------------------------ the game's files, at app://open-meadow/
protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } }]);
function serveGame() {
  protocol.handle('app', (req) => {
    const u = new URL(req.url);
    let rel = decodeURIComponent(u.pathname).replace(/^\/+/, '') || 'index.html';
    const file = path.normalize(path.join(GAME_DIR, rel));
    if (u.host !== 'open-meadow' || !file.startsWith(GAME_DIR + path.sep)) return new Response('Not found', { status: 404 });
    return net.fetch(pathToFileURL(file).toString());
  });
}

// ------------------------------------------------------------------ windows
let win = null, splash = null, updater = null, pendingUpdate = null, installing = false;

function splashPage() {
  const icon = 'data:image/png;base64,' + fs.readFileSync(ICON).toString('base64');
  return 'data:text/html;charset=utf-8,' + encodeURIComponent(`<!DOCTYPE html><html><head><meta charset="utf-8"><style>
    html,body{margin:0;height:100%;overflow:hidden;font:13px "Segoe UI",system-ui,sans-serif;color:#fff;user-select:none;-webkit-app-region:drag}
    body{background:linear-gradient(160deg,#2f5fa8 0%,#c9826a 62%,#f2c98e 100%);display:flex;flex-direction:column;justify-content:flex-end}
    .logo{position:absolute;left:28px;top:28px;width:96px;height:96px;filter:drop-shadow(0 6px 14px rgba(0,0,0,.35))}
    h1{position:absolute;left:140px;top:38px;margin:0;font-size:34px;font-weight:700;letter-spacing:.5px;text-shadow:0 2px 8px rgba(0,0,0,.35)}
    .v{position:absolute;left:142px;top:84px;opacity:.85}
    .foot{background:rgba(10,20,16,.55);padding:14px 28px 16px}
    .bar{height:4px;border-radius:2px;background:rgba(255,255,255,.2);overflow:hidden;margin-top:9px}
    .bar i{display:block;height:100%;width:35%;background:#9fe07a;border-radius:2px;animation:m 1.3s ease-in-out infinite}
    @keyframes m{0%{transform:translateX(-100%)}100%{transform:translateX(300%)}}
  </style></head><body><img class="logo" src="${icon}"><h1>Open Meadow</h1><div class="v">Version ${app.getVersion()}</div>
  <div class="foot"><div id="s">Starting…</div><div class="bar"><i></i></div></div></body></html>`);
}
function splashSay(text) {
  if (splash && !splash.isDestroyed()) splash.webContents.executeJavaScript('document.getElementById("s").textContent=' + JSON.stringify(text)).catch(() => {});
}

function createWindows() {
  splash = new BrowserWindow({ width: 480, height: 270, frame: false, resizable: false, show: false, center: true, skipTaskbar: true,
    alwaysOnTop: !TEST, backgroundColor: '#2f5fa8', icon: ICON, webPreferences: { sandbox: true, contextIsolation: true } });
  splash.loadURL(splashPage());
  splash.once('ready-to-show', () => { if (!TEST && splash && !splash.isDestroyed()) splash.show(); });

  win = new BrowserWindow({
    width: 1280, height: 800, minWidth: 800, minHeight: 500, show: false, backgroundColor: '#101a14', icon: ICON,
    title: 'Open Meadow', autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false,
      backgroundThrottling: false, spellcheck: false, autoplayPolicy: 'no-user-gesture-required'
    }
  });
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/i.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith(ORIGIN + '/')) { e.preventDefault(); if (/^https?:/i.test(url)) shell.openExternal(url); } });
  win.webContents.on('before-input-event', (e, input) => {
    if (input.type === 'keyDown' && input.key === 'F11') { e.preventDefault(); win.setFullScreen(!win.isFullScreen()); }
    if (input.type === 'keyDown' && input.key === 'F12' && input.control && input.shift) win.webContents.toggleDevTools();
  });
  win.once('ready-to-show', () => {
    splashSay('Loading the meadow…');
    setTimeout(() => {
      if (!TEST) { win.show(); win.focus(); }
      if (splash && !splash.isDestroyed()) splash.close();
      splash = null;
      boostPriority();
    }, 700);
  });
  win.on('closed', () => { win = null; });
  win.loadURL(ORIGIN + '/index.html');
}

// ------------------------------------------------------------------ updates (GitHub releases, like a browser)
function send(msg) { if (win && !win.isDestroyed()) win.webContents.send('om:update', msg); }
function setupUpdates() {
  if (process.env.OM_FAKE_UPDATE) {                // testing: pretend a download of that version just finished
    setTimeout(() => { pendingUpdate = process.env.OM_FAKE_UPDATE; send({ state: 'ready', version: pendingUpdate }); }, 4000);
    return;
  }
  if (!app.isPackaged || process.env.OM_NO_UPDATE === '1') return;
  try { updater = require('electron-updater').autoUpdater; } catch (e) { return; }
  updater.autoDownload = true;
  updater.autoInstallOnAppQuit = true;           // a downloaded update goes in quietly when the game closes
  updater.allowDowngrade = false;
  updater.logger = null;
  updater.on('checking-for-update', () => splashSay('Checking for updates…'));
  updater.on('update-available', (i) => { splashSay('Downloading version ' + i.version + '…'); send({ state: 'downloading', version: i.version }); });
  updater.on('update-not-available', () => splashSay('Up to date'));
  updater.on('download-progress', (p) => send({ state: 'downloading', percent: Math.round(p.percent || 0) }));
  updater.on('update-downloaded', (i) => { pendingUpdate = i.version; send({ state: 'ready', version: i.version }); });
  updater.on('error', () => { /* offline, or a release without the Windows app: try again later */ });
  const check = () => { updater.checkForUpdates().catch(() => {}); };
  check();
  setInterval(check, CHECK_EVERY);
}

ipcMain.on('om:info', (e) => { e.returnValue = { version: app.getVersion(), platform: process.platform, packaged: app.isPackaged, pendingUpdate }; });
ipcMain.on('om:ready', () => { if (pendingUpdate) send({ state: 'ready', version: pendingUpdate }); });
ipcMain.on('om:install', () => {
  if (!updater || !pendingUpdate || installing) return;
  installing = true;
  setTimeout(() => updater.quitAndInstall(true, true), 300);   // quiet install, then open the game again
});
ipcMain.on('om:fullscreen', (e, on) => { if (win) win.setFullScreen(on === undefined ? !win.isFullScreen() : !!on); });

// ------------------------------------------------------------------ start
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); } });
  Menu.setApplicationMenu(null);
  app.whenReady().then(() => {
    serveGame();
    createWindows();
    setupUpdates();
  });
  app.on('window-all-closed', () => app.quit());
}
