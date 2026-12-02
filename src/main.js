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

const { app, BrowserWindow, Tray, Menu, ipcMain, nativeImage, shell, nativeTheme, net, globalShortcut } = require('electron');
const stats = require('./stats');
const { ChatWatcher } = require('./detect');

const startHiddenArg = process.argv.includes('--hidden');
if (!app.requestSingleInstanceLock()) { app.quit(); return; }

app.setAppUserModelId('com.camraa.claudediscordrpc');

let win = null, tray = null, rpc = null, quitting = false, pausedUntil = 0, cfg = core.loadConfig();
const isMac = process.platform === 'darwin';

function hookCommand() {
  return app.isPackaged
    ? `"${process.execPath}" --hook`
    : `"${process.execPath}" "${app.getAppPath()}" --hook`;
}
function autostartEnabled() {
  return app.getLoginItemSettings({ args: ['--hidden'] }).openAtLogin;
}
function setAutostart(on) {
  app.setLoginItemSettings({ openAtLogin: !!on, openAsHidden: true, args: ['--hidden'] });
}

const iconPath = path.join(__dirname, '..', 'build', 'icon.png');

function createWindow() {
  win = new BrowserWindow({
    width: 1000, height: 660, minWidth: 840, minHeight: 560,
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

// ---------------------------------------------------------------- stats
let statsAgg = null;
function computeStats() { statsAgg = stats.aggregate(cwd => core.projectName({ cwd })); }
async function refreshStats() {
  try { await stats.refresh(); computeStats(); } catch (e) { core.log('stats', e.message); }
}
function statsCtx(extra) { return { stats: statsAgg, fmt: stats.fmtDuration, ...extra }; }

// ---------------------------------------------------------------- chat detection
const chat = new ChatWatcher(core.log);
function syncChatWatcher() { if (cfg.detectChat) chat.start(); else chat.stop(); }

// ---------------------------------------------------------------- presence loop
let lastSnapshot = null;
let testUntil = 0, testStatus = 'working', lastSession = null;
const STATUS_FR = { working: 'Au travail', thinking: 'Réfléchit', idle: 'Inactif', waiting: 'En attente', compacting: 'Compacte', chatting: 'Discute' };
const BUSY = new Set(['working', 'thinking', 'waiting', 'compacting']);

function tick() {
  cfg = core.loadConfig();
  syncChatWatcher();
  const sessions = core.listSessions(cfg);
  const paused = Date.now() < pausedUntil;
  let current = sessions[0] || null;
  if (current) lastSession = current;
  // Chatting with Claude (desktop app, claude.ai) shows unless a Claude Code session is busy.
  const chatState = cfg.detectChat ? chat.state() : null;
  if (chatState && (!current || !BUSY.has(current.status))) {
    current = { id: 'chat', status: 'chatting', chatApp: chatState.app, startedAt: chatState.since, updatedAt: Date.now(), cwd: '' };
  }
  const ctx = statsCtx({ sessions: Math.max(1, sessions.length) });
  const testing = Date.now() < testUntil;
  // A pinned status stays on Discord whatever Claude is doing, even with no session open
  // (it then uses the last session seen).
  const pinned = core.STATUSES.includes(cfg.pinnedStatus) ? cfg.pinnedStatus : null;
  const base = current && current.status !== 'chatting' ? current : (lastSession || current);
  let activity;
  if (testing) activity = core.previewActivity(cfg, testStatus, testStatus === 'chatting' ? current : base, ctx); // "Tester 20 s"
  else if (pinned) activity = core.previewActivity(cfg, pinned, pinned === 'chatting' ? current : base, ctx);
  else activity = current ? core.buildActivity(current, cfg, ctx) : null;
  rpc.setActivity(paused && !testing ? null : activity);

  lastSnapshot = {
    version: app.getVersion(),
    platform: process.platform,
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
    chat: chatState,
    update: updateState,
    hotkey: hotkeyState,
    projects: projectList(sessions),
  };
  send('state', lastSnapshot);
  updateTray();
}

// Projects known from open sessions, stats and per-project settings (for the editor scope).
function projectList(sessions) {
  const names = new Set(Object.keys(cfg.projects || {}).filter(k => cfg.projects[k]));
  for (const s of sessions) names.add(s.project);
  if (statsAgg) Object.values(statsAgg.projects).sort((a, b) => b.last - a.last).slice(0, 20).forEach(p => p.name !== '?' && names.add(p.name));
  return [...names].filter(Boolean);
}

function trayStatus() {
  if (!lastSnapshot) return 'Démarrage…';
  if (lastSnapshot.paused) return 'En pause';
  if (!lastSnapshot.discord.ready) return 'Discord introuvable';
  if (!lastSnapshot.activity) return 'Aucune session Claude Code';
  if (lastSnapshot.pinned) return `Statut fixe : ${STATUS_FR[lastSnapshot.pinned]}`;
  return `${lastSnapshot.activity.details}`;
}
let lastTrayKey = '';
function updateTray() {
  if (!tray) return;
  const status = trayStatus();
  const paused = lastSnapshot && lastSnapshot.paused;
  const profiles = Object.keys(cfg.profiles || {});
  const key = JSON.stringify([status, paused, lastSnapshot?.pinned, cfg.hideProject, profiles, cfg.activeProfile, updateState.status, autostartEnabled()]);
  if (key === lastTrayKey) return; // rebuilding the menu while it is open closes it
  lastTrayKey = key;
  tray.setToolTip(`Claude Discord RPC\n${status}`.slice(0, 127));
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
    ...(profiles.length ? [{
      label: 'Profil de carte',
      submenu: profiles.map(p => ({ label: p, type: 'radio', checked: cfg.activeProfile === p, click: () => { core.loadProfile(p); tick(); } })),
    }] : []),
    { label: 'Masquer le nom du projet', type: 'checkbox', checked: !!cfg.hideProject, click: m => { core.saveConfig({ hideProject: m.checked }); tick(); } },
    { label: 'Lancer au démarrage', type: 'checkbox', checked: autostartEnabled(), click: m => { setAutostart(m.checked); tick(); } },
    ...(updateState.status === 'downloaded'
      ? [{ type: 'separator' }, { label: `Redémarrer pour installer la ${updateState.version}`, click: installUpdate }]
      : []),
    { type: 'separator' },
    { label: 'Quitter', click: quit },
  ]));
}

