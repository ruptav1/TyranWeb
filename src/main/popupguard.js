'use strict';
// Chặn tab tự nhảy (Settings → Quyền riêng tư, privacy.popupGuard): a tab or window a page opens by
// itself, not one the user asked for, does not take the screen. It is kept instead, unloaded, in
// Lịch sử → Tab tự mở (the history page put in the background of that window, next to the page,
// as the place they wait), and opened from there with a press. A site blocked there opens none.
//
// Asked for: within a moment of the user's own press in the page (src/preload/popups.js tells each
// one, from every frame, with what was pressed: a link, a control or nothing; scripts cannot fake
// them), the link pressed, a page of the same site, or a popup window from a button (sign-in and
// payment windows). Anything else (ads opening tabs on any click or by themselves, anti-adblock
// pages) is caught. Pages of TyranWeb and of extensions are left alone. Incognito tabs' catches are
// kept in memory only, and shown only to incognito pages.
//
// Ads' other ways in, caught too:
//  - a see-through link over the page, which any press lands on (the preload counts it as nothing);
//  - window.open(…, 'noopener'), which is no popup window;
//  - an empty window (about:blank) or a page of the site, opened on a press of nothing, then sent
//    to an ad (a redirect, or the opener setting its address): watched for a moment (watch);
//  - the page's own tab sent to an ad as it opens a tab (the user's link opened in a new tab, the ad
//    in the old one), or on a press of nothing (navigating).
const path = require('path');
const { app, ipcMain, webContents } = require('electron');
const data = require('./data');
const { JsonStore } = require('./store');
const { getDomain } = require(require.resolve('tldts-experimental', { paths: [path.dirname(require.resolve('@ghostery/adblocker-electron'))] }));

const FRESH = 1500; // (how long after a press an opening counts as asked for)
const UNDER = 2000; // (how long after the page opened something its own tab may not be sent to another site)
const WATCH = 15000; // (how long a watched opening's addresses are judged)
const KEEP = 300;
const store = new JsonStore(path.join(data.dir, 'popups.json'), { items: [], blocked: [] }, { delay: 800 });
let privItems = []; // (incognito: never written)
const presses = new Map(); // page's webContents id -> { at, aim, links: [{ url, at }] }
const opened = new Map(); // page's webContents id -> when it last opened something
let changed = () => {};

const on = () => data.settings.data.privacy?.popupGuard !== false;
const isPrivate = (wc) => {
  try {
    return !wc.session.isPersistent();
  } catch {
    return false;
  }
};
function siteOf(url) {
  try {
    const u = new URL(url);
    if (!/^https?:$/.test(u.protocol)) return '';
    return getDomain(u.hostname) || u.hostname;
  } catch {
    return '';
  }
}
const bare = (url) => String(url || '').split('#')[0];
let seq = 0;
const newId = () => `p${Date.now().toString(36)}${(++seq).toString(36)}`;

// ---------------------------------------------------------------- the user's presses
ipcMain.on('popup:press', (e, what) => {
  const id = e.sender.id;
  const now = Date.now();
  const p = presses.get(id) || { at: 0, aim: 'none', links: [] };
  const link = typeof what === 'string' ? what : what?.link;
  p.at = now;
  p.aim = ['link', 'control', 'none'].includes(what?.aim) ? what.aim : link ? 'link' : 'control';
  if (typeof link === 'string' && /^https?:/i.test(link) && link.length < 8192) {
    p.links = p.links.filter((l) => now - l.at < FRESH && l.url !== bare(link));
    p.links.push({ url: bare(link), at: now });
    if (p.links.length > 8) p.links.shift();
  }
  presses.set(id, p);
});

// ---------------------------------------------------------------- deciding
const guarded = (from) => /^https?:/i.test(from) && require('./siteshields').want('popups', from, on());
const pressed = (p, url) => p.links.some((l) => l.url === bare(url) && Date.now() - l.at < FRESH);
function blockedSite(site) {
  const blocked = list().blocked.find((b) => b.site === site);
  if (!blocked) return false;
  blocked.n = (blocked.n || 0) + 1;
  blocked.last = Date.now();
  store.save();
  changed();
  return true;
}

