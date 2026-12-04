// Tabs: one <webview> per tab, inside a "pane". Handles sleeping tabs, split view,
// drag-to-reorder, closed-tab history and session saving.
import { api, h, $, on, emit, debounce, NEWTAB, isInternal, isNewTab, hostOf, faviconHtml, clamp } from './util.js';
import { S } from './state.js';
import { icon } from 'tyran://shared/icons.js';
import { t } from 'tyran://shared/i18n.js';

const ZOOM_STEPS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5];
let seq = 0;
// A tab's key: the same while the tab lives on (asleep, in another window, closed and reopened,
// restored at the next start), written with each page it opens (Lịch sử → Theo tab)
const KEY = /^[\w-]{6,40}$/;
const newKey = () => 'k' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

export const T = {
  list: [],
  activeId: null,
  split: null, // { a, b, ratio }
  closed: [],
  strip: null,
};

export const byId = (id) => T.list.find((t) => t.id === id);
export const active = () => byId(T.activeId);
export const byWc = (wcId) => T.list.find((t) => t.wcId === wcId);
export const indexOf = (id) => T.list.findIndex((t) => t.id === id);

// an incognito tab (or any tab of an incognito window) browses in the private session, which keeps
// nothing: no history, no session, no saved zoom or permissions
function partition(tab) {
  return tab.incognito ? 'tyran-private' : S.partition || 'persist:tyran';
}
export const hasIncognito = () => S.private || T.list.some((t) => t.incognito);

// ---------------------------------------------------------------- creation
export function createTab({ url = NEWTAB, background = false, index, pinned = false, title, favicon, sleeping = false, openerId, incognito = false, history = null, key } = {}) {
  // (a key already used by a tab of this window: this one is another tab)
  if (!KEY.test(key || '') || T.list.some((x) => x.key === key)) key = newKey();
  const tab = {
    key,
    // (a page opened from an incognito tab is incognito too)
    incognito: !!(S.private || incognito || (openerId && byId(openerId)?.incognito)),
    id: `t${++seq}`,
    url,
    title: title || (isNewTab(url) ? t('Tab mới') : url),
    favicon: favicon || '',
    loading: false,
    canBack: false,
    canFwd: false,
    pinned,
    muted: false,
    audible: false,
    sleeping: true,
    ready: false,
    wcId: null,
    zoom: 1,
    blocked: 0,
    error: null,
    lastActive: Date.now(),
    openerId,
    history: null, // (its back/forward list while it has no page: asleep, or not yet woken)
    historyToken: null,
  };
  if (history) keepHistory(tab, history);
  if (index === undefined) index = T.list.length; // (a new tab always goes last, by the + button)
  if (!pinned) index = Math.max(index, T.list.filter((t) => t.pinned).length);
  T.list.splice(index, 0, tab);
  if (!sleeping) mount(tab);
  renderStrip();
  if (!background) activate(tab.id);
  saveSession();
  emit('tabs:changed');
  return tab;
}

function mount(tab) {
  if (tab.pane) return;
  tab.sleeping = false;
  tab.ready = false;
  const wv = document.createElement('webview');
  wv.setAttribute('partition', partition(tab));
  wv.setAttribute('allowpopups', '');
  wv.setAttribute('webpreferences', 'contextIsolation=yes, sandbox=yes');
  // (a tab with a history kept opens on it, back and forward included: main/tabhistory.js)
  const url = tab.url || NEWTAB;
  wv.setAttribute('src', tab.historyToken ? `about:blank#tyran-history=${tab.historyToken}|${encodeURIComponent(url)}` : url);
  tab.historyToken = null;
  const pane = h('div', { class: 'pane', dataset: { id: tab.id } }, wv);
  pane.classList.toggle('internal', isInternal(tab.url));
  tab.pane = pane;
  tab.webview = wv;
  wire(tab, wv);
  $('#views').append(pane);
}

async function unmount(tab) {
  if (!tab.pane) return;
  const history = await snapshot(tab);
  // (shown, closed or already asleep meanwhile)
  if (!tab.pane || !byId(tab.id) || tab.id === T.activeId || inVisibleSplit(tab)) return;
  if (history) keepHistory(tab, history);
  tab.pane.remove();
  tab.pane = null;
  tab.webview = null;
  tab.ready = false;
  tab.wcId = null;
  tab.sleeping = true;
  tab.loading = false;
  tab.audible = false;
  renderTab(tab);
}

// ---------------------------------------------------------------- back/forward lists
let stashSeq = 0;
const stashBase = Math.random().toString(36).slice(2, 10);

// the tab keeps `history` until it has a page again, which is then opened on it
function keepHistory(tab, history) {
  tab.history = history;
  tab.historyToken = `${stashBase}-${++stashSeq}`;
  api.invoke('tabs:stash', tab.historyToken, history).catch(() => {});
}

// a tab as another window is given it (its back/forward list read from its page there, or the one it keeps)
export function tabPayload(tab) {
  return { url: tab.url, title: tab.title, favicon: tab.favicon, pinned: tab.pinned, key: tab.key, wcId: tab.ready ? tab.wcId : null, history: tab.ready ? null : tab.history };
}

