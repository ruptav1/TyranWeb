// Tin RSS: the feeds followed (main/feeds.js keeps them, sealed in the profile), read again every half
// hour; RSS 2.0, RSS 1.0 (RDF), Atom and JSON Feed. The sidebar's panel lists their items (the ones not
// opened yet in bold), all feeds or one; the address bar's chip follows the feeds a page names
// (preload/webview.js tells them). A page's address given instead of a feed's is looked into for one.
import { api, h, on, emit, esc, debounce, faviconHtml, timeAgo, hostOf } from './util.js';
import { active, createTab } from './tabs.js';
import { openMenu, openPopover, promptText, toast } from './menus.js';
import { icon } from 'tyran://shared/icons.js';
import { t } from 'tyran://shared/i18n.js';

export const F = { feeds: [], items: {}, read: new Set(), busy: false };
const EVERY = 30 * 60e3;
const MAX_ITEMS = 60;
const uid = () => 'f' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const save = debounce(() => api.invoke('feeds:set', { feeds: F.feeds, items: F.items, read: [...F.read] }).catch(() => {}), 700);
const changed = () => emit('feeds:changed');

// ---------------------------------------------------------------- reading a feed
const abs = (u, base) => {
  try {
    const x = new URL(String(u || '').trim(), base);
    return /^https?:$/.test(x.protocol) ? x.href : '';
  } catch {
    return '';
  }
};
const text = (el) => (el?.textContent || '').trim();
const kids = (el, name) => [...(el?.children || [])].filter((c) => c.localName === name);
const kid = (el, ...names) => {
  for (const n of names) {
    const c = kids(el, n)[0];
    if (c) return c;
  }
  return null;
};
// (an RSS <link>: its own, not an atom:link beside it)
const rssLink = (el) => text(kids(el, 'link').find((l) => !l.namespaceURI || l.namespaceURI === el.namespaceURI) || kids(el, 'link')[0]);
const when = (s) => {
  const d = Date.parse(String(s || '').trim());
  return isNaN(d) ? 0 : d;
};
// a description's words alone (read inertly: nothing in it is run or loaded)
const plain = (html) => {
  if (!html) return '';
  const d = new DOMParser().parseFromString(String(html), 'text/html');
  return (d.body?.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 300);
};
const FEED_TYPES = /^application\/(rss|atom|feed|rdf)\+(xml|json)$|^application\/(rss|atom)$|^text\/xml$/i;

export function parseFeed(body, base) {
  body = String(body || '').replace(/^﻿/, '').trim();
  if (body[0] === '{') {
    try {
      const j = JSON.parse(body);
      if (!Array.isArray(j.items)) return null;
      return {
        title: String(j.title || ''),
        site: abs(j.home_page_url, base),
        items: j.items.map((i) => ({ id: String(i.id || i.url || ''), title: String(i.title || ''), link: abs(i.url || i.external_url, base), date: when(i.date_published || i.date_modified), text: plain(i.summary || i.content_html || i.content_text) })),
      };
    } catch {
      return null;
    }
  }
  if (body[0] !== '<') return null;
  const doc = new DOMParser().parseFromString(body, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length) return null;
  const root = doc.documentElement;
  if (root.localName === 'feed') {
    const link = (el) => {
      const ls = kids(el, 'link');
      const l = ls.find((x) => (x.getAttribute('rel') || 'alternate') === 'alternate') || ls[0];
      return abs(l?.getAttribute('href'), base);
    };
    return {
      title: text(kid(root, 'title')),
      site: link(root),
      items: kids(root, 'entry').map((e) => ({ id: text(kid(e, 'id')) || link(e), title: plain(text(kid(e, 'title'))), link: link(e), date: when(text(kid(e, 'published', 'updated', 'issued', 'modified'))), text: plain(text(kid(e, 'summary', 'content'))) })),
    };
  }
  if (root.localName === 'rss' || root.localName === 'RDF') {
    const ch = kid(root, 'channel');
    const items = root.localName === 'rss' ? kids(ch, 'item') : kids(root, 'item');
    return {
      title: text(kid(ch, 'title')),
      site: abs(rssLink(ch), base),
      items: items.map((i) => {
        const guid = kid(i, 'guid');
        const link = rssLink(i) || (guid && guid.getAttribute('isPermaLink') !== 'false' ? text(guid) : '');
        return { id: text(guid) || link || text(kid(i, 'title')), title: plain(text(kid(i, 'title'))), link: abs(link, base), date: when(text(kid(i, 'pubDate', 'date', 'published', 'updated'))), text: plain(text(kid(i, 'description', 'encoded', 'summary'))) };
      }),
    };
  }
  return null;
}

