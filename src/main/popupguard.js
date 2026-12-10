'use strict';
// Chặn tab tự nhảy (Settings → Quyền riêng tư, privacy.popupGuard): a tab or window a page opens by
// itself, not one the user asked for, does not take the screen. It is kept instead, unloaded, in
// Lịch sử → Tab tự mở (the history page put in the background of that window, next to the page,
// as the place they wait), and opened from there with a press. A site blocked there opens none.
//
// Asked for: within a moment of the user's own press in the page (src/preload/popups.js tells each
// one, from every frame; scripts cannot fake them), the link pressed, a page of the same site, or a
// popup window (sign-in and payment windows). Anything else (ads opening tabs on any click or by
// themselves, anti-adblock pages) is caught. Pages of TyranWeb and of extensions are left alone.
// Incognito tabs' catches are kept in memory only, and shown only to incognito pages.
const path = require('path');
const { app, ipcMain } = require('electron');
const data = require('./data');
const { JsonStore } = require('./store');
const { getDomain } = require(require.resolve('tldts-experimental', { paths: [path.dirname(require.resolve('@ghostery/adblocker-electron'))] }));

const FRESH = 1500; // (how long after a press an opening counts as asked for)
const KEEP = 300;
const store = new JsonStore(path.join(data.dir, 'popups.json'), { items: [], blocked: [] }, { delay: 800 });
let privItems = []; // (incognito: never written)
const presses = new Map(); // page's webContents id -> { at, links: [{ url, at }] }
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
ipcMain.on('popup:press', (e, link) => {
  const id = e.sender.id;
  const now = Date.now();
  const p = presses.get(id) || { at: 0, links: [] };
  p.at = now;
  if (typeof link === 'string' && /^https?:/i.test(link) && link.length < 8192) {
    p.links = p.links.filter((l) => now - l.at < FRESH && l.url !== bare(link));
    p.links.push({ url: bare(link), at: now });
    if (p.links.length > 8) p.links.shift();
  }
  presses.set(id, p);
});

// ---------------------------------------------------------------- deciding
// 'allow' (as ever), 'catch' (kept in Tab tự mở) or 'drop' (a blocked site; or an empty window
// opened with no press)
function judge(wc, { url, features }) {
  const from = wc.getURL();
  if (!/^https?:/i.test(from)) return 'allow';
  // (a site the shield is off for (Bảo vệ trên …: privacy.adblockOff) gets none of the protections,
  // this one too: pages that check their ad tab opened, as anti-adblock pages do, then work; and
  // the shield's own switch for it turns it on or off for one site, over Settings: siteshields.js)
  if (!require('./siteshields').want('popups', from, on())) return 'allow';
  const p = presses.get(wc.id);
  const fresh = !!p && Date.now() - p.at < FRESH;
  if (fresh && p.links.some((l) => l.url === bare(url) && Date.now() - l.at < FRESH)) return 'allow';
  const site = siteOf(from);
  const blocked = list().blocked.find((b) => b.site === site);
  if (fresh && /^https?:/i.test(url) && siteOf(url) === site) return 'allow';
  if (blocked) {
    blocked.n = (blocked.n || 0) + 1;
    blocked.last = Date.now();
    store.save();
    changed();
    return 'drop';
  }
  if (fresh && (features || url === 'about:blank')) return 'allow';
  if (!/^https?:/i.test(url)) return 'drop';
  return 'catch';
}

// a caught opening kept; the window told (it puts Tab tự mở in the background)
function keep(wc, url) {
  const priv = isPrivate(wc);
  const items = priv ? privItems : store.data.items;
  const from = wc.getURL();
  items.unshift({ id: newId(), url: String(url).slice(0, 8192), from: String(from).slice(0, 8192), site: siteOf(from), at: Date.now() });
  if (items.length > KEEP) items.length = KEEP;
  if (!priv) store.save();
  const host = wc.hostWebContents;
  if (host && !host.isDestroyed()) host.send('popups:caught', { openerWcId: wc.id });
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
  forget: (id) => presses.delete(id),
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
