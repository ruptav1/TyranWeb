'use strict';
// Preload for the browser shell (tyran://app). Exposes a small, typed IPC bridge.
const { contextBridge, ipcRenderer, webUtils } = require('electron');

const EVENTS = new Set(['reader:able', 'limits:over', 'calendar:changed', 'calendar:open', 'safe:blocked', 
  'search:untranslated', 'advanced:changed', 'settings:changed', 'shortcuts:changed', 'bookmarks:changed', 'history:changed',
  'downloads:update', 'downloads:done', 'downloads:changed', 'downloads:threat', 'scan:open', 'tab:focusKey', 'popups:caught',
  'tab:open', 'command', 'nav:side', 'translate:state', 'perm:request', 'adblock:count', 'win:state', 'win:placement', 'share:request', 'share:tab', 'closed:cleared', 'audio:other', 'media:found', 'grab:tool', 'manga:hint', 'tabs:adopt', 'win:mergeInto', 'adblock:engine', 'vpn:routed', 'vpn:changed', 'cursor:changed', 'extensions:changed', 'crx:activate', 'crx:close', 'ext:popup-size', 'linkskip:state',
  'nikke:changed', 'azur:changed', 'sekai:changed', 'apps:changed', 'update:state', 'crx:panel',
]);

contextBridge.exposeInMainWorld('tyran', {
  invoke: (channel, ...args) => ipcRenderer.invoke(channel, ...args),
  // where a file dropped on the window is on the disk (files dropped on the tabs open there)
  pathOf: (file) => webUtils.getPathForFile(file),
  on(channel, cb) {
    if (!EVENTS.has(channel)) throw new Error('Unknown event ' + channel);
    const fn = (_e, ...args) => cb(...args);
    ipcRenderer.on(channel, fn);
    return () => ipcRenderer.removeListener(channel, fn);
  },
});
