'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('rpc', {
  getState: () => ipcRenderer.invoke('get-state'),
  meta: () => ipcRenderer.invoke('meta'),
  preview: status => ipcRenderer.invoke('preview', status),
  testStatus: status => ipcRenderer.invoke('test-status', status),
  onState: cb => ipcRenderer.on('state', (_e, s) => cb(s)),
  onWin: cb => ipcRenderer.on('win', (_e, s) => cb(s)),
  setConfig: patch => ipcRenderer.invoke('set-config', patch),
  pause: minutes => ipcRenderer.invoke('pause', minutes),
  installHooks: () => ipcRenderer.invoke('install-hooks'),
  uninstallHooks: () => ipcRenderer.invoke('uninstall-hooks'),
  setAutostart: on => ipcRenderer.invoke('set-autostart', on),
  open: what => ipcRenderer.invoke('open', what),
  win: action => ipcRenderer.send('win', action),
});
