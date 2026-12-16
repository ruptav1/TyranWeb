// Address bar: URL display, inline completion and a suggestion list built from open tabs,
// bookmarks, history and the search engine.
import { api, h, $, on, emit, esc, debounce, resolveInput, searchUrlFor, displayParts, prettyUrl, isNewTab, isInternal, faviconHtml } from './util.js';
import { S } from './state.js';
import { T, active, activate, navigate, createTab } from './tabs.js';
import { icon } from 'tyran://shared/icons.js';
import { t } from 'tyran://shared/i18n.js';
import { shieldPopover, vpnPopover, regionPopover, shieldState, vpnState } from './shields.js';
import { translatePopover, offered } from './translate.js';
import { readerPopover, askReader } from './reader.js';
import { feedsPopover, pageFollowed } from './feeds.js';
import { regionName } from 'tyran://shared/regions.js';

let box;
let input;
let display;
let siteBtn;
let zoomBadge;
let mangaChip;
let regionChip;
let starBtn;
let shieldBtn;
let trBtn;
let rdBtn;
let feedBtn;
let vpnBtn;
let dropdown = null;
let items = [];
let sel = 0;
let typed = '';
let queryId = 0;

export function buildOmnibox() {
  siteBtn = h('button', { class: 'omni-site', title: t('Thông tin trang') });
  input = h('input', { class: 'omni-input', type: 'text', spellcheck: 'false', autocomplete: 'off', placeholder: t('Tìm kiếm hoặc nhập địa chỉ web') });
  display = h('div', { class: 'omni-display' });
  zoomBadge = h('button', { class: 'omni-chip zoom-chip', hidden: true, title: t('Mức thu phóng — bấm để đặt lại') });
  // (a page showing a comic chapter: its pictures can be downloaded - manga.js)
  mangaChip = h('button', { class: 'omni-chip manga-chip', hidden: true, title: t('Tải truyện tranh (Ctrl+Shift+M)') });
  // (a search engine's results page: the country they are for - main/searchregion.js)
  regionChip = h('button', { class: 'omni-chip region-chip', hidden: true });
  starBtn = h('button', { class: 'omni-star icon-btn', title: t('Thêm dấu trang (Ctrl+D)'), html: icon('star', 16) });
  // (the ad blocker on this site, and the VPN: shields.js)
  shieldBtn = h('button', { class: 'omni-shield icon-btn' });
  // Dịch trang (translate.js)
  trBtn = h('button', { class: 'omni-translate icon-btn', html: icon('translate', 16) });
  vpnBtn = h('button', { class: 'omni-vpn', text: 'VPN', title: t('Đổi vị trí · Tor') });
  // Chế độ đọc (reader.js)
  rdBtn = h('button', { class: 'omni-reader icon-btn', html: icon('reader', 16) });
  // Tin RSS: the feeds the page names (feeds.js)
  feedBtn = h('button', { class: 'omni-feed icon-btn', html: icon('rss', 16), title: t('Tin RSS') });
  box = h('div', { class: 'omnibox' }, siteBtn, h('div', { class: 'omni-field' }, input, display), regionChip, mangaChip, zoomBadge, feedBtn, rdBtn, trBtn, shieldBtn, vpnBtn, starBtn);

  input.addEventListener('focus', () => {
    box.classList.add('focused');
    // (the page's address again: suggestions for what was typed before are gone)
    closeDropdown();
    const t = active();
    input.value = t && !isNewTab(t.url) ? prettyUrl(t.url) : '';
    sync();
    requestAnimationFrame(() => input.select());
  });
  input.addEventListener('blur', () => {
    box.classList.remove('focused');
    // Gone elsewhere, or the window itself left (another app: the input stays the focused element
    // of the page, but it is not being typed in): the list closes and the page's address is back.
    // (A blur followed at once by focus again, as when a suggestion is clicked, keeps it.)
    setTimeout(() => {
      if (!typing()) {
        closeDropdown();
        sync();
      }
    }, 120);
  });
  input.addEventListener('input', (e) => {
    typed = input.value;
    const inserting = e.inputType?.startsWith('insert');
    update(inserting);
  });
  input.addEventListener('keydown', onKey);
  zoomBadge.addEventListener('click', () => emit('command', { id: 'page.zoomReset' }));
  mangaChip.addEventListener('click', () => emit('command', { id: 'manga.open' }));
  regionChip.addEventListener('click', () => regionPopover(regionChip));
  starBtn.addEventListener('click', () => emit('bookmark-popover', starBtn));
  siteBtn.addEventListener('click', () => emit('site-info', siteBtn));
  shieldBtn.addEventListener('click', () => shieldPopover(shieldBtn));
  trBtn.addEventListener('click', () => translatePopover(trBtn));
  rdBtn.addEventListener('click', () => readerPopover(rdBtn));
  feedBtn.addEventListener('click', () => feedsPopover(feedBtn));
  vpnBtn.addEventListener('click', () => vpnPopover(vpnBtn));
  sync();
  return box;
}

