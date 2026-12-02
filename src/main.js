'use strict';
const fs = require('fs');
const path = require('path');
const core = require('./core');

// ---------------------------------------------------------------- hook mode
// Claude Code runs `"<exe>" --hook` for every lifecycle event, with the event JSON on stdin.
// Handle it and exit before Electron creates anything.
if (process.argv.includes('--hook')) {
  let raw = '';
  try { raw = fs.readFileSync(0, 'utf8'); } catch {}
  try { core.runHook(raw); } catch (e) { core.log('hook error', e.stack); }
  process.exit(0);
}

const { app, BrowserWindow, Tray, Menu, ipcMain, nativeImage, shell, nativeTheme, net } = require('electron');

const startHiddenArg = process.argv.includes('--hidden');
if (!app.requestSingleInstanceLock()) { app.quit(); return; }

app.setAppUserModelId('com.camraa.claudediscordrpc');

let win = null, tray = null, rpc = null, quitting = false, pausedUntil = 0, cfg = core.loadConfig();

function hookCommand() {
  return app.isPackaged
    ? `"${process.execPath}" --hook`
    : `"${process.execPath}" "${app.getAppPath()}" --hook`;
}
function autostartEnabled() {
  return app.getLoginItemSettings({ args: ['--hidden'] }).openAtLogin;
}
function setAutostart(on) {
  app.setLoginItemSettings({ openAtLogin: !!on, args: ['--hidden'] });
}

const iconPath = path.join(__dirname, '..', 'build', 'icon.png');

function createWindow() {
  win = new BrowserWindow({
    width: 980, height: 640, minWidth: 820, minHeight: 540,
    frame: false, transparent: true, backgroundColor: '#00000000', resizable: true,
    show: false, icon: iconPath, title: 'Claude Discord RPC',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.loadFile(path.join(__dirname, 'ui', 'index.html'));
  // Closing the window only hides it: the presence keeps running from the tray.
  win.on('close', e => {
    if (quitting) return;
    e.preventDefault();
    win.hide();
  });
  win.on('maximize', () => send('win', { maximized: true }));
  win.on('unmaximize', () => send('win', { maximized: false }));
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https:\/\//.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.once('ready-to-show', () => {
    const hidden = startHiddenArg || (cfg.startHidden && app.getLoginItemSettings().wasOpenedAtLogin);
    if (!hidden) win.show();
  });
}
function showWindow() {
  if (!win) createWindow();
  if (win.isMinimized()) win.restore();
  win.show(); win.focus();
}
function send(ch, data) { if (win && !win.isDestroyed()) win.webContents.send(ch, data); }

// ---------------------------------------------------------------- presence loop
let lastSnapshot = null;
let testUntil = 0, testStatus = 'working', lastSession = null;
const STATUS_FR = { working: 'Au travail', thinking: 'Réfléchit', idle: 'Inactif', waiting: 'En attente', compacting: 'Compacte' };
function tick() {
  cfg = core.loadConfig();
  const sessions = core.listSessions(cfg);
  const paused = Date.now() < pausedUntil;
  const current = sessions[0] || null;
  const ctx = { sessions: Math.max(1, sessions.length) };
  if (current) lastSession = current;
  const testing = Date.now() < testUntil;
  // A pinned status stays on Discord whatever Claude is doing, even with no session open
  // (it then uses the last session seen).
  const pinned = core.STATUSES.includes(cfg.pinnedStatus) ? cfg.pinnedStatus : null;
  let activity;
  if (testing) activity = core.previewActivity(cfg, testStatus, current || lastSession, ctx); // "Tester sur Discord"
  else if (pinned) activity = core.previewActivity(cfg, pinned, current || lastSession, ctx);
  else activity = current ? core.buildActivity(current, cfg, ctx) : null;
  rpc.setActivity(paused && !testing ? null : activity);

  lastSnapshot = {
    version: app.getVersion(),
    discord: { ready: rpc.ready, user: rpc.user ? { name: rpc.user.global_name || rpc.user.username, username: rpc.user.username, id: rpc.user.id, avatar: rpc.user.avatar } : null, error: rpc.lastError || null },
    paused, pausedUntil: paused ? pausedUntil : 0,
    activity, current,
    sessions: sessions.map(s => ({ id: s.id, project: s.project, branch: s.branch, model: s.model, status: s.status, startedAt: s.startedAt, updatedAt: s.updatedAt, toolCount: s.toolCount, editCount: s.editCount, prompts: s.prompts })),
    config: cfg,
    hooks: core.hooksStatus(hookCommand()),
    autostart: autostartEnabled(),
    theme: nativeTheme.shouldUseDarkColors ? 'dark' : 'light',
    appName,
    test: testing ? { status: testStatus, until: testUntil } : null,
    pinned,
  };
  send('state', lastSnapshot);
  updateTray();
}