// its back/forward list as the page has it now (or the one it keeps while it has none)
function snapshot(tab) {
  if (!tab.ready || !tab.wcId) return Promise.resolve(tab.history);
  const late = new Promise((ok) => setTimeout(() => ok(null), 1500));
  return Promise.race([api.invoke('tabs:history', tab.wcId).catch(() => null), late]);
}

// ---------------------------------------------------------------- webview events
function wire(tab, wv) {
  // a page opened goes into the history; an incognito tab's only into its own, encrypted, when that
  // is switched on (Settings → Ẩn danh, main/privhistory.js)
  const record = (kind, entry) => {
    entry = kind === 'add' ? { ...entry, tab: tab.key } : entry;
    if (!tab.incognito) api.invoke(`history:${kind}`, entry);
    else if (S.settings?.privacy?.privateHistory) api.invoke(`privhistory:${kind}`, entry).catch(() => {});
  };
  const update = () => {
    renderTab(tab);
    if (tab.id === T.activeId || inVisibleSplit(tab)) emit('tab:update', tab);
    emit('tabs:changed'); // (any tab, e.g. one in the background leaving the new tab page)
  };

  wv.addEventListener('dom-ready', () => {
    if (!tab.ready) {
      tab.ready = true;
      tab.history = null; // (its page has it now)
      tab.wcId = wv.getWebContentsId();
      if (tab.muted) wv.setAudioMuted(true);
    }
    applyZoom(tab);
    syncNav(tab);
    update();
  });

  wv.addEventListener('did-start-loading', () => {
    tab.loading = true;
    tab.error = null;
    tab.pane?.querySelector('.pane-overlay')?.remove();
    update();
  });

  wv.addEventListener('did-stop-loading', () => {
    tab.loading = false;
    syncNav(tab);
    update();
  });

  wv.addEventListener('did-navigate', (e) => {
    // (the icon is the site's it came from: tab.url is already the new address when navigate() opened it)
    if (hostOf(e.url) !== (tab.faviconOf ?? hostOf(tab.url)) || isInternal(e.url)) tab.favicon = '';
    tab.url = e.url;
    tab.blocked = 0;
    tab.pane?.classList.toggle('internal', isInternal(e.url));
    syncNav(tab);
    applyZoom(tab);
    record('add', { url: e.url, favicon: tab.favicon });
    update();
    saveSession();
  });

  wv.addEventListener('did-navigate-in-page', (e) => {
    if (!e.isMainFrame) return;
    tab.url = e.url;
    syncNav(tab);
    record('add', { url: e.url, title: tab.title });
    update();
    saveSession();
  });

  wv.addEventListener('page-title-updated', (e) => {
    tab.title = e.title || tab.url;
    record('update', { url: tab.url, title: tab.title });
    update();
    saveSession();
  });

  wv.addEventListener('page-favicon-updated', (e) => {
    const icon = (e.favicons || []).find((f) => /^(https?:|data:image\/)/.test(f));
    if (!icon || isInternal(tab.url)) return;
    tab.favicon = icon;
    tab.faviconOf = hostOf(tab.url);
    record('update', { url: tab.url, favicon: icon });
    update();
    saveSession();
  });

  wv.addEventListener('did-fail-load', (e) => {
    if (!e.isMainFrame || e.errorCode === -3) return;
    tab.loading = false;
    tab.error = { code: e.errorCode, desc: e.errorDescription, url: e.validatedURL };
    tab.url = e.validatedURL || tab.url;
    tab.title = hostOf(tab.url) || tab.url;
    tab.favicon = '';
    showError(tab);
    update();
  });

  wv.addEventListener('render-process-gone', () => {
    tab.loading = false;
    tab.error = { code: 'crash', desc: t('Trang đã bị dừng đột ngột'), url: tab.url };
    showError(tab);
    update();
  });

  wv.addEventListener('update-target-url', (e) => emit('status', { tab, url: e.url }));
  wv.addEventListener('found-in-page', (e) => emit('find:result', { tab, result: e.result }));
  wv.addEventListener('enter-html-full-screen', () => emit('html-fullscreen', true));
  wv.addEventListener('leave-html-full-screen', () => emit('html-fullscreen', false));
  // muted videos also "play media": ask Chromium whether sound is actually coming out
  const checkAudible = () => {
    for (const ms of [400, 1500]) {
      setTimeout(() => {
        if (!tab.ready || !tab.webview) return;
        const audible = tab.webview.isCurrentlyAudible();
        if (audible !== tab.audible) {
          tab.audible = audible;
          update();
        }
      }, ms);
    }
  };
  wv.addEventListener('media-started-playing', checkAudible);
  wv.addEventListener('media-paused', checkAudible);
  wv.addEventListener('context-menu', (e) => emit('context-menu', { tab, params: e.params }));
  wv.addEventListener('close', () => closeTab(tab.id));
  wv.addEventListener('focus', () => {
    if (T.split && inVisibleSplit(tab) && T.activeId !== tab.id) activate(tab.id, { focus: false });
  });
  wv.addEventListener('ipc-message', (e) => {
    if (e.channel === 'tyran:shortcut') emit('command', { id: e.args[0], tab });
    if (e.channel === 'tyran:host') emit('host-message', { tab, ...e.args[0] });
  });
}