// the feeds a page names
function discover(html, base) {
  const d = new DOMParser().parseFromString(String(html || ''), 'text/html');
  return [...d.querySelectorAll('link[rel~="alternate" i][href]')].filter((l) => FEED_TYPES.test((l.getAttribute('type') || '').trim())).map((l) => abs(l.getAttribute('href'), base)).filter(Boolean);
}

// a feed's items as read now, with the ones kept from before (newest first)
function merge(f, p) {
  const fresh = p.items
    .filter((i) => i.link || i.title)
    .map((i) => ({ ...i, id: `${f.id}|${String(i.id || i.link || i.title).slice(0, 500)}`, title: String(i.title || i.text.slice(0, 120) || hostOf(i.link)).slice(0, 500) }));
  const seen = new Set(fresh.map((i) => i.id));
  const list = [...fresh, ...(F.items[f.id] || []).filter((i) => !seen.has(i.id))];
  list.sort((a, b) => (b.date || 0) - (a.date || 0));
  F.items[f.id] = list.slice(0, MAX_ITEMS);
}

async function fetchParsed(url) {
  const r = await api.invoke('feeds:fetch', url).catch(() => null);
  if (!r?.ok) return { error: r?.error || String(r?.status || 'error') };
  const p = parseFeed(r.text, r.url || url);
  return p ? { p, url: r.url || url } : { error: 'parse', html: r.text, base: r.url || url };
}

async function refreshOne(f) {
  const r = await fetchParsed(f.url);
  f.checked = Date.now();
  f.error = r.error || '';
  if (!r.p) return;
  if (r.p.site) f.site = r.p.site;
  merge(f, r.p);
}

export async function refreshAll() {
  if (F.busy || !F.feeds.length) return;
  F.busy = true;
  changed();
  const queue = [...F.feeds];
  const worker = async () => {
    while (queue.length) await refreshOne(queue.shift()).catch(() => {});
  };
  await Promise.all([worker(), worker(), worker()]);
  // (items no longer kept need no mark)
  const present = new Set(Object.values(F.items).flatMap((l) => l.map((i) => i.id)));
  F.read = new Set([...F.read].filter((id) => present.has(id)));
  F.busy = false;
  save();
  changed();
}

export const followed = (url) => F.feeds.find((f) => f.url === url);

export async function follow(url, hint = '') {
  if (followed(url)) return true;
  let r = await fetchParsed(url);
  // (a page's address: the first feed it names)
  if (!r.p && r.html) {
    const found = discover(r.html, r.base)[0];
    if (found) {
      if (followed(found)) return true;
      url = found;
      r = await fetchParsed(found);
    }
  }
  if (!r.p) {
    toast(t('Không đọc được nguồn tin này'), { icon: 'warn' });
    return false;
  }
  const f = { id: uid(), url, title: String(hint || r.p.title || hostOf(url)).slice(0, 300), site: r.p.site || '', added: Date.now(), checked: Date.now(), error: '' };
  F.feeds.push(f);
  merge(f, r.p);
  save();
  changed();
  toast(t('Đã theo dõi {0}', f.title), { icon: 'rss' });
  return true;
}

export function unfollow(id) {
  F.feeds = F.feeds.filter((f) => f.id !== id);
  delete F.items[id];
  save();
  changed();
}

