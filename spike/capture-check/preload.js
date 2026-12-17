'use strict';
const { contextBridge, ipcRenderer } = require('electron');

// Thin, explicit bridge: renderer never touches ipcRenderer directly.
contextBridge.exposeInMainWorld('api', {
  info: () => ipcRenderer.invoke('info'),
  primarySource: () => ipcRenderer.invoke('primary-source'),
  cursorInfo: () => ipcRenderer.invoke('cursor-info'),
  playSound: () => ipcRenderer.invoke('play-sound'),
  saveFile: (name, buf) => ipcRenderer.invoke('save-file', name, buf),
  volumeDetect: (name) => ipcRenderer.invoke('volume-detect', name),
  saveReport: (variant, data) => ipcRenderer.invoke('save-report', variant, data),
  setVariant: (v) => ipcRenderer.invoke('set-variant', v),
  onHook: (cb) => ipcRenderer.on('hook', (_e, ev) => cb(ev)),
  onHookStatus: (cb) => ipcRenderer.on('hook-status', (_e, s) => cb(s)),
});