// A page opening a tab or window: 'allow' (as ever), 'watch' (allowed, its addresses judged for a
// moment: expect), 'catch' (kept in Tab tự mở) or 'drop' (a blocked site; or an empty window
// opened with no press). (popup: a real popup window, with its size given: main.js)
function judge(wc, { url, popup }) {
  const from = wc.getURL();
  // (a site the shield is off for (Bảo vệ trên …: privacy.adblockOff) gets none of the protections,
  // this one too: pages that check their ad tab opened, as anti-adblock pages do, then work; and
  // the shield's own switch for it turns it on or off for one site, over Settings: siteshields.js)
  if (!guarded(from)) return 'allow';
  opened.set(wc.id, Date.now());
  const p = presses.get(wc.id);
  const fresh = !!p && Date.now() - p.at < FRESH;
  if (fresh && pressed(p, url)) return 'allow';
  const site = siteOf(from);
  // (a page of the site: as asked for, but when nothing was pressed it may be the site's way to an ad)
  if (fresh && /^https?:/i.test(url) && siteOf(url) === site) return p.aim === 'none' ? 'watch' : 'allow';
  if (blockedSite(site)) return 'drop';
  if (fresh && url === 'about:blank') return 'watch';
  if (fresh && popup && p.aim === 'control') return 'allow';
  if (!/^https?:/i.test(url)) return 'drop';
  return 'catch';
}

// The page's own tab going to another address (main frame, by the page): 'allow', 'catch' (it stays,
// the address kept in Tab tự mở) or 'drop'. Not asked for: as the page opens a tab or window (the
// user's link put in a new tab, an ad in this one), or on a press of nothing - unless it is the
// link pressed or a page of the same site.
function judgeNav(wc, url) {
  const from = wc.getURL();
  if (!/^https?:/i.test(url) || !guarded(from)) return 'allow';
  const site = siteOf(from);
  if (siteOf(url) === site) return 'allow';
  const p = presses.get(wc.id);
  const fresh = !!p && Date.now() - p.at < FRESH;
  if (fresh && pressed(p, url)) return 'allow';
  const under = Date.now() - (opened.get(wc.id) || 0) < UNDER;
  if (!under && !(fresh && p.aim === 'none')) return 'allow';
  return blockedSite(site) ? 'drop' : 'catch';
}