function syncNav(tab) {
  const wv = tab.webview;
  if (!wv || !tab.ready) return;
  try {
    tab.canBack = wv.canGoBack();
    tab.canFwd = wv.canGoForward();
  } catch {
    /* not attached yet */
  }
}

// ---------------------------------------------------------------- error overlay
const KAOMOJI = ['(´・ω・`)', '(・_・;)', '(；一_一)', '(╥﹏╥)', '(⊙_⊙)？', '¯\\_(ツ)_/¯'];
function errorText(err) {
  const c = err.code;
  if (c === 'crash') return [t('Trang bị crash rồi'), t('Tiến trình hiển thị trang đã dừng. Thử tải lại nhé.')];
  if (c === -105 || c === -137) return [t('Không tìm thấy trang'), t('Không phân giải được tên miền. Kiểm tra lại địa chỉ hoặc kết nối mạng.')];
  if (c === -106) return [t('Bạn đang ngoại tuyến'), t('Hãy kiểm tra kết nối Internet rồi thử lại.')];
  if (c === -102 || c === -7 || c === -118) return [t('Không kết nối được'), t('Máy chủ không phản hồi hoặc từ chối kết nối.')];
  if (c <= -200 && c > -300) return [t('Kết nối không an toàn'), t('Chứng chỉ bảo mật của trang này không hợp lệ, TyranWeb đã chặn để bảo vệ bạn.')];
  if (c === -20 || c === -21) return [t('Trang bị chặn'), t('Trang này đã bị chặn.')];
  return [t('Không tải được trang'), err.desc || t('Đã xảy ra lỗi khi tải trang.')];
}

function showError(tab) {
  if (!tab.pane || !tab.error) return;
  tab.pane.querySelector('.pane-overlay')?.remove();
  const [title, desc] = errorText(tab.error);
  const face = KAOMOJI[Math.abs(String(tab.error.code).length + (tab.error.url || '').length) % KAOMOJI.length];
  const box = h(
    'div',
    { class: 'pane-overlay' },
    h(
      'div',
      { class: 'error-card' },
      h('div', { class: 'error-face', text: face }),
      h('h2', { text: title }),
      h('p', { class: 'muted', text: desc }),
      h('code', { class: 'error-url', text: `${tab.error.url || ''}  ·  ${tab.error.code}` }),
      h(
        'div',
        { class: 'error-actions' },
        h('button', { class: 'btn primary', html: t('{0} Thử lại', icon('reload', 15)), onclick: () => reload(tab.id) }),
        tab.canBack ? h('button', { class: 'btn', html: t('{0} Quay lại', icon('back', 15)), onclick: () => goBack(tab.id) }) : null
      )
    )
  );
  tab.pane.append(box);
  // HTTPS-only asked for this page over https:// in vain: it can still be opened over http://
  const url = tab.error.url;
  api.invoke('privacy:httpUrl', url).then((http) => {
    if (!http || !box.isConnected) return;
    const open = h('button', { class: 'btn', html: t('{0} Mở bằng HTTP (không an toàn)', icon('warn', 15)) });
    open.addEventListener('click', async () => {
      await api.invoke('privacy:allowHttp', url);
      navigate(tab.id, http);
    });
    box.querySelector('.error-actions').append(open);
  }, () => {});
}

// ---------------------------------------------------------------- activation & visibility
export function inVisibleSplit(tab) {
  const s = T.split;
  return !!s && (s.a === tab.id || s.b === tab.id) && (T.activeId === s.a || T.activeId === s.b);
}

export function activate(id, { focus = true } = {}) {
  const tab = byId(id);
  if (!tab) return;
  const prev = active();
  if (prev && prev !== tab) prev.lastActive = Date.now();
  T.activeId = id;
  tab.lastActive = Date.now();
  if (tab.sleeping) mount(tab);
  layoutPanes();
  renderStrip();
  revealActive();
  document.documentElement.classList.toggle('incognito-tab', !!tab.incognito && !S.private);
  emit('active', tab);
  if (focus) focusTab(tab);
  saveSession();
  // (Lịch sử → Ẩn danh, opened with its PIN, locks once its tab is out of sight)
  if (prev && prev !== tab && !inVisibleSplit(prev) && /^tyran:\/\/history/.test(prev.url || '') && prev.webview) {
    try {
      api.invoke('privhistory:hidden', prev.webview.getWebContentsId()).catch(() => {});
    } catch {
      /* (not loaded yet) */
    }
  }
}

export function focusTab(tab = active()) {
  if (!tab) return;
  if (isNewTab(tab.url)) emit('focus-omnibox');
  else requestAnimationFrame(() => tab.webview?.focus());
}

