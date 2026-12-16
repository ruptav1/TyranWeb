'use strict';
// Vượt link rút gọn: the rules run in the pages themselves (src/preload/webview.js, "Vượt link rút
// gọn"); here, whether they may on a page (Settings → Quyền riêng tư, and the shield's switch for the
// site: siteshields.js 'linkskip'), a guard that keeps a tab from going round in circles, and the
// destination: found by the page's rules, or the page's own way out of the shortener (a navigation to
// another site, a file), held back there. The tab stays on the shortener's page; the toolbar's Vượt
// link button (ui/js/linkskip.js) shows where it leads, to copy or open in a new tab or window. The
// user's own press in the page (a link they chose) is never held.
const path = require('path');
const { ipcMain } = require('electron');
const shields = require('./siteshields');
const { getDomain } = require(require.resolve('tldts-experimental', { paths: [path.dirname(require.resolve('@ghostery/adblocker-electron'))] }));

const HOPS = 12; // a tab's last steps kept...
const WITHIN = 15000; // ...for this long
const hops = new WeakMap(); // tab's webContents -> [{ from, to, at }]
const PRESSES = 1; // a page (its address) that pressed buttons for the user, loaded...
const PRESS_WITHIN = 60000; // ...in this long
const presses = new WeakMap(); // tab's webContents -> [{ url, at }]
const STEP = 8000; // (a step the rules chose: its navigation, redirects included, let through for this long)
const OWN = 1500; // (a navigation this soon after the user's own press in the page is theirs)
const pages = new Map(); // tab's webContents id -> { page, link, hopUntil, allowed: Set }: a shortener's page
const userPress = new Map(); // tab's webContents id -> when the user last pressed in its page (top frame)
const bare = (url) => String(url || '').split('#')[0];
const log = (...a) => process.env.TYRAN_SHOT && console.log('[linkskip]', ...a); // (the headless tests)
function siteOf(url) {
  try {
    const u = new URL(url);
    return getDomain(u.hostname) || u.hostname;
  } catch {
    return '';
  }
}

// what a tab's page is, for the toolbar: a shortener's page (and where it leads, once found), or not
function stateOf(id) {
  const s = pages.get(id);
  return s ? { page: s.page, link: s.link } : { page: null, link: null };
}
function tell(wc) {
  try {
    const host = wc.hostWebContents;
    if (host && !host.isDestroyed()) host.send('linkskip:state', { wcId: wc.id, ...stateOf(wc.id) });
  } catch {
    /* (window gone) */
  }
}
function hold(wc, url, how) {
  const s = pages.get(wc.id);
  if (!s) return;
  s.link = url;
  log(how, String(url).slice(0, 160));
  tell(wc);
}
// may the page go (or a file come) from here: a step the rules chose, the user's own press, or the
// shortener's own site
function letGo(id, s, url, sameSiteOk) {
  const now = Date.now();
  if (now < s.hopUntil) return true;
  if (now - (userPress.get(id) || 0) < OWN) return true;
  return sameSiteOk && siteOf(url) === siteOf(s.page);
}

// a tab's page: its navigations away from a shortener's page looked at
function watch(wc) {
  const id = wc.id;
  const away = (e) => {
    const s = pages.get(id);
    if (!s || e.isMainFrame === false || e.isSameDocument) return;
    const url = e.url || '';
    if (!/^https?:/i.test(url) || letGo(id, s, url, true)) return;
    e.preventDefault();
    hold(wc, url, 'held');
  };
  wc.on('will-navigate', away);
  wc.on('will-redirect', away);
  // (another page: the state goes, unless it is the page that has just told it)
  wc.on('did-navigate', (e, url) => {
    const s = pages.get(id);
    if (!s || bare(url) === s.page) return;
    pages.delete(id);
    tell(wc);
  });
  wc.once('destroyed', () => {
    pages.delete(id);
    userPress.delete(id);
  });
}

// a file from a shortener's page that the user did not ask for: held as its destination
// (main/sessions.js, will-download)
function holdDownload(item, wc) {
  if (!wc || wc.isDestroyed()) return false;
  const s = pages.get(wc.id);
  if (!s) return false;
  const url = item.getURL();
  if (s.allowed.has(url) || letGo(wc.id, s, url, false)) {
    s.allowed.add(url);
    return false;
  }
  hold(wc, url, 'held file');
  return true;
}

function register() {
  // the user's own presses (src/preload/popups.js), in the page itself (not in a frame of it: a
  // captcha's box)
  ipcMain.on('popup:press', (e) => {
    try {
      if (e.senderFrame && !e.senderFrame.parent) userPress.set(e.sender.id, Date.now());
    } catch {
      /* (frame gone) */
    }
  });
  // on for the page at `url`? (asked by a page only where there is something to do: a shortener's
  // page, which the toolbar then shows)
  ipcMain.on('linkskip:on', (e, url) => {
    let ok = false;
    try {
      ok = typeof url === 'string' && /^https?:/i.test(url) && !!e.sender.hostWebContents && shields.want('linkskip', url);
    } catch {
      ok = false;
    }
    log('on?', ok, String(url).slice(0, 120));
    if (ok) {
      pages.set(e.sender.id, { page: bare(url), link: null, hopUntil: 0, allowed: new Set() });
      tell(e.sender);
    }
    e.returnValue = ok;
  });
  // where the page at `from` leads, found by its rules
  ipcMain.on('linkskip:found', (e, from, to) => {
    const s = pages.get(e.sender.id);
    if (!s || bare(from) !== s.page || typeof to !== 'string' || !/^https?:\/\//i.test(to) || to.length > 8192) return;
    hold(e.sender, to, 'found');
  });
  // may the tab go from `from` to `to` (a step on the shortener's way)? Not to a page it went to from
  // here a moment ago, and not on and on: a chain that comes back to where it was, or many steps in
  // a short time, stops
  ipcMain.on('linkskip:go', (e, from, to) => {
    let ok = false;
    try {
      const now = Date.now();
      const list = (hops.get(e.sender) || []).filter((h) => now - h.at < WITHIN);
      const f = bare(from);
      const t = bare(to);
      ok = /^https?:/i.test(t) && shields.want('linkskip', String(from)) && !list.some((h) => h.to === t || (h.from === t && h.to === f)) && list.length < HOPS;
      if (ok) list.push({ from: f, to: t, at: now });
      hops.set(e.sender, list.slice(-HOPS));
      const s = ok && pages.get(e.sender.id);
      if (s) s.hopUntil = now + STEP;
    } catch {
      ok = false;
    }
    log('go', ok, String(from).slice(0, 80), '->', String(to).slice(0, 120));
    e.returnValue = ok;
  });
  // may the page at `url` have its buttons pressed (its form sent) for the user? Asked once a page
  // is loaded; once a minute for an address: a page that comes back after it (the site said no) is
  // left to the user
  ipcMain.on('linkskip:press', (e, url) => {
    let ok = false;
    try {
      const now = Date.now();
      const list = (presses.get(e.sender) || []).filter((p) => now - p.at < PRESS_WITHIN);
      const u = bare(url);
      ok = shields.want('linkskip', String(url)) && list.filter((p) => p.url === u).length < PRESSES;
      if (ok) list.push({ url: u, at: now });
      presses.set(e.sender, list.slice(-20));
    } catch {
      ok = false;
    }
    log('press', ok, String(url).slice(0, 120));
    e.returnValue = ok;
  });
}

module.exports = { register, watch, holdDownload, stateOf };