// ---------------------------------------------------------------- watched openings
// An opening judged 'watch': the next window this page opens (main.js, did-create-window) or the
// tab with that address (adopt), watched for WATCH ms (until the user presses in it): sent to another
// site, not the link pressed nor from a button, it is closed and the address kept.
const expected = new Map(); // page's webContents id -> what the next window it opens is watched for
let expectedTabs = []; // [{ url, info, at }]
function expect(wc, url, asWindow) {
  const p = presses.get(wc.id) || { aim: 'none', links: [] };
  const info = { opener: wc.id, priv: isPrivate(wc), from: wc.getURL(), site: siteOf(wc.getURL()), aim: p.aim, links: p.links.map((l) => l.url), at: Date.now() };
  if (asWindow) return void expected.set(wc.id, info);
  const now = Date.now();
  expectedTabs = expectedTabs.filter((x) => now - x.at < 5000).concat({ url: bare(url), info, at: now });
}
function watch(wc, info, close) {
  if (!wc || wc.isDestroyed()) return;
  const until = Date.now() + WATCH;
  let done = false;
  let hooks = [];
  const stop = () => {
    done = true;
    if (!wc.isDestroyed()) for (const [ev, fn] of hooks) wc.removeListener(ev, fn);
  };
  const check = (e, url) => {
    if (done) return;
    const p = presses.get(wc.id);
    if (Date.now() > until || (p && p.at > info.at)) return stop();
    if (!/^https?:/i.test(url || '') || siteOf(url) === info.site || info.links.includes(bare(url)) || info.aim === 'control') return;
    stop();
    try {
      e.preventDefault?.();
    } catch {
      /* (too late to stop: it is closed) */
    }
    keepItem(info, url);
    if (process.env.TYRAN_SHOT) console.log('[popupguard] watched', url);
    close();
  };
  const nav = (e) => e.isMainFrame !== false && check(e, e.url);
  const started = (e) => e.isMainFrame && !e.isSameDocument && check(e, e.url);
  hooks = [
    ['will-navigate', nav],
    ['will-redirect', nav],
    ['did-start-navigation', started],
  ];
  for (const [ev, fn] of hooks) wc.on(ev, fn);
  wc.once('destroyed', () => (done = true));
}
// main.js: the window a page just opened
function windowOpened(opener, child, close) {
  const info = expected.get(opener.id);
  expected.delete(opener.id);
  if (info) watch(child, info, close);
}
// main.js: every new tab's page; the one an expected tab is (its first address)
function adopt(guest) {
  if (!expectedTabs.length) return;
  const first = (e) => {
    if (!e.isMainFrame || e.isSameDocument) return;
    guest.removeListener('did-start-navigation', first);
    const i = expectedTabs.findIndex((x) => x.url === bare(e.url) && Date.now() - x.at < 5000);
    if (i < 0) return;
    const [{ info }] = expectedTabs.splice(i, 1);
    watch(guest, info, () => {
      const host = guest.hostWebContents;
      if (host && !host.isDestroyed()) host.send('crx:close', guest.id);
    });
    // (this first address is the site's own: the watch starts from the next)
  };
  guest.on('did-start-navigation', first);
}

// a caught opening kept; the window told (it puts Tab tự mở in the background)
function keep(wc, url) {
  keepItem({ opener: wc.id, priv: isPrivate(wc), from: wc.getURL(), site: siteOf(wc.getURL()) }, url);
}
function keepItem({ opener, priv, from, site }, url) {
  const items = priv ? privItems : store.data.items;
  items.unshift({ id: newId(), url: String(url).slice(0, 8192), from: String(from).slice(0, 8192), site, at: Date.now() });
  if (items.length > KEEP) items.length = KEEP;
  if (!priv) store.save();
  const wc = webContents.fromId(opener);
  const host = wc && !wc.isDestroyed() ? wc.hostWebContents : null;
  if (host && !host.isDestroyed()) host.send('popups:caught', { openerWcId: opener });
  changed();
}

// ---------------------------------------------------------------- Lịch sử → Tab tự mở
const list = () => store.data;
function listFor(wc) {
  const priv = isPrivate(wc);
  return { items: priv ? privItems : store.data.items, blocked: store.data.blocked };
}
function remove(wc, id) {
  if (isPrivate(wc)) privItems = privItems.filter((x) => x.id !== id);
  else {
    store.data.items = store.data.items.filter((x) => x.id !== id);
    store.save();
  }
  changed();
}
function clear(wc, since = 0) {
  const keepOld = (x) => since && x.at < since;
  if (isPrivate(wc)) privItems = privItems.filter(keepOld);
  else {
    store.data.items = store.data.items.filter(keepOld);
    store.save();
  }
  changed();
}
function block(site) {
  site = String(site || '').toLowerCase();
  if (!site || store.data.blocked.some((b) => b.site === site)) return;
  store.data.blocked.unshift({ site, at: Date.now(), n: 0 });
  store.save();
  changed();
}
function unblock(site) {
  store.data.blocked = store.data.blocked.filter((b) => b.site !== site);
  store.save();
  changed();
}

app.on('will-quit', () => store.timer && store.flush());

module.exports = {
  judge,
  judgeNav,
  expect,
  windowOpened,
  adopt,
  forget: (id) => {
    presses.delete(id);
    opened.delete(id);
    expected.delete(id);
  },
  keep,
  listFor,
  remove,
  clear,
  block,
  unblock,
  set onChange(fn) {
    changed = fn;
  },
};
