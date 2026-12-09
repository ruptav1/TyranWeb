'use strict';
// A tab a page's window.open opened: the page is given a stand-in for that tab's window
// (src/preload/popups.js) where it got null. TyranWeb opens these tabs itself (main.js openInTab:
// Electron's window open handler opens nothing then, and window.open returns null), and pages read
// null as a popup blocker: anti-adblock pages refuse to work then, even with the shield off. With
// the stand-in the page sees whether its tab is still open (closed), and can close it, bring it to
// the front (focus) and send it to another address (location), as with a window it opened in Chrome.
// Only for window.open (the stand-in tells main it is under way, 'winopen:arm'): links with
// target=_blank get nothing, and an opening the popup guard kept or dropped gets null as before.
const crypto = require('crypto');
const { ipcMain, webContents } = require('electron');

const armed = new Map(); // page's webContents id -> undefined (window.open under way) or the token of the tab it opened
const tabs = new Map(); // token -> { opener, url, guest, closed, close, go }
const MAX = 500; // (all pages together: the oldest go)

const alive = (wc) => !!wc && !wc.isDestroyed();
const webUrl = (url) => typeof url === 'string' && url.length < 8192 && /^https?:/i.test(url);

// in main.js's window open handler, for the tab about to open: its token (null when that is not a
// window.open the stand-in looks after)
function opened(wc, url) {
  if (!armed.has(wc.id)) return null;
  const token = crypto.randomBytes(12).toString('base64url');
  armed.set(wc.id, token);
  tabs.set(token, { opener: wc.id, url, guest: null, closed: false, close: false, go: null });
  if (tabs.size > MAX) tabs.delete(tabs.keys().next().value);
  return token;
}

function forget(openerId) {
  armed.delete(openerId);
  for (const [token, t] of tabs) if (t.opener === openerId) tabs.delete(token);
}

const mine = (e, token) => {
  const t = tabs.get(String(token));
  return t && t.opener === e.sender.id ? t : null;
};
const referrer = (e) => ({ url: e.senderFrame?.url || '', policy: 'strict-origin-when-cross-origin' });

// the stand-in, just before and just after window.open (both sync: the handler runs in between)
ipcMain.on('winopen:arm', (e) => {
  armed.set(e.sender.id, undefined);
  e.returnValue = true;
});
ipcMain.on('winopen:take', (e) => {
  const token = armed.get(e.sender.id) || null;
  armed.delete(e.sender.id);
  e.returnValue = token;
});

ipcMain.on('winopen:closed', (e, token) => {
  const t = mine(e, token);
  e.returnValue = !t || t.closed;
});

// its address, to a page of the same origin only (another site's window does not tell it)
ipcMain.on('winopen:url', (e, token) => {
  const t = mine(e, token);
  const url = t && ((alive(t.guest) && t.guest.getURL()) || t.url);
  try {
    e.returnValue = url && new URL(url).origin === e.senderFrame?.origin ? url : null;
  } catch {
    e.returnValue = null;
  }
});

ipcMain.on('winopen:do', (e, token, op, url) => {
  const t = mine(e, token);
  if (!t || t.closed) return;
  const guest = alive(t.guest) ? t.guest : null;
  if (op === 'close') {
    t.closed = true;
    // (the window closes its tab as Tiện ích's tabs.remove does: ui/js/extensions.js)
    if (guest) guest.hostWebContents?.send('crx:close', guest.id);
    else t.close = true;
  } else if (op === 'go' && webUrl(url)) {
    if (guest) guest.loadURL(url, { httpReferrer: referrer(e) }).catch(() => {});
    else t.go = { url, httpReferrer: referrer(e) };
  } else if (op === 'focus' && guest) {
    // (one not shown yet stays where it is: it was just opened, in front unless meant for the background)
    guest.hostWebContents?.send('crx:activate', guest.id);
  }
});

// the window, once the tab has its page (ui/js/tabs.js): what the page asked of it meanwhile is done
ipcMain.handle('winopen:bind', (e, token, wcId) => {
  const t = tabs.get(String(token));
  const guest = webContents.fromId(Number(wcId));
  if (!t || t.guest || !alive(guest) || guest.hostWebContents?.id !== e.sender.id) return false;
  t.guest = guest;
  guest.once('destroyed', () => (t.closed = true));
  if (t.close) e.sender.send('crx:close', guest.id);
  else if (t.go) guest.loadURL(t.go.url, { httpReferrer: t.go.httpReferrer }).catch(() => {});
  t.go = null;
  return true;
});

module.exports = { opened, forget };