function quit() { quitting = true; app.quit(); }

// ---------------------------------------------------------------- hotkey (pause / resume)
let hotkeyState = { accelerator: null, ok: false };
function registerHotkey() {
  const acc = (cfg.hotkey || '').trim();
  if (hotkeyState.accelerator === acc) return;
  globalShortcut.unregisterAll();
  hotkeyState = { accelerator: acc, ok: false };
  if (!acc) return;
  try {
    hotkeyState.ok = globalShortcut.register(acc, () => {
      pausedUntil = Date.now() < pausedUntil ? 0 : Date.now() + 100 * 365 * 86400e3;
      tick();
      if (tray && process.platform === 'win32') {
        tray.displayBalloon({ title: 'Claude Discord RPC', content: pausedUntil ? 'Présence en pause' : 'Présence en direct', iconType: 'none' });
      }
    });
  } catch (e) { core.log('hotkey', e.message); }
}

// ---------------------------------------------------------------- automatic updates
// Uses the GitHub releases of the repo (latest.yml + installer). Packaged builds only.
let updateState = { status: 'idle', version: null, error: null };
let autoUpdater = null;
function setUpdate(patch) { updateState = { ...updateState, ...patch }; tick(); }
function initUpdater() {
  if (!app.isPackaged) { updateState = { status: 'dev', version: null }; return; }
  try { ({ autoUpdater } = require('electron-updater')); } catch (e) { core.log('updater', e.message); return; }
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.logger = { info: m => core.log('update', m), warn: m => core.log('update', m), error: m => core.log('update error', m), debug: () => {} };
  autoUpdater.on('checking-for-update', () => setUpdate({ status: 'checking', error: null }));
  autoUpdater.on('update-available', i => setUpdate({ status: 'downloading', version: i.version }));
  autoUpdater.on('update-not-available', () => setUpdate({ status: 'latest', checkedAt: Date.now() }));
  autoUpdater.on('download-progress', p => setUpdate({ status: 'downloading', percent: Math.round(p.percent) }));
  autoUpdater.on('update-downloaded', i => setUpdate({ status: 'downloaded', version: i.version }));
  autoUpdater.on('error', e => setUpdate({ status: 'error', error: String(e && e.message || e).slice(0, 200) }));
}
function checkForUpdates() {
  if (!autoUpdater || !cfg.autoUpdate) return;
  autoUpdater.checkForUpdates().catch(e => setUpdate({ status: 'error', error: String(e.message).slice(0, 200) }));
}
function installUpdate() {
  if (!autoUpdater || updateState.status !== 'downloaded') return;
  quitting = true;
  if (rpc) rpc.close();
  setTimeout(() => autoUpdater.quitAndInstall(true, true), 300);
}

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
// Preview of one status (and one of its rotating texts), optionally for one project.
ipcMain.handle('preview', (_e, status, frame, project) => {
  const sessions = core.listSessions(cfg);
  let base = sessions[0] || lastSession || null;
  if (project && (!base || base.project !== project)) base = sessions.find(s => s.project === project) || { ...(base || {}), sample: false, cwd: '', projectOverride: project };
  if (status === 'chatting') base = { status: 'chatting', chatApp: chat.state()?.app || 'desktop', startedAt: Date.now() - 12 * 60e3, cwd: '' };
  return core.previewActivity(cfg, status, base, statsCtx({ sessions: Math.max(1, sessions.length), frame: frame || 0 }));
});
ipcMain.handle('frames', (_e, status, project) => {
  const c = project ? core.effectiveConfig(cfg, project) : cfg;
  return core.framesFor(c, status).length;
});
ipcMain.handle('set-config', (_e, patch) => {
  const prevId = cfg.clientId;
  cfg = core.saveConfig(patch);
  if (cfg.clientId !== prevId) { rpc.close(); startRpc(); }
  registerHotkey();
  tick();
  return true;
});
ipcMain.handle('profile', (_e, action, name) => {
  name = String(name || '').trim().slice(0, 40);
  if (!name) return false;
  if (action === 'save') cfg = core.saveProfile(name);
  else if (action === 'load') cfg = core.loadProfile(name);
  else if (action === 'delete') cfg = core.deleteProfile(name);
  tick();
  return true;
});
ipcMain.handle('stats', async () => {
  await refreshStats();
  return statsAgg;
});
ipcMain.handle('update', (_e, action) => {
  if (action === 'check') checkForUpdates();
  else if (action === 'install') installUpdate();
  return updateState;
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
  else if (what === 'releases') shell.openExternal('https://github.com/camraa/ClaudeDiscordRPC/releases');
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
app.on('before-quit', () => { quitting = true; if (rpc) rpc.close(); chat.stop(); });
app.on('will-quit', () => globalShortcut.unregisterAll());
app.on('activate', showWindow); // macOS: click on the Dock icon

app.whenReady().then(() => {
  core.log('start', app.getVersion(), process.execPath);
  // macOS needs an Edit menu for copy/paste in text fields.
  if (isMac) Menu.setApplicationMenu(Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }]));
  // First run: launch at login by default.
  const flag = path.join(app.getPath('userData'), '.first-run-done');
  if (!fs.existsSync(flag)) {
    if (app.isPackaged) setAutostart(true);
    try { fs.writeFileSync(flag, String(Date.now())); } catch {}
  }
  try { if (!core.hooksStatus(hookCommand()).installed) core.installHooks(hookCommand()); }
  catch (e) { core.log('cannot install hooks:', e.message); }

  const img = nativeImage.createFromPath(iconPath);
  tray = new Tray(img.isEmpty() ? img : img.resize({ width: isMac ? 18 : 16, height: isMac ? 18 : 16 }));
  tray.on('click', showWindow);
  tray.on('double-click', showWindow);

  computeStats();
  initUpdater();
  startRpc();
  createWindow();
  registerHotkey();
  tick();
  setInterval(tick, 2500);
  refreshStats();
  setInterval(refreshStats, 3 * 60e3);
  setTimeout(checkForUpdates, 20e3);
  setInterval(checkForUpdates, 4 * 3600e3);
  nativeTheme.on('updated', tick);
});