function trayStatus() {
  if (!lastSnapshot) return 'Démarrage…';
  if (lastSnapshot.paused) return 'En pause';
  if (!lastSnapshot.discord.ready) return 'Discord introuvable';
  if (!lastSnapshot.activity) return 'Aucune session Claude Code';
  if (lastSnapshot.pinned) return `Statut fixe : ${STATUS_FR[lastSnapshot.pinned]}`;
  return `${lastSnapshot.activity.details}`;
}
function updateTray() {
  if (!tray) return;
  const status = trayStatus();
  tray.setToolTip(`Claude Discord RPC\n${status}`.slice(0, 127));
  const paused = lastSnapshot && lastSnapshot.paused;
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Claude Discord RPC', enabled: false },
    { label: status, enabled: false },
    { type: 'separator' },
    { label: 'Ouvrir', click: showWindow },
    paused
      ? { label: 'Reprendre', click: () => { pausedUntil = 0; tick(); } }
      : { label: 'Pause 30 minutes', click: () => { pausedUntil = Date.now() + 30 * 60e3; tick(); } },
    ...(lastSnapshot && lastSnapshot.pinned
      ? [{ label: 'Suivre Claude en direct (retirer le statut fixe)', click: () => { core.saveConfig({ pinnedStatus: null }); tick(); } }]
      : []),
    { label: 'Masquer le nom du projet', type: 'checkbox', checked: !!cfg.hideProject, click: m => { core.saveConfig({ hideProject: m.checked }); tick(); } },
    { label: 'Lancer au démarrage', type: 'checkbox', checked: autostartEnabled(), click: m => { setAutostart(m.checked); tick(); } },
    { type: 'separator' },
    { label: 'Quitter', click: quit },
  ]));
}

function quit() { quitting = true; app.quit(); }

// ---------------------------------------------------------------- IPC
ipcMain.handle('get-state', () => lastSnapshot);
ipcMain.handle('meta', () => ({
  statuses: core.STATUSES, variables: core.VARIABLES, defaults: core.DEFAULT_TEMPLATES, images: core.DEFAULT_IMAGES,
}));
ipcMain.handle('test-status', (_e, status) => {
  testStatus = core.STATUSES.includes(status) ? status : 'working';
  testUntil = status ? Date.now() + 20e3 : 0;
  tick();
  if (status) setTimeout(tick, 20500);
});
ipcMain.handle('preview', (_e, status) => {
  const sessions = core.listSessions(cfg);
  return core.previewActivity(cfg, status, sessions[0] || null, { sessions: Math.max(1, sessions.length) });
});
ipcMain.handle('set-config', (_e, patch) => {
  const prevId = cfg.clientId;
  cfg = core.saveConfig(patch);
  if (cfg.clientId !== prevId) { rpc.close(); startRpc(); }
  tick();
  return true;
});
ipcMain.handle('pause', (_e, minutes) => { pausedUntil = minutes ? Date.now() + minutes * 60e3 : 0; tick(); });
ipcMain.handle('install-hooks', () => { core.installHooks(hookCommand()); tick(); });
ipcMain.handle('uninstall-hooks', () => { core.uninstallHooks(); tick(); });
ipcMain.handle('set-autostart', (_e, on) => { setAutostart(on); tick(); });
ipcMain.handle('open', (_e, what) => {
  if (what === 'config') shell.openPath(core.CONFIG_FILE);
  else if (what === 'log') shell.openPath(core.LOG_FILE);
  else if (what === 'devportal') shell.openExternal(`https://discord.com/developers/applications/${cfg.clientId}/information`);
  else if (what === 'repo') shell.openExternal('https://github.com/camraa/ClaudeDiscordRPC');
});
ipcMain.on('win', (_e, action) => {
  if (!win) return;
  if (action === 'close') win.hide();
  else if (action === 'minimize') win.minimize();
  else if (action === 'zoom') win.isMaximized() ? win.unmaximize() : win.maximize();
  else if (action === 'quit') quit();
});

// Name of the Discord application: it is the bold title of the card.
// At Windows startup the network is often not ready yet, so retry until it works.
let appName = null, appNameTimer = null;
async function fetchAppName(id) {
  clearTimeout(appNameTimer);
  try {
    const res = await net.fetch(`https://discord.com/api/v10/applications/${id}/rpc`);
    if (res.ok) { appName = (await res.json()).name || null; tick(); return; }
  } catch (e) { core.log('app name', e.message); }
  if (id === cfg.clientId) appNameTimer = setTimeout(() => fetchAppName(id), 30e3);
}

function startRpc() {
  rpc = new core.DiscordIPC(cfg.clientId);
  rpc.on('change', tick);
  rpc.connect();
  appName = null;
  fetchAppName(cfg.clientId);
}

// ---------------------------------------------------------------- app lifecycle
app.on('second-instance', showWindow);
app.on('window-all-closed', e => e.preventDefault()); // stay alive in the tray
app.on('before-quit', () => { quitting = true; if (rpc) rpc.close(); });

app.whenReady().then(() => {
  core.log('start', app.getVersion(), process.execPath);
  // First run: launch at login by default.
  const flag = path.join(app.getPath('userData'), '.first-run-done');
  if (!fs.existsSync(flag)) {
    if (app.isPackaged) setAutostart(true);
    try { fs.writeFileSync(flag, String(Date.now())); } catch {}
  }
  try { if (!core.hooksStatus(hookCommand()).installed) core.installHooks(hookCommand()); }
  catch (e) { core.log('cannot install hooks:', e.message); }

  let img = nativeImage.createFromPath(iconPath);
  tray = new Tray(img.isEmpty() ? img : img.resize({ width: 16, height: 16 }));
  tray.on('click', showWindow);
  tray.on('double-click', showWindow);

  startRpc();
  createWindow();
  tick();
  setInterval(tick, 2500);
  nativeTheme.on('updated', tick);
});