export const unread = (fid) => (fid ? F.items[fid] || [] : Object.values(F.items).flat()).filter((i) => !F.read.has(i.id)).length;

function markRead(ids, on = true) {
  for (const id of ids) on ? F.read.add(id) : F.read.delete(id);
  save();
  changed();
}

// ---------------------------------------------------------------- start
async function load() {
  const d = await api.invoke('feeds:get').catch(() => null);
  if (!d) return;
  F.feeds = Array.isArray(d.feeds) ? d.feeds : [];
  F.items = d.items && typeof d.items === 'object' ? d.items : {};
  F.read = new Set(Array.isArray(d.read) ? d.read : []);
  changed();
  const oldest = Math.min(...F.feeds.map((f) => f.checked || 0));
  if (F.feeds.length && Date.now() - oldest > EVERY) setTimeout(refreshAll, 15e3);
}
setTimeout(load, 2500);
setInterval(refreshAll, EVERY);

// ---------------------------------------------------------------- the sidebar's panel
let filter = ''; // (a feed's id: its items alone)

const feedIcon = (f, size = 16) => faviconHtml(f.site ? `https://${hostOf(f.site)}/favicon.ico` : '', f.title, f.site || f.url, size);

function openItem(i, background = false) {
  if (!i.link) return;
  createTab({ url: i.link, background, openerId: active()?.id });
  markRead([i.id]);
}

function itemMenu(i, e) {
  const read = F.read.has(i.id);
  openMenu(
    [
      { label: t('Mở trong tab mới'), icon: 'external', disabled: !i.link, run: () => openItem(i) },
      { label: t('Mở trong nền'), icon: 'tabs', disabled: !i.link, run: () => openItem(i, true) },
      { label: read ? t('Đánh dấu chưa đọc') : t('Đánh dấu đã đọc'), icon: 'check', run: () => markRead([i.id], !read) },
      { label: t('Sao chép liên kết'), icon: 'copy', disabled: !i.link, run: () => navigator.clipboard.writeText(i.link) },
    ],
    { x: e.clientX, y: e.clientY }
  );
}

function feedMenu(f, e) {
  openMenu(
    [
      { label: t('Đổi tên…'), icon: 'edit', run: async () => {
        const name = await promptText({ title: t('Tên nguồn tin'), value: f.title });
        if (!name) return;
        f.title = name.slice(0, 300);
        save();
        changed();
      } },
      { label: t('Mở trang web'), icon: 'globe', disabled: !f.site, run: () => createTab({ url: f.site }) },
      { label: t('Đánh dấu đã đọc hết'), icon: 'check', run: () => markRead((F.items[f.id] || []).map((i) => i.id)) },
      { label: t('Bỏ theo dõi'), icon: 'trash', run: () => {
        if (filter === f.id) filter = '';
        unfollow(f.id);
      } },
    ],
    { x: e.clientX, y: e.clientY }
  );
}

async function addFeed() {
  const tab = active();
  const suggestion = tab?.feeds?.[0]?.url || (tab && /^https?:/.test(tab.url) ? tab.url : 'https://');
  const url = await promptText({ title: t('Địa chỉ nguồn tin hoặc trang web'), value: suggestion, okLabel: t('Theo dõi') });
  if (!url || !/^https?:\/\/.+\..+/.test(url.trim())) return;
  await follow(url.trim());
}