export function layoutPanes() {
  const views = $('#views');
  const s = T.split;
  const splitOn = s && (T.activeId === s.a || T.activeId === s.b) && byId(s.a) && byId(s.b);
  views.classList.toggle('split', !!splitOn);
  for (const t of T.list) {
    if (!t.pane) continue;
    const visible = t.id === T.activeId || (splitOn && (t.id === s.a || t.id === s.b));
    t.pane.classList.toggle('visible', !!visible);
    t.pane.classList.toggle('focused', !!splitOn && t.id === T.activeId);
    t.pane.style.order = '';
    t.pane.style.flexBasis = '';
  }
  if (splitOn) {
    const [left, right] = indexOf(s.a) < indexOf(s.b) ? [byId(s.a), byId(s.b)] : [byId(s.b), byId(s.a)];
    for (const t of [left, right]) if (t.sleeping) mount(t);
    left.pane.style.order = '1';
    right.pane.style.order = '3';
    left.pane.style.flexBasis = `${s.ratio * 100}%`;
    right.pane.style.flexBasis = `${(1 - s.ratio) * 100}%`;
    let divider = $('#split-divider');
    if (!divider) {
      divider = h('div', { id: 'split-divider' });
      divider.addEventListener('pointerdown', startSplitDrag);
      views.append(divider);
    }
    divider.style.order = '2';
  } else {
    $('#split-divider')?.remove();
  }
}

