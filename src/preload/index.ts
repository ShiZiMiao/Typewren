import { contextBridge, ipcRenderer, webUtils } from 'electron';

import { isUpdateDownloadState, isUpdateCheckState, type CommandName } from '../shared/ipc';
import { sanitizeSettings } from '../shared/settings';
import type { TypewrenApi } from '../shared/typewren-api';

declare const location: { search: string };

// 启动标志由主进程经页面 URL query 传入（window.ts）：
// 沙箱 preload 里 process.argv/env 不可靠，URL 参数两端一致性最好
function readLaunchParam(name: string): string | null {
  try {
    return new URLSearchParams(location.search).get(name);
  } catch {
    return null;
  }
}

const api: TypewrenApi = {
  platform: process.platform,

  testMode: readLaunchParam('twtest') === '1',

  draftIntervalMs: readLaunchParam('draft') ?? '',

  openFileDialog: () => ipcRenderer.invoke('dialog:open-file'),

  openImageDialog: () => ipcRenderer.invoke('dialog:open-image'),

  saveFileDialog: (payload) => ipcRenderer.invoke('dialog:save-as', payload),

  writeFile: (payload) => ipcRenderer.invoke('file:write', payload),

  exportDocument: (payload) => ipcRenderer.invoke('export:document', payload),

  saveImageFromPath: (payload) => ipcRenderer.invoke('image:save-from-path', payload),

  saveImageFromData: (payload) => ipcRenderer.invoke('image:save-from-data', payload),

  downloadImage: (payload) => ipcRenderer.invoke('image:download', payload),

  confirmDiscardChanges: () => ipcRenderer.invoke('dialog:discard-changes'),

  confirmDialog: (payload) => ipcRenderer.invoke('dialog:confirm', payload),

  readFileQuiet: (filePath) => ipcRenderer.invoke('file:read-quiet', filePath),

  listDir: (payload) => ipcRenderer.invoke('dir:list', payload),

  showInFolder: (filePath) => ipcRenderer.send('file:show-in-folder', filePath),

  getSettings: async () => sanitizeSettings(await ipcRenderer.invoke('settings:get')),

  setSettings: (settings) => ipcRenderer.send('settings:set', settings),

  onSettingsUpdated: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, settings: unknown): void => {
      callback(sanitizeSettings(settings));
    };
    ipcRenderer.on('settings:updated', handler);
    return () => ipcRenderer.off('settings:updated', handler);
  },

  copyAssets: (payload) => ipcRenderer.invoke('assets:copy', payload),

  migrateUnsavedImages: (payload) => ipcRenderer.invoke('images:migrate-unsaved', payload),

  setTitle: (title) => ipcRenderer.send('win:set-title', title),

  setNativeTheme: (theme) => ipcRenderer.send('theme:set-native', theme),

  onNativeThemeUpdated: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, dark: boolean): void => callback(dark);
    ipcRenderer.on('theme:native-updated', handler);
    return () => ipcRenderer.off('theme:native-updated', handler);
  },

  setDirty: (dirty) => ipcRenderer.send('win:set-dirty', dirty),

  isFullScreen: () => ipcRenderer.invoke('win:is-fullscreen'),

  onFullScreenChanged: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, fullScreen: boolean): void =>
      callback(Boolean(fullScreen));
    ipcRenderer.on('fullscreen:changed', handler);
    return () => ipcRenderer.off('fullscreen:changed', handler);
  },

  setWindowPath: (path) => ipcRenderer.send('win:set-path', path),

  onUpdateDownloadState: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, state: unknown): void => {
      if (isUpdateDownloadState(state)) callback(state);
    };
    ipcRenderer.on('updater:download-state', handler);
    return () => ipcRenderer.off('updater:download-state', handler);
  },

  onUpdateCheckState: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, state: unknown): void => {
      if (isUpdateCheckState(state)) callback(state);
    };
    ipcRenderer.on('updater:check-state', handler);
    return () => ipcRenderer.off('updater:check-state', handler);
  },

  cancelUpdateDownload: () => ipcRenderer.send('updater:cancel-download'),

  requestForceClose: () => ipcRenderer.send('win:request-force-close'),

  popupMenu: (label, x, y, states) => ipcRenderer.send('menu:popup', { label, x, y, states }),

  onCommand: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, name: string, payload?: unknown): void =>
      callback(name as CommandName, payload);
    ipcRenderer.on('cmd', handler);
    return () => ipcRenderer.off('cmd', handler);
  },

  openFileInNewWindow: (filePath) => ipcRenderer.send('file:open-in-new-window', filePath),

  openLink: (href) => ipcRenderer.send('file:open-link', href),

  copyImageAt: (x, y) => ipcRenderer.send('image:copy-at', { x, y }),

  readImageDataUrl: (path) => ipcRenderer.invoke('image:read-data-url', path),

  writeRichClipboard: (html, text) => ipcRenderer.send('clipboard:write-rich', { html, text }),

  takePendingOpen: () => ipcRenderer.invoke('file:take-pending-open'),

  saveDraft: (payload) => ipcRenderer.send('draft:save', payload),

  clearDraft: (path) => ipcRenderer.send('draft:clear', path),

  getPathForFile: (file) => webUtils.getPathForFile(file),

  readFileContent: (filePath) => ipcRenderer.invoke('file:read-content', filePath)
};

contextBridge.exposeInMainWorld('typewren', api);