export function feedsPanel(body, head) {
  const reload = h('button', { class: 'icon-btn', title: t('Làm mới'), html: icon('reload', 15), onclick: () => refreshAll() });
  head.append(
    reload,
    h('button', { class: 'icon-btn', title: t('Đánh dấu đã đọc hết'), html: icon('check', 15), onclick: () => markRead(Object.entries(F.items).filter(([k]) => !filter || k === filter).flatMap(([, l]) => l.map((i) => i.id))) }),
    h('button', { class: 'icon-btn', title: t('Theo dõi nguồn tin…'), html: icon('plus', 15), onclick: addFeed })
  );
  const chips = h('div', { class: 'feed-chips' });
  const list = h('div', { class: 'panel-list feed-list' });
  body.append(chips, list);
  const render = () => {
    if (!body.isConnected) return void off();
    reload.classList.toggle('spin', F.busy);
    if (filter && !F.feeds.some((f) => f.id === filter)) filter = '';
    const chip = (id, label, ico, n, f) => {
      const b = h('button', { class: 'feed-chip' + (filter === id ? ' on' : ''), title: f?.error ? `${label}\n${t('Không đọc được nguồn tin này')}` : label });
      b.innerHTML = `${ico}<span class="feed-chip-name">${esc(label)}</span>${n ? `<span class="feed-count">${n > 999 ? '999+' : n}</span>` : ''}`;
      if (f?.error) b.classList.add('bad');
      b.addEventListener('click', () => ((filter = id), render()));
      if (f) b.addEventListener('contextmenu', (e) => (e.preventDefault(), feedMenu(f, e)));
      return b;
    };
    chips.replaceChildren(chip('', t('Tất cả'), icon('rss', 14), unread()), ...F.feeds.map((f) => chip(f.id, f.title || hostOf(f.url), feedIcon(f, 14), unread(f.id), f)));
    if (!F.feeds.length) {
      list.innerHTML = `<div class="empty-note">${esc(t('Chưa theo dõi nguồn tin nào'))}</div>`;
      return;
    }
    const names = new Map(F.feeds.map((f) => [f.id, f]));
    const items = (filter ? F.items[filter] || [] : Object.values(F.items).flat()).slice().sort((a, b) => (b.date || 0) - (a.date || 0)).slice(0, 300);
    list.replaceChildren(
      ...items.map((i) => {
        const f = names.get(i.id.split('|')[0]);
        const row = h('div', { class: 'panel-item feed-item' + (F.read.has(i.id) ? '' : ' unread'), title: [i.title, i.text, i.link].filter(Boolean).join('\n\n') });
        row.innerHTML = `${f ? feedIcon(f) : ''}<span class="pi-text"><span class="pi-title">${esc(i.title)}</span><span class="pi-sub">${esc([f?.title, i.date ? timeAgo(i.date) : ''].filter(Boolean).join(' · '))}</span></span>`;
        row.addEventListener('click', () => openItem(i));
        row.addEventListener('auxclick', (e) => e.button === 1 && openItem(i, true));
        row.addEventListener('contextmenu', (e) => (e.preventDefault(), itemMenu(i, e)));
        return row;
      })
    );
    if (!items.length) list.innerHTML = `<div class="empty-note">${esc(t('Không có tin nào'))}</div>`;
  };
  const off = on('feeds:changed', render);
  render();
}

// ---------------------------------------------------------------- the address bar's chip
export function feedsPopover(anchor, tab = active()) {
  const list = (tab?.feeds || []).slice(0, 12);
  if (!list.length) return;
  const rows = h('div', { class: 'feed-offer' });
  const paint = () =>
    rows.replaceChildren(
      ...list.map((x) => {
        const on = !!followed(x.url);
        const btn = h('button', { class: 'btn small' + (on ? '' : ' primary'), text: on ? t('Đã theo dõi') : t('Theo dõi') });
        btn.addEventListener('click', async () => {
          if (on) unfollow(followed(x.url).id);
          else {
            btn.disabled = true;
            await follow(x.url, x.title);
          }
          paint();
          emit('feeds', tab);
        });
        return h('div', { class: 'feed-offer-row' }, h('span', { class: 'feed-offer-name', title: x.url, text: x.title || x.url.replace(/^https?:\/\//, '') }), btn);
      })
    );
  paint();
  openPopover(h('div', { class: 'site-pop feed-pop' }, h('div', { class: 'pop-head' }, h('span', { class: 'pop-head-ico', html: icon('rss', 18) }), h('b', { text: t('Tin RSS') })), rows), anchor, { align: 'end' });
}
export const pageFollowed = (tab) => (tab?.feeds || []).some((x) => followed(x.url));