function startSplitDrag(e) {
  const views = $('#views');
  const rect = views.getBoundingClientRect();
  views.classList.add('resizing');
  const move = (ev) => {
    T.split.ratio = clamp((ev.clientX - rect.left) / rect.width, 0.2, 0.8);
    layoutPanes();
  };
  const up = () => {
    views.classList.remove('resizing');
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
}

export function toggleSplit() {
  const cur = active();
  if (!cur) return;
  if (T.split && (T.split.a === cur.id || T.split.b === cur.id)) {
    T.split = null;
    layoutPanes();
    renderStrip();
    return;
  }
  let partner = T.list[indexOf(cur.id) + 1] || T.list[indexOf(cur.id) - 1];
  if (!partner) partner = createTab({ url: NEWTAB, background: true });
  T.split = { a: cur.id, b: partner.id, ratio: 0.5 };
  activate(cur.id);
}

export function splitWith(id) {
  const cur = active();
  if (!cur || cur.id === id) return;
  T.split = { a: cur.id, b: id, ratio: 0.5 };
  activate(cur.id);
}

// ---------------------------------------------------------------- closing
// (moved: the tab went to another window, so it is not a closed tab; the window's last one going
// there closes the window instead of leaving a new tab)
export function closeTab(id, { force = false, moved = false } = {}) {
  const i = indexOf(id);
  if (i < 0) return;
  const tab = T.list[i];
  if (tab.pinned && !force && T.list.length > 1 && id !== T.activeId) return;
  const kept = !moved && !isNewTab(tab.url) && { id: `c${Date.now().toString(36)}${stashBase}${++seq}`, key: tab.key, url: tab.url, title: tab.title, favicon: tab.favicon, index: i, pinned: tab.pinned, incognito: tab.incognito, history: null };
  if (kept) {
    T.closed.push(kept);
    T.closed.splice(0, Math.max(0, T.closed.length - 25));
  }
  if (T.split && (T.split.a === id || T.split.b === id)) T.split = null;
  // its page goes out of sight and quiet at once, and away once its back/forward list is read
  const pane = tab.pane;
  if (pane) {
    pane.classList.remove('visible', 'focused');
    try {
      if (tab.ready) tab.webview.setAudioMuted(true);
    } catch {
      /* not attached */
    }
  }
  snapshot(tab).then((history) => {
    pane?.remove();
    if (!kept) return;
    kept.history = history;
    // (kept after a restart too; an incognito tab never)
    if (!kept.incognito) api.invoke('closed:add', kept).catch(() => {});
  });
  T.list.splice(i, 1);
  emit('tab:closed', tab);
  emit('tabs:changed');
  // closing the last tab keeps the window (and the app) open on a fresh new tab
  if (!T.list.length) {
    if (moved) return void api.invoke('win:action', 'closeMoved');
    createTab();
    return;
  }
  if (T.activeId === id) {
    const opener = tab.openerId && byId(tab.openerId);
    const next = T.list[i] && T.list[i].openerId === tab.openerId && tab.openerId ? T.list[i] : opener || T.list[Math.min(i, T.list.length - 1)];
    activate(next.id);
  } else {
    layoutPanes();
    renderStrip();
  }
  saveSession();
}

export function closeOthers(id) {
  for (const t of [...T.list]) if (t.id !== id && !t.pinned) closeTab(t.id, { force: true });
}

export function closeRight(id) {
  const i = indexOf(id);
  for (const t of T.list.slice(i + 1)) if (!t.pinned) closeTab(t.id, { force: true });
}

export function reopenClosed() {
  const c = T.closed.pop();
  if (!c) return null;
  if (!c.incognito) api.invoke('closed:remove', c.id).catch(() => {});
  return createTab({ url: c.url, title: c.title, favicon: c.favicon, index: Math.min(c.index, T.list.length), pinned: c.pinned, incognito: c.incognito, history: c.history, key: c.key });
}

// ---------------------------------------------------------------- tab ops
export function navigate(id, url) {
  const tab = byId(id);
  if (!tab) return;
  tab.url = url;
  tab.error = null;
  if (tab.sleeping) {
    mount(tab);
    layoutPanes();
  } else {
    tab.webview.loadURL(url).catch(() => {});
  }
  renderTab(tab);
  emit('tab:update', tab);
}

const ready = (id) => {
  const t = byId(id);
  return t && t.ready && t.webview ? t : null;
};

export function goBack(id = T.activeId) {
  const t = ready(id);
  if (t?.webview.canGoBack()) t.webview.goBack();
}
export function goForward(id = T.activeId) {
  const t = ready(id);
  if (t?.webview.canGoForward()) t.webview.goForward();
}
export function reload(id = T.activeId, hard = false) {
  const t = byId(id);
  if (!t) return;
  if (t.sleeping) return activate(id);
  if (!t.ready) return;
  t.error = null;
  t.pane?.querySelector('.pane-overlay')?.remove();
  hard ? t.webview.reloadIgnoringCache() : t.webview.reload();
}
export function stop(id = T.activeId) {
  ready(id)?.webview.stop();
}

// (with its back/forward list, as in Chrome)
export async function duplicate(id = T.activeId) {
  const t = byId(id);
  if (!t) return;
  const history = await snapshot(t);
  createTab({ url: t.url, title: t.title, favicon: t.favicon, index: indexOf(id) + 1, incognito: t.incognito, history });
}

export function togglePin(id = T.activeId) {
  const t = byId(id);
  if (!t) return;
  t.pinned = !t.pinned;
  T.list.splice(indexOf(id), 1);
  // pinned tabs live at the front: pinning appends to that group, unpinning lands right after it
  T.list.splice(T.list.filter((x) => x.pinned).length, 0, t);
  renderStrip();
  saveSession();
}

export function toggleMute(id = T.activeId) {
  const t = byId(id);
  if (!t) return;
  t.muted = !t.muted;
  if (t.ready) t.webview.setAudioMuted(t.muted);
  renderTab(t);
  emit('tab:update', t);
}

export function sleepTab(id) {
  const t = byId(id);
  if (!t || t.id === T.activeId || inVisibleSplit(t)) return;
  unmount(t);
}

export function moveTab(id, toIndex) {
  const from = indexOf(id);
  if (from < 0) return;
  const [t] = T.list.splice(from, 1);
  const pinnedCount = T.list.filter((x) => x.pinned).length;
  toIndex = t.pinned ? clamp(toIndex, 0, pinnedCount) : clamp(toIndex, pinnedCount, T.list.length);
  T.list.splice(toIndex, 0, t);
  renderStrip();
  layoutPanes();
  saveSession();
}

// ---------------------------------------------------------------- zoom
function zoomKey(tab) {
  return isInternal(tab.url) ? null : hostOf(tab.url);
}

function applyZoom(tab) {
  if (!tab.ready) return;
  const key = zoomKey(tab);
  const f = (key && S.settings.zoom[key]) || 1;
  tab.zoom = f;
  try {
    tab.webview.setZoomFactor(f);
  } catch {
    /* ignore */
  }
}

export function zoom(dir, id = T.activeId) {
  const t = ready(id);
  if (!t) return;
  let f = t.zoom || 1;
  if (dir === 0) f = 1;
  else {
    const i = ZOOM_STEPS.findIndex((z) => z >= f - 0.001);
    const next = dir > 0 ? ZOOM_STEPS[Math.min(ZOOM_STEPS.length - 1, ZOOM_STEPS[i] > f + 0.001 ? i : i + 1)] : ZOOM_STEPS[Math.max(0, i - 1)];
    f = next;
  }
  t.zoom = f;
  t.webview.setZoomFactor(f);
  const key = zoomKey(t);
  if (key && !t.incognito) {
    S.settings.zoom[key] = f;
    api.invoke('settings:set', { zoom: { [key]: f } });
  }
  // keep other tabs on the same site in sync
  for (const o of T.list) if (o !== t && o.ready && zoomKey(o) === key) applyZoom(o);
  emit('tab:update', t);
  emit('zoom', t);
}

// ---------------------------------------------------------------- sleeping tabs
// (Settings → Chung → Cho tab ngủ sau; never the tab shown, a pinned one, or one playing sound)
setInterval(() => {
  const mins = S.settings?.general.tabSleepMinutes || 0;
  if (!mins) return;
  const limit = Date.now() - mins * 60000;
  for (const t of T.list) {
    if (t.sleeping || t.pinned || t.id === T.activeId || inVisibleSplit(t) || t.audible || t.lastActive > limit) continue;
    if (isNewTab(t.url)) continue;
    unmount(t);
  }
}, 60000);

// ---------------------------------------------------------------- session
export const saveSession = debounce(() => {
  if (S.private) return;
  const kept = T.list.filter((t) => !t.incognito); // (incognito tabs are never restored)
  // (an open tab's back/forward list is read from its page, a sleeping one sends the one it keeps)
  const tabs = kept.map((t) => ({ url: t.url, title: t.title, favicon: t.favicon, pinned: t.pinned, key: t.key, wcId: t.ready ? t.wcId : null, history: t.ready ? null : t.history }));
  if (tabs.length) api.invoke('session:update', tabs, Math.max(0, kept.indexOf(active())));
}, 600);

// ---------------------------------------------------------------- tab strip
export function mountStrip(container) {
  if (!T.strip) {
    T.strip = h('div', { id: 'tabstrip' }, h('div', { class: 'tabs-scroll' }), h('button', { class: 'icon-btn newtab-btn', title: t('Tab mới (Ctrl+T) · chuột phải: tab ẩn danh'), html: icon('plus', 17), onclick: () => createTab(), oncontextmenu: (e) => (e.preventDefault(), emit('newtab-menu', { x: e.clientX, y: e.clientY })) }));
    wireStrip(T.strip);
  }
  container.append(T.strip);
  renderStrip();
}

export function renderStrip() {
  if (!T.strip) return;
  const scroll = T.strip.querySelector('.tabs-scroll');
  const seen = new Set();
  let prev = null;
  for (const t of T.list) {
    let el = scroll.querySelector(`.tab[data-id="${t.id}"]`);
    if (!el) el = buildTab(t);
    renderTab(t, el);
    const want = prev ? prev.nextSibling : scroll.firstChild;
    if (want !== el) scroll.insertBefore(el, want);
    prev = el;
    seen.add(t.id);
  }
  for (const el of [...scroll.children]) if (!seen.has(el.dataset.id)) el.remove();
  // very many tabs: icons only (like Chrome)
  const unpinned = T.list.filter((t) => !t.pinned).length;
  const room = T.strip.getBoundingClientRect().width - T.list.filter((t) => t.pinned).length * 45 - 40;
  T.strip.classList.toggle('narrow', unpinned > 0 && room / unpinned < 84);
}

function revealActive() {
  T.strip?.querySelector('.tab.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

function buildTab(tab) {
  const el = h(
    'div',
    { class: 'tab', dataset: { id: tab.id }, draggable: 'false', role: 'tab' },
    h('span', { class: 'tab-icon' }),
    h('span', { class: 'tab-incog', title: t('Tab ẩn danh'), html: icon('incognito', 13) }),
    h('span', { class: 'tab-title' }),
    h('button', { class: 'tab-audio', tabindex: '-1' }),
    h('button', { class: 'tab-close', tabindex: '-1', title: t('Đóng tab (Ctrl+W)'), html: icon('x', 13) })
  );
  return el;
}

export function renderTab(tab, el = T.strip?.querySelector(`.tab[data-id="${tab.id}"]`)) {
  if (!el) return;
  const s = T.split;
  const inSplit = s && (s.a === tab.id || s.b === tab.id);
  el.classList.toggle('active', tab.id === T.activeId);
  el.classList.toggle('pinned', !!tab.pinned);
  el.classList.toggle('incognito', !!tab.incognito && !S.private);
  el.classList.toggle('sleeping', !!tab.sleeping);
  el.classList.toggle('loading', !!tab.loading);
  el.classList.toggle('in-split', !!inSplit);
  el.classList.toggle('split-visible', !!inSplit && inVisibleSplit(tab));
  el.title = `${tab.title}\n${tab.url}${tab.sleeping ? t('\n(đang ngủ — bấm để đánh thức)') : ''}`;
  const iconBox = el.querySelector('.tab-icon');
  const iconKey = tab.loading ? 'loading' : `${tab.favicon}|${tab.title}`;
  if (iconBox.dataset.key !== iconKey) {
    iconBox.dataset.key = iconKey;
    iconBox.innerHTML = tab.loading
      ? '<span class="spinner"></span>'
      : isInternal(tab.url)
        ? '<img class="favicon" src="tyran://shared/logo.svg" alt="">'
        : faviconHtml(tab.favicon, tab.title, tab.url);
  }
  const title = el.querySelector('.tab-title');
  if (title.textContent !== tab.title) title.textContent = tab.title;
  const audio = el.querySelector('.tab-audio');
  const showAudio = tab.audible || tab.muted;
  audio.hidden = !showAudio;
  if (showAudio) audio.innerHTML = icon(tab.muted ? 'muted' : 'volume', 13);
}

function wireStrip(strip) {
  const scroll = strip.querySelector('.tabs-scroll');
  scroll.addEventListener('mousedown', (e) => {
    const el = e.target.closest('.tab');
    if (!el) return;
    if (e.button === 1) {
      e.preventDefault();
      closeTab(el.dataset.id, { force: true });
    } else if (e.button === 0 && !e.target.closest('.tab-close, .tab-audio')) {
      activate(el.dataset.id);
    }
  });
  scroll.addEventListener('click', (e) => {
    const el = e.target.closest('.tab');
    if (!el) return;
    if (e.target.closest('.tab-close')) closeTab(el.dataset.id, { force: true });
    else if (e.target.closest('.tab-audio')) toggleMute(el.dataset.id);
  });
  scroll.addEventListener('dblclick', (e) => {
    if (!e.target.closest('.tab')) createTab();
  });
  scroll.addEventListener('contextmenu', (e) => {
    const el = e.target.closest('.tab');
    if (!el) return;
    e.preventDefault();
    emit('tab-menu', { tab: byId(el.dataset.id), x: e.clientX, y: e.clientY });
  });
  scroll.addEventListener(
    'wheel',
    (e) => {
      if (strip.classList.contains('vertical')) return;
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
        scroll.scrollLeft += e.deltaY;
        e.preventDefault();
      }
    },
    { passive: false }
  );

  // ---- dragging a tab, as in Chrome (pointer events, not the page's drag and drop): along the strip it
  // follows the pointer and the others slide out of its way, among the pinned or the other tabs; taken
  // out of the strip it leaves the window: dropped on another window's strip it becomes one of that
  // window's tabs, where it is dropped; elsewhere it opens a window of its own there. A window's only
  // tab takes the whole window along instead (into another window's strip as well).
  const OUT = 36; // px beyond the strip's edge that take a tab out of it
  let drag = null;
  const along = (vertical, r) => (vertical ? r.top + r.height / 2 : r.left + r.width / 2);
  const shiftCss = (vertical, px) => (px ? (vertical ? `translateY(${px}px)` : `translateX(${px}px)`) : '');
  scroll.addEventListener('pointerdown', (e) => {
    const el = e.target.closest('.tab');
    if (!el || e.button !== 0 || e.target.closest('.tab-close, .tab-audio')) return;
    drag = { id: el.dataset.id, el, pid: e.pointerId, x0: e.clientX, y0: e.clientY, on: false, out: false, win: false };
  });
  const begin = () => {
    const d = drag;
    const tab = byId(d.id);
    d.vertical = strip.classList.contains('vertical');
    d.group = [...scroll.querySelectorAll('.tab')].filter((x) => !!byId(x.dataset.id)?.pinned === !!tab?.pinned);
    d.rects = d.group.map((x) => x.getBoundingClientRect());
    d.from = d.group.indexOf(d.el);
    d.to = d.from;
    const me = d.rects[d.from];
    const next = d.rects[d.from + 1];
    const prev = d.rects[d.from - 1];
    const gap = next ? (d.vertical ? next.top - me.bottom : next.left - me.right) : prev ? (d.vertical ? me.top - prev.bottom : me.left - prev.right) : 0;
    d.size = (d.vertical ? me.height : me.width) + Math.max(0, gap);
    d.on = true;
    try {
      d.el.setPointerCapture(d.pid);
    } catch {
      /* (the pointer is gone) */
    }
    d.el.classList.add('dragging');
    strip.classList.add('tab-drag');
  };
  const settle = (d) => {
    strip.classList.remove('tab-drag');
    for (const x of d.group || []) x.style.transform = '';
    d.el.classList.remove('dragging', 'torn');
    d.ghost?.remove();
  };
  // (out of the strip: the gap it leaves stays where it was; a ghost of it follows the pointer, or its
  // window does)
  const goOut = (d, e) => {
    for (const x of d.group) x.style.transform = '';
    d.el.classList.add('torn');
    if (T.list.length === 1) {
      d.win = true;
      api.invoke('win:dragStart', e.clientX, e.clientY).catch(() => {});
      return;
    }
    d.ghost = d.el.cloneNode(true);
    d.ghost.classList.remove('dragging', 'torn', 'active');
    d.ghost.classList.add('tab-ghost');
    d.ghost.style.cssText = `width:${d.rects[d.from].width}px;height:${d.rects[d.from].height}px`;
    document.body.append(d.ghost);
  };
  const goIn = (d) => {
    d.el.classList.remove('torn');
    d.ghost?.remove();
    d.ghost = null;
  };
  let moving = 0;
  window.addEventListener('pointermove', (e) => {
    const d = drag;
    if (!d || e.pointerId !== d.pid) return;
    const dx = e.clientX - d.x0;
    const dy = e.clientY - d.y0;
    if (!d.on) {
      if (Math.hypot(dx, dy) < 6) return;
      begin();
    }
    // the window going along with the pointer (its only tab dragged out): until the pointer is let go
    if (d.win) {
      if (!moving) {
        moving = requestAnimationFrame(() => {
          moving = 0;
          if (drag === d) api.invoke('win:dragMove', d.sx, d.sy).catch(() => {});
        });
      }
      d.sx = e.screenX;
      d.sy = e.screenY;
      return;
    }
    const sr = strip.getBoundingClientRect();
    const out = d.vertical ? e.clientX < sr.left - OUT || e.clientX > sr.right + OUT : e.clientY < sr.top - OUT || e.clientY > sr.bottom + OUT;
    if (out !== d.out) {
      d.out = out;
      if (out) goOut(d, e);
      else goIn(d);
      if (d.win) return;
    }
    if (out) {
      if (d.ghost) {
        d.ghost.style.left = `${e.clientX - 40}px`;
        d.ghost.style.top = `${e.clientY - 14}px`;
      }
      return;
    }
    // along the strip: it follows the pointer within its group's span, and whichever tab's middle it
    // has passed slides into the place it left
    const me = d.rects[d.from];
    const first = d.rects[0];
    const last = d.rects[d.rects.length - 1];
    const lo = d.vertical ? first.top - me.top : first.left - me.left;
    const hi = d.vertical ? last.bottom - me.bottom : last.right - me.right;
    const moved = Math.max(lo, Math.min(hi, d.vertical ? dy : dx));
    d.el.style.transform = shiftCss(d.vertical, moved);
    const c = along(d.vertical, me) + moved;
    let to = d.from;
    d.group.forEach((x, j) => {
      if (j === d.from) return;
      const cj = along(d.vertical, d.rects[j]);
      let px = 0;
      if (j > d.from && c > cj) {
        px = -d.size;
        to++;
      } else if (j < d.from && c < cj) {
        px = d.size;
        to--;
      }
      x.style.transform = shiftCss(d.vertical, px);
    });
    d.to = to;
  });
  const finish = async (e) => {
    const d = drag;
    if (!d || e.pointerId !== d.pid) return;
    drag = null;
    if (!d.on) return;
    // (the others back in place at once, before the strip is drawn again in its new order)
    for (const x of d.group) x.style.transition = 'none';
    settle(d);
    requestAnimationFrame(() => d.group.forEach((x) => (x.style.transition = '')));
    if (e.type === 'pointercancel') return;
    if (d.win) {
      const target = await api.invoke('win:dragEnd', e.screenX, e.screenY).catch(() => null);
      if (target) await giveAll(target, e.screenX, e.screenY);
      return;
    }
    if (!d.out) {
      if (d.to !== d.from) moveTab(d.id, indexOf(d.group[d.to].dataset.id));
      return;
    }
    const tab = byId(d.id);
    if (!tab) return;
    const done = await api.invoke('tabs:release', { tabs: [tabPayload(tab)], x: e.screenX, y: e.screenY }).catch(() => '');
    if (done) closeTab(d.id, { force: true, moved: true });
  };
  window.addEventListener('pointerup', finish);
  window.addEventListener('pointercancel', finish);

  // links dropped on the strip open in a tab there; files too (from File Explorer, or a download
  // dragged out of Tải xuống gần đây), each in a tab of its own
  scroll.addEventListener('dragover', (e) => e.preventDefault());
  scroll.addEventListener('drop', async (e) => {
    e.preventDefault();
    const at = indexAt(e.clientX, e.clientY);
    const paths = [...(e.dataTransfer.files || [])].map((f) => api.pathOf?.(f)).filter(Boolean);
    if (paths.length) {
      const urls = await api.invoke('files:urls', paths).catch(() => []);
      urls.forEach((url, i) => createTab({ url, index: at + i, background: i > 0 }));
      return;
    }
    const url = (e.dataTransfer.getData('text/uri-list') || e.dataTransfer.getData('text/plain') || '').split('\n')[0].trim();
    if (/^https?:\/\//i.test(url)) createTab({ url, index: at });
  });

  // where the strip is, for a tab dragged from another window (main/windows.js stripAt)
  const report = () => {
    const r = strip.getBoundingClientRect();
    api.invoke('win:strip', r.width && r.height ? { x: r.left, y: r.top, w: r.width, h: r.height } : null).catch(() => {});
  };
  new ResizeObserver(report).observe(strip);
  window.addEventListener('resize', report);
  on('layout-changed', () => requestAnimationFrame(report));
  report();
}

// the place in the strip a point (in the window) is at: before the first tab whose middle is past it
function indexAt(x, y) {
  if (!T.strip || x == null) return T.list.length;
  const vertical = T.strip.classList.contains('vertical');
  const els = [...T.strip.querySelectorAll('.tabs-scroll .tab')];
  const i = els.findIndex((el) => {
    const r = el.getBoundingClientRect();
    return vertical ? y < r.top + r.height / 2 : x < r.left + r.width / 2;
  });
  return i < 0 ? T.list.length : i;
}

// every tab of this window given to another one (a window dropped on its strip); this one then closes
async function giveAll(targetId, x, y) {
  const ok = await api.invoke('tabs:sendTo', targetId, T.list.map(tabPayload), x, y).catch(() => false);
  if (ok) api.invoke('win:action', 'closeMoved');
}
api.on('win:mergeInto', ({ targetId, x, y }) => giveAll(targetId, x, y));

// (Chặn tab tự nhảy: a page opened a tab by itself, kept in Lịch sử → Tab tự mở; that page put
// next to it in the background, unless the window has it already - main/popupguard.js)
export const POPUPS_URL = 'tyran://history/#popups';
api.on('popups:caught', ({ openerWcId }) => {
  const opener = byWc(openerWcId);
  const incognito = !!opener?.incognito;
  if (T.list.some((x) => x.url.startsWith(POPUPS_URL) && !!x.incognito === incognito)) return;
  createTab({ url: POPUPS_URL, background: true, index: opener ? indexOf(opener.id) + 1 : undefined, incognito });
});

// (Lịch sử → Theo tab: one of this window's tabs, shown)
api.on('tab:focusKey', (key) => {
  const tab = T.list.find((x) => x.key === key);
  if (tab) activate(tab.id);
});

// tabs from another window, placed where they were dropped (else last); the first one shown
api.on('tabs:adopt', ({ tabs, x, y }) => {
  let at = indexAt(x, y);
  let first = null;
  for (const t of tabs || []) {
    const tab = createTab({ url: t.url, title: t.title, favicon: t.favicon, pinned: !!t.pinned, history: t.history || null, key: t.key, index: at++, background: true, sleeping: !!first });
    first ||= tab;
  }
  if (first) activate(first.id);
});
