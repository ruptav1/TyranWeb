'use strict';
// Video ở tab mở nền (Settings → Chung, general.backgroundMedia): a tab opened in the background (a
// link pressed with the middle button, Ctrl+click, Mở trong tab nền) loads its page, but its videos
// and sounds wait until the tab is first shown, as in Chrome ('wait'); or they play at once ('play').
// The window's tab strip marks such a tab's <webview> (webpreferences tyranBackground=yes) and says
// when it is shown (media:shown); src/preload/bgmedia.js, in each frame of its pages, asks whether to
// hold (media:held) and lets go when told (media:go).
const { ipcMain, webContents } = require('electron');
const data = require('./data');

const held = new Set(); // tabs' webContents opened in the background and not shown yet
let next = false; // (the webview about to be made: opened in the background)
const log = (...a) => process.env.TYRAN_SHOT && console.log('[bgmedia]', ...a); // (the headless tests)
const waits = () => (data.settings.data.general?.backgroundMedia || 'wait') === 'wait';

// (will-attach-webview) whether the tab strip opened it in the background
function claim(params) {
  next = /(^|,)\s*tyranBackground\s*=\s*(yes|true|1)\b/i.test(String(params?.webpreferences || ''));
}

// (web-contents-created: right after will-attach-webview, for the guest it made)
function adopt(guest) {
  if (next) {
    held.add(guest);
    guest.once('destroyed', () => held.delete(guest));
    log('held', guest.id);
  }
  next = false;
}

// every frame of the tab's page lets its media go
function letGo(wc) {
  if (!held.delete(wc) || wc.isDestroyed()) return;
  log('go', wc.id);
  try {
    for (const f of wc.mainFrame.framesInSubtree) {
      try {
        f.send('media:go');
      } catch {
        /* (a frame going) */
      }
    }
  } catch {
    /* (the page is going) */
  }
}

// (Settings: 'play' now) the tabs still waiting play
function releaseAll() {
  for (const wc of [...held]) letGo(wc);
}

function register() {
  // (each frame of a tab's page, as it starts) hold its media?
  ipcMain.on('media:held', (e) => {
    let hold = false;
    try {
      hold = waits() && held.has(e.sender);
    } catch {
      hold = false;
    }
    e.returnValue = hold;
  });
  // (the tab strip) the tab is shown: its media goes
  ipcMain.handle('media:shown', (e, wcId) => {
    const wc = webContents.fromId(Number(wcId));
    if (wc && wc.hostWebContents === e.sender) letGo(wc);
    return true;
  });
}

module.exports = { claim, adopt, register, releaseAll };