// Another tab: what was typed and suggested was for the one before (still in the bar, it gets the
// new tab's address, selected). The page going elsewhere closes them only when not typing.
on('active', () => {
  closeDropdown();
  if (typing()) {
    const t = active();
    input.value = t && !isNewTab(t.url) ? prettyUrl(t.url) : '';
    input.select();
  }
  sync();
});
on('tab:update', (t) => t.id === T.activeId && (typing() || closeDropdown(), sync()));
on('bookmarks', sync);
on('shields', () => sync());
on('translate', (tab) => tab === active() && sync());
on('reader', (tab) => tab === active() && sync());
on('feeds', (tab) => tab === active() && sync());
on('feeds:changed', () => sync());
// (the popover shows as the page is translated, as Chrome's bubble does)
on('translate:pop', (tab) => {
  if (tab !== active() || !trBtn) return;
  sync();
  if (!trBtn.hidden) translatePopover(trBtn, tab);
});
on('settings', () => sync());
on('focus-omnibox', focus);

export function focus() {
  if (!input) return;
  input.focus();
  input.select();
}

// typed in now: focused, in a window that has the focus
const typing = () => document.activeElement === input && document.hasFocus();

// the results pages of the engines whose region can be picked (main/searchregion.js has the same)
const RESULTS = /^https:\/\/((www\.)?google(\.com?)?\.[a-z]{2,3}\/search|(www\.|cn\.)?bing\.com\/(images\/|videos\/|news\/|shop\/)?search|search\.brave\.com\/(search|images|videos|news))(?=[?#]|$)|^https:\/\/(html\.|lite\.)?duckduckgo\.com\/(html\/?|lite\/?)?\?(.*&)?q=/;

// Reflect the active tab in the (unfocused) address bar.
export function sync() {
  if (!box) return;
  const tab = active();
  const url = tab?.url || '';
  const focused = typing();
  if (!focused) input.value = isNewTab(url) ? '' : prettyUrl(url);
  const parts = displayParts(url);
  display.innerHTML = parts && !focused ? `<span class="scheme">${esc(parts.scheme)}</span><span class="host">${esc(parts.host)}</span><span class="rest">${esc(parts.rest)}</span>` : '';
  box.classList.toggle('show-display', !!parts && !focused);

  let kind = 'search';
  if (isInternal(url) && !isNewTab(url)) kind = 'internal';
  else if (/^https:/i.test(url)) kind = 'secure';
  else if (/^http:/i.test(url)) kind = 'insecure';
  box.dataset.kind = kind;
  siteBtn.innerHTML =
    kind === 'secure' ? icon('lock', 14) : kind === 'insecure' ? `${icon('warn', 14)}<span>${t('Không bảo mật')}</span>` : kind === 'internal' ? icon('sakura', 15) : icon('search', 15);
  siteBtn.title = kind === 'secure' ? t('Kết nối an toàn') : kind === 'insecure' ? t('Kết nối không an toàn') : 'TyranWeb';

  const z = tab?.zoom || 1;
  zoomBadge.hidden = Math.abs(z - 1) < 0.001;
  zoomBadge.textContent = `${Math.round(z * 100)}%`;

  const pics = /^https?:/i.test(url) ? tab?.manga || 0 : 0;
  mangaChip.hidden = pics < 4;
  if (pics >= 4) mangaChip.innerHTML = `${icon('download', 13)}<span>${esc(t('{0} ảnh', pics))}</span>`;

  const region = S.settings.general.searchRegion || '';
  regionChip.hidden = !RESULTS.test(url);
  regionChip.innerHTML = icon('mapPin', 13) + (region ? `<span>${esc(region.toUpperCase())}</span>` : '');
  regionChip.title = region ? t('Kết quả tìm kiếm ở {0}', regionName(region)) : t('Kết quả tìm kiếm ở');

  const marked = !!S.bookmarks.items.find((b) => b.url === url);
  starBtn.innerHTML = icon('star', 16, marked ? 'filled' : '');
  starBtn.classList.toggle('on', marked);
  starBtn.hidden = !/^https?:/i.test(url);

  feedBtn.hidden = !(tab?.feeds?.length && /^https?:/i.test(url));
  feedBtn.classList.toggle('on', pageFollowed(tab));

  askReader(tab);
  rdBtn.hidden = !(tab?.reader || (tab?.readerAble && /^https?:/i.test(url)));
  rdBtn.classList.toggle('on', !!tab?.reader);
  rdBtn.classList.toggle('busy', !!tab?.readerBusy);
  const rdKey = S.shortcuts?.['page.reader']?.keys?.[0];
  rdBtn.title = rdKey ? `${t('Chế độ đọc')} (${rdKey})` : t('Chế độ đọc');

  const tr = tab?.translate;
  trBtn.hidden = !offered(tab);
  trBtn.classList.toggle('on', !!tr?.on);
  trBtn.classList.toggle('busy', !!(tr?.on && tr.busy && !tr.error));
  trBtn.title = t('Dịch trang');

  const sh = shieldState(tab);
  shieldBtn.hidden = !/^https?:/i.test(url);
  shieldBtn.classList.toggle('off', !sh.on);
  shieldBtn.innerHTML = icon(sh.on ? 'shieldCheck' : 'shield', 16) + (sh.on && sh.blocked ? `<span class="badge">${sh.blocked > 99 ? '99+' : sh.blocked}</span>` : '');
  shieldBtn.title = sh.on ? t('Đã chặn {0} quảng cáo / trình theo dõi trên trang này', sh.blocked) : t('Chặn quảng cáo đang tắt');
  const vpn = vpnState();
  vpnBtn.classList.toggle('on', vpn.on);
  vpnBtn.classList.toggle('asked', vpn.asked && !vpn.on);
}

// ---------------------------------------------------------------- suggestions
function searchUrl() {
  return searchUrlFor(S.settings, S.engines);
}

function engineName() {
  const g = S.settings.general;
  return g.searchEngine === 'custom' ? t('công cụ tùy chỉnh') : (S.engines[g.searchEngine] || S.engines.google).name;
}

const norm = (u) => u.replace(/^https?:\/\/(www\.)?/i, '').replace(/\/$/, '');
// (open tabs and bookmarks match as the history does: every word typed, in any order, with or
// without Vietnamese marks)
const fold = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd');
const decoded = (u) => {
  try {
    return decodeURI(u);
  } catch {
    return u;
  }
};
const matchAll = (words, title, url) => {
  const s = fold(`${title || ''} ${decoded(url || '')}`);
  return words.every((w) => s.includes(w));
};

async function update(allowInline) {
  const text = typed.trim();
  if (!text) {
    closeDropdown();
    return;
  }
  const id = ++queryId;
  const q = text.toLowerCase();
  const list = [];
  const seen = new Set();
  const push = (it) => {
    const key = it.url || it.query;
    if (seen.has(key)) return;
    seen.add(key);
    list.push(it);
  };

  const target = resolveInput(text, searchUrl());
  const isSearch = target.startsWith(searchUrl().split('%s')[0]) && !/^https?:\/\//i.test(text);
  push(isSearch ? { type: 'search', query: text, url: target } : { type: 'go', url: target });

  const words = text.split(/\s+/).filter(Boolean).map(fold);
  for (const t of T.list) {
    if (t.id === T.activeId || isNewTab(t.url)) continue;
    if (matchAll(words, t.title, t.url)) push({ type: 'tab', url: t.url, title: t.title, favicon: t.favicon, tabId: t.id });
    if (list.length > 3) break;
  }
  for (const b of S.bookmarks.items) {
    if (matchAll(words, b.title, b.url)) push({ type: 'bookmark', url: b.url, title: b.title, favicon: b.favicon });
    if (list.length > 5) break;
  }
  render(list);

  const hist = S.private || active()?.incognito ? [] : await api.invoke('history:suggest', text).catch(() => []);
  if (id !== queryId || !typing()) return;
  for (const v of hist) push({ type: 'history', url: v.url, title: v.title, favicon: v.favicon });

  // inline completion with the best matching host (not once a space is typed, even a trailing one:
  // it would replace the space and keep landing back on the same link)
  if (allowInline && !/\s/.test(typed) && input.selectionStart === input.value.length) {
    const cand = list.find((it) => it.url && norm(it.url).toLowerCase().startsWith(q) && it.type !== 'go' && it.type !== 'search');
    if (cand) {
      const full = norm(cand.url);
      const host = full.split('/')[0];
      const completion = host.toLowerCase().startsWith(q) ? host : full;
      if (completion.length > text.length) {
        input.value = text + completion.slice(text.length);
        input.setSelectionRange(text.length, input.value.length);
        list[0] = { type: 'go', url: 'https://' + completion + (completion === host ? '/' : ''), inline: true };
        // (the page completed to is not listed a second time below it)
        const same = (u) => norm(u || '').toLowerCase() === completion.toLowerCase();
        for (let i = list.length - 1; i > 0; i--) if (list[i].url && same(list[i].url)) list.splice(i, 1);
      }
    }
  }
  render(list.slice(0, 8));

  // the search engine's, once typing pauses (not a request per key)
  if (S.private || active()?.incognito) return;
  await new Promise((ok) => setTimeout(ok, 150));
  if (id !== queryId) return;
  const remote = await api.invoke('suggest', text).catch(() => []);
  if (id !== queryId || !typing()) return;
  for (const s of remote) if (s.toLowerCase() !== q) push({ type: 'search', query: s, url: searchUrl().replace('%s', encodeURIComponent(s)) });
  render(list.slice(0, 10));
}

const TYPE_ICON = { search: 'search', go: 'globe', tab: 'tabs', bookmark: 'star', history: 'history' };

function render(list) {
  items = list;
  sel = Math.min(sel, list.length - 1);
  if (sel < 0) sel = 0;
  if (!dropdown) {
    dropdown = h('div', { class: 'omni-dropdown' });
    dropdown.addEventListener('mousedown', (e) => e.preventDefault());
    dropdown.addEventListener('click', (e) => {
      const row = e.target.closest('.omni-item');
      if (row) choose(items[Number(row.dataset.i)], e.ctrlKey || e.button === 1);
    });
    $('#layer').append(dropdown);
  }
  const r = box.getBoundingClientRect();
  dropdown.style.left = `${r.left}px`;
  dropdown.style.width = `${r.width}px`;
  const below = r.bottom + 6;
  if (below + 380 > window.innerHeight && r.top > 380) {
    dropdown.style.top = '';
    dropdown.style.bottom = `${window.innerHeight - r.top + 6}px`;
  } else {
    dropdown.style.bottom = '';
    dropdown.style.top = `${below}px`;
  }
  dropdown.innerHTML = list
    .map((it, i) => {
      let main;
      let sub = '';
      let lead;
      if (it.type === 'search') {
        main = `<b>${esc(it.query)}</b>`;
        sub = t('Tìm với {0}', esc(engineName()));
        lead = icon('search', 16);
      } else if (it.type === 'go') {
        main = esc(prettyUrl(it.url));
        sub = t('Mở trang');
        lead = icon('globe', 16);
      } else {
        main = esc(it.title || it.url);
        sub = esc(prettyUrl(it.url));
        lead = faviconHtml(it.favicon, it.title, it.url);
      }
      const badge = it.type === 'tab' ? t('<span class="omni-badge">Chuyển tới tab</span>') : it.type === 'bookmark' || it.type === 'history' ? `<span class="omni-type">${icon(TYPE_ICON[it.type], 13)}</span>` : '';
      return `<div class="omni-item${i === sel ? ' sel' : ''}" data-i="${i}"><span class="omni-lead">${lead}</span><span class="omni-text"><span class="omni-main">${main}</span><span class="omni-sub">${sub}</span></span>${badge}</div>`;
    })
    .join('');
}

function closeDropdown() {
  dropdown?.remove();
  dropdown = null;
  items = [];
  sel = 0;
  queryId++;
}

function choose(it, newTab = false) {
  if (!it) return;
  closeDropdown();
  if (it.type === 'tab' && it.tabId) {
    activate(it.tabId);
    return;
  }
  open(it.url, newTab);
}

export function open(url, newTab = false) {
  const t = active();
  if (newTab || !t) createTab({ url });
  else {
    navigate(t.id, url);
    t.webview?.focus();
  }
  input.blur();
}

function onKey(e) {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    if (!items.length) return;
    e.preventDefault();
    sel = (sel + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    const it = items[sel];
    if (it && (it.type === 'go' || it.type === 'search')) input.value = it.query || prettyUrl(it.url);
    else if (it) input.value = prettyUrl(it.url);
    render(items);
  } else if (e.key === 'Enter') {
    e.preventDefault();
    const newTab = e.altKey || e.ctrlKey;
    if (items.length && sel > 0) return choose(items[sel], newTab);
    if (items[0]?.inline && input.value) {
      const url = resolveInput(input.value, searchUrl());
      closeDropdown();
      return open(url, newTab);
    }
    const url = resolveInput(input.value, searchUrl());
    closeDropdown();
    if (url) open(url, newTab);
  } else if (e.key === 'Escape') {
    if (dropdown) {
      e.preventDefault();
      closeDropdown();
      return;
    }
    input.blur();
    active()?.webview?.focus();
  }
}

export const omniboxHost = () => box;

on('settings', () => sync());

// keep the dropdown aligned when the window resizes
window.addEventListener(
  'resize',
  debounce(() => dropdown && render(items), 60)
);
