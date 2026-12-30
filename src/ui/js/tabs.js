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
  // tab groups: one pill in the strip for each, its tabs (always side by side in `list`, tab.group =
  // its id) in a row of their own under the strip while it is open (or under it, in vertical tabs)
  groups: [], // { id, name, color }
  openGroup: null,
  bar: null, // (that row)
  kids: null, // (the box of the open group's tabs: in that row, or in the vertical strip)
  els: new Map(), // tab id → its element, wherever it is
  // tabs picked with Ctrl / Shift + click (a menu then acts on all of them)
  selected: new Set(),
  anchor: null,
};

export const byId = (id) => T.list.find((t) => t.id === id);
export const active = () => byId(T.activeId);
export const byWc = (wcId) => T.list.find((t) => t.wcId === wcId);
export const indexOf = (id) => T.list.findIndex((t) => t.id === id);
export const groupOf = (id) => T.groups.find((g) => g.id === id) || null;
export const membersOf = (gid) => T.list.filter((t) => t.group === gid);

// an incognito tab (or any tab of an incognito window) browses in the private session, which keeps
// nothing: no history, no session, no saved zoom or permissions
function partition(tab) {
  return tab.incognito ? 'tyran-private' : S.partition || 'persist:tyran';
}
export const hasIncognito = () => S.private || T.list.some((t) => t.incognito);

function pageTitle(url, title) {
  return String(title || '').trim().slice(0, S.advanced['tabs.titleLength']) || (isNewTab(url) ? t('Tab mới') : url);
}

// ---------------------------------------------------------------- creation
// (handle: a page's window.open opened it, and has a stand-in for its window: main/winopen.js;
// group: the id of one of this window's groups it goes into, else the group of the tab that opened it)
export function createTab({ url = NEWTAB, background = false, index, pinned = false, title, favicon, sleeping = false, openerId, incognito = false, history = null, key, handle = null, group } = {}) {
  // (a key already used by a tab of this window: this one is another tab)
  if (!KEY.test(key || '') || T.list.some((x) => x.key === key)) key = newKey();
  const saved = history?.entries?.[history.index];
  const tab = {
    key,
    // (a page opened from an incognito tab is incognito too)
    incognito: !!(S.private || incognito || (openerId && byId(openerId)?.incognito)),
    id: `t${++seq}`,
    url,
    title: pageTitle(url, title || (saved?.url === url && saved.title)),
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
    handle: typeof handle === 'string' ? handle : null,
    history: null, // (its back/forward list while it has no page: asleep, or not yet woken)
    historyToken: null,
    group: null,
  };
  if (history) keepHistory(tab, history);
  if (!pinned) tab.group = group === undefined ? (openerId && byId(openerId)?.group) || null : groupOf(group) ? group : null;
  // (into a group: after its last tab, unless placed among its tabs)
  const run = tab.group ? membersOf(tab.group) : [];
  if (run.length && (index === undefined || index < indexOf(run[0].id) || index > indexOf(run[run.length - 1].id) + 1)) index = indexOf(run[run.length - 1].id) + 1;
  if (index === undefined) index = T.list.length; // (a new tab always goes last, by the + button)
  // (pinned tabs stay first)
  const pins = T.list.filter((t) => t.pinned).length;
  index = pinned ? Math.min(index, pins) : Math.max(index, pins);
  T.list.splice(index, 0, tab);
  // (Video ở tab mở nền: its page's media waits until it is shown, main/bgmedia.js)
  if (background && !sleeping) tab.mediaHeld = true;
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
  wv.setAttribute('webpreferences', `contextIsolation=yes, sandbox=yes${tab.mediaHeld === true ? ', tyranBackground=yes' : ''}`);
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

// Video ở tab mở nền: a tab opened in the background is shown for the first time, its page's media
// goes (main/bgmedia.js); told once its page is there, if it is not yet
function seen(tab) {
  if (!tab?.mediaHeld) return;
  if (!tab.ready || !tab.wcId) return void (tab.mediaHeld = 'shown');
  tab.mediaHeld = null;
  api.invoke('media:shown', tab.wcId).catch(() => {});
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

// a tab as another window is given it (its back/forward list read from its page there, or the one it
// keeps), with its group's name and colour
export function tabPayload(tab) {
  const g = groupOf(tab.group);
  return { url: tab.url, title: tab.title, favicon: tab.favicon, pinned: tab.pinned, key: tab.key, wcId: tab.ready ? tab.wcId : null, history: tab.ready ? null : tab.history, ...(g ? { group: { id: g.id, name: g.name, color: g.color } } : {}) };
}

// its back/forward list as the page has it now (or the one it keeps while it has none)
function snapshot(tab) {
  if (!tab.ready || !tab.wcId) return Promise.resolve(tab.history);
  const late = new Promise((ok) => setTimeout(() => ok(null), 1500));
  return Promise.race([api.invoke('tabs:history', tab.wcId).catch(() => null), late]);
}

// Chế độ đọc: a reader page's address carries its page's (main/reader.js), which the tab keeps
const READER_RE = /^data:text\/html;charset=utf-8;reader=([^;,]*);base64,/;
export function readerPage(url) {
  const m = READER_RE.exec(url || '');
  if (!m) return '';
  try {
    return decodeURIComponent(m[1]);
  } catch {
    return '';
  }
}

// ---------------------------------------------------------------- webview events
function wire(tab, wv) {
  // a page opened goes into the history; an incognito tab's only into its own, encrypted, when that
  // is switched on (Settings → Ẩn danh, main/privhistory.js)
  const record = (kind, entry) => {
    entry = { ...entry, tab: tab.key };
    if (!tab.incognito) api.invoke(`history:${kind}`, entry);
    else if (S.settings?.privacy?.privateHistory) api.invoke(`privhistory:${kind}`, entry).catch(() => {});
  };
  const update = () => refreshTab(tab);

  // navigate() can already show the next address while the old page is still running. Accept a
  // title only for the page actually opened, even when this tab is in the background.
  let committed = null;
  const live = () => tab.webview === wv && byId(tab.id) === tab;
  const readTitle = () => {
    if (!tab.ready || tab.error || tab.safeBlocked || tab.url !== committed) return;
    try {
      const url = wv.getURL();
      if ((readerPage(url) || url) === committed) return wv.getTitle();
    } catch {
      /* page gone */
    }
  };
  const setTitle = (title, url = committed) => {
    if (title === undefined || !live() || tab.error || tab.safeBlocked || url !== committed || url !== tab.url) return;
    const next = pageTitle(url, title);
    if (tab.title === next) return;
    tab.title = next;
    record('update', { url, title: next });
    saveSession();
    return true;
  };

  wv.addEventListener('dom-ready', () => {
    if (!live()) return;
    if (!tab.ready) {
      tab.ready = true;
      tab.history = null; // (its page has it now)
      tab.translate = null; // (a new page process: not translated)
      tab.wcId = wv.getWebContentsId();
      if (tab.muted) wv.setAudioMuted(true);
      if (tab.mediaHeld === 'shown') seen(tab); // (shown before its page was there)
      // (the page that opened it may close it, bring it to the front or send it elsewhere now)
      if (tab.handle) api.invoke('winopen:bind', tab.handle, tab.wcId).catch(() => {});
      tab.handle = null;
    }
    applyZoom(tab);
    syncNav(tab);
    setTitle(readTitle());
    update();
  });

  wv.addEventListener('did-start-loading', () => {
    if (!live()) return;
    tab.loading = true;
    tab.error = null;
    tab.pane?.querySelector('.pane-overlay')?.remove();
    update();
  });

  wv.addEventListener('did-stop-loading', () => {
    if (!live()) return;
    tab.loading = false;
    syncNav(tab);
    setTitle(readTitle());
    update();
    if (tab.safeBlocked) safeBlockedPage(tab);
  });

  wv.addEventListener('did-navigate', (e) => {
    if (!live()) return;
    // Chế độ đọc: the reader page keeps its page's address, icon and place in the history
    const page = readerPage(e.url);
    if (page) {
      tab.reader = true;
      tab.url = committed = page;
      tab.pane?.classList.remove('internal');
      syncNav(tab);
      applyZoom(tab);
      emit('reader', tab);
      update();
      saveSession();
      return;
    }
    tab.feeds = null; // (the new page tells its own: tyran:feeds)
    if (tab.reader || tab.readerAble) {
      tab.reader = false;
      tab.readerAble = false;
      emit('reader', tab);
    }
    // (the icon is the site's it came from: tab.url is already the new address when navigate() opened it)
    if (hostOf(e.url) !== (tab.faviconOf ?? hostOf(tab.url)) || isInternal(e.url)) tab.favicon = '';
    // A redirect or a page without a title must not keep the previous site's name.
    if (e.url !== (committed ?? tab.url)) tab.title = pageTitle(e.url);
    tab.url = committed = e.url;
    tab.blocked = 0;
    // (a translated tab goes on translating the pages it goes to: main/translate.js)
    tab.pageLang = '';
    if (!tab.translate?.on) tab.translate = null;
    tab.pane?.classList.toggle('internal', isInternal(e.url));
    syncNav(tab);
    applyZoom(tab);
    record('add', { url: e.url, title: tab.title, favicon: tab.favicon });
    update();
    saveSession();
  });

  wv.addEventListener('did-navigate-in-page', (e) => {
    if (!live() || !e.isMainFrame || readerPage(e.url)) return;
    const previous = committed;
    tab.url = committed = e.url;
    tab.title = pageTitle(e.url, readTitle() ?? (tab.title !== previous && tab.title));
    syncNav(tab);
    record('add', { url: e.url, title: tab.title });
    update();
    saveSession();
  });

  wv.addEventListener('page-title-updated', (e) => {
    if (setTitle(e.title)) update();
  });

  wv.addEventListener('page-favicon-updated', (e) => {
    if (!live() || tab.error || tab.safeBlocked || tab.url !== committed) return;
    const icon = (e.favicons || []).find((f) => /^(https?:|data:image\/)/.test(f));
    if (!icon || isInternal(tab.url)) return;
    tab.favicon = icon;
    tab.faviconOf = hostOf(tab.url);
    record('update', { url: tab.url, favicon: icon });
    update();
    saveSession();
  });

  wv.addEventListener('did-fail-load', (e) => {
    if (!live() || !e.isMainFrame || e.errorCode === -3) return;
    tab.loading = false;
    tab.error = { code: e.errorCode, desc: e.errorDescription, url: e.validatedURL };
    tab.url = e.validatedURL || tab.url;
    tab.title = hostOf(tab.url) || tab.url;
    tab.favicon = '';
    showError(tab);
    update();
  });

  wv.addEventListener('render-process-gone', () => {
    if (!live()) return;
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
    if (e.channel === 'tyran:title' && setTitle(e.args[1], e.args[0])) update();
    if (e.channel === 'tyran:shortcut') emit('command', { id: e.args[0], tab });
    if (e.channel === 'tyran:host') emit('host-message', { tab, ...e.args[0] });
    if (e.channel === 'tyran:sidenav') sideNav(e.args[0], 'page', tab.id);
    // the feeds the page names (the address bar offers to follow them: feeds.js)
    if (e.channel === 'tyran:feeds') {
      tab.feeds = Array.isArray(e.args[0]) ? e.args[0].slice(0, 12) : [];
      emit('feeds', tab);
    }
    // the language the page says it is in (the address bar offers to translate it: translate.js)
    if (e.channel === 'tyran:pagelang') {
      tab.pageLang = String(e.args[0] || '').slice(0, 35);
      emit('translate', tab);
    }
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
  // Chặn trang lừa đảo: a page on a list of phishing or malware sites, which can still be opened
  // (that host, this run: main/safebrowse.js)
  if (tab.error.code !== -20) return;
  api.invoke('safe:kind', url).then((kind) => {
    if (!kind || !box.isConnected) return;
    box.classList.add('danger');
    const card = box.querySelector('.error-card');
    card.querySelector('.error-face').innerHTML = icon('shield', 54);
    card.querySelector('h2').textContent = kind === 'phishing' ? t('Trang lừa đảo') : t('Trang phát tán mã độc');
    card.querySelector('p').textContent = kind === 'phishing' ? t('Trang này có trong danh sách trang lừa đảo, có thể nhằm lấy mật khẩu, thông tin hoặc tiền của bạn.') : t('Trang này có trong danh sách trang đang phát tán mã độc.');
    card.querySelector('.error-url').textContent = url;
    const anyway = h('button', { class: 'btn ghost', text: t('Vẫn vào (không an toàn)') });
    anyway.addEventListener('click', async () => {
      if (await api.invoke('safe:allow', url)) navigate(tab.id, url);
    });
    // (the page before it is still there, behind: back to it; or, opened from somewhere, back)
    const back = tab.error.kept ? () => keepPage(tab) : tab.canBack ? () => goBack(tab.id) : null;
    card.querySelector('.error-actions').replaceChildren(
      back
        ? h('button', { class: 'btn primary', html: t('{0} Quay lại', icon('back', 15)), onclick: back })
        : h('button', { class: 'btn primary', html: t('{0} Đóng tab', icon('x', 15)), onclick: () => closeTab(tab.id) }),
      anyway
    );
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
  if (prev && prev !== tab) prev.lastActive = prev.seenAt = Date.now();
  T.activeId = id;
  tab.lastActive = tab.seenAt = Date.now(); // (seenAt: only a tab the user has looked at has one)
  T.openGroup = tab.group || null; // (its group's row shown; none for a tab of no group)
  seen(tab);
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
  else requestAnimationFrame(() => tab.webview?.isConnected && tab.webview.focus()); // (unless closed meanwhile)
}

export function layoutPanes() {
  const views = $('#views');
  const s = T.split;
  const splitOn = s && (T.activeId === s.a || T.activeId === s.b) && byId(s.a) && byId(s.b);
  views.classList.toggle('split', !!splitOn);
  for (const t of T.list) {
    if (!t.pane) continue;
    const visible = t.id === T.activeId || (splitOn && (t.id === s.a || t.id === s.b));
    if (visible) seen(t);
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
  T.selected.delete(id);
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
    // (one of its group's tabs while it has any: the one of them the user looked at last; one never
    // looked at yet, the one after it, else the one before)
    const group = tab.group ? T.list.filter((x) => x.group === tab.group) : [];
    const seen = group.filter((x) => x.seenAt).sort((a, b) => b.seenAt - a.seenAt)[0];
    const kin = tab.group && (seen || (T.list[i]?.group === tab.group ? T.list[i] : T.list[i - 1]?.group === tab.group ? T.list[i - 1] : null));
    const next = kin || (T.list[i] && T.list[i].openerId === tab.openerId && tab.openerId ? T.list[i] : opener || T.list[Math.min(i, T.list.length - 1)]);
    activate(next.id);
  } else {
    layoutPanes();
    renderStrip();
  }
  saveSession();
}

// several tabs closed (or moved to another window) together: the tab shown first moved off them, to
// the next one that stays (else the one before them), so none of them is woken on the way
export function closeTabs(ids, { moved = false } = {}) {
  const going = new Set(ids);
  const cur = active();
  if (cur && going.has(cur.id)) {
    const i = indexOf(cur.id);
    const stay = T.list.slice(i + 1).find((x) => !going.has(x.id)) || T.list.slice(0, i).reverse().find((x) => !going.has(x.id));
    if (stay) activate(stay.id);
    else if (!moved) createTab();
  }
  for (const id of ids) closeTab(id, { force: true, moved });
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

// The mouse's side buttons: from a page (src/preload/webview.js: the tab under the pointer) or from
// the window's own bars (app.js), and at times as Windows' app command as well (main/windows.js),
// which keyboards' Back / Forward keys send too. One press, one step: the app command waits a moment
// for the page's, and either is let go when the other has just done it.
const sideSeen = { page: {}, app: {} };
let appWait = null;
export function sideNav(dir, from, id = T.activeId) {
  if (dir !== 'back' && dir !== 'forward') return;
  const go = (tid) => (dir === 'back' ? goBack(tid) : goForward(tid));
  const now = Date.now();
  if (from === 'app') {
    if (now - (sideSeen.page[dir] || 0) < 500) return void (sideSeen.page[dir] = 0);
    clearTimeout(appWait?.timer);
    appWait = {
      dir,
      timer: setTimeout(() => {
        appWait = null;
        sideSeen.app[dir] = Date.now();
        go(T.activeId);
      }, 120),
    };
    return;
  }
  if (appWait?.dir === dir) {
    clearTimeout(appWait.timer);
    appWait = null;
  } else if (now - (sideSeen.app[dir] || 0) < 500) return void (sideSeen.app[dir] = 0);
  sideSeen.page[dir] = now;
  go(id);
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

// ---------------------------------------------------------------- tab groups
export const GROUP_COLORS = { blue: '#4c8bf5', red: '#e5534b', yellow: '#d6a312', green: '#2da44e', pink: '#e86aa6', purple: '#9b6cf0', cyan: '#1fb6c9', orange: '#f0883e', grey: '#8b949e' };
const COLOR_NAMES = Object.keys(GROUP_COLORS);
const newGroupId = () => 'g' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

function nextColor() {
  const used = new Set(T.groups.map((g) => g.color));
  return COLOR_NAMES.find((c) => !used.has(c)) || COLOR_NAMES[T.groups.length % COLOR_NAMES.length];
}

// a new group's name: the site all its tabs are on, else Nhóm 1, Nhóm 2…
function autoName(tabs) {
  const hosts = new Set(tabs.map((x) => (/^https?:/i.test(x.url || '') ? hostOf(x.url) : '')));
  if (hosts.size === 1 && !hosts.has('')) return [...hosts][0];
  let n = 1;
  const prefix = S.advanced['tabs.groupPrefix'].trim();
  const name = () => prefix ? prefix + ' ' + n : t('Nhóm {0}', n);
  while (T.groups.some((g) => g.name === name())) n++;
  return name();
}

function newGroup(tabs, { name, color } = {}) {
  const g = { id: newGroupId(), name: String(name || '').trim().slice(0, 60) || autoName(tabs), color: GROUP_COLORS[color] ? color : nextColor() };
  T.groups.push(g);
  return g;
}

// each group's tabs side by side (where its first one is), no pinned tab in one, no group left empty
function normalize() {
  for (const x of T.list) if (x.group && (x.pinned || !groupOf(x.group))) x.group = null;
  T.groups = T.groups.filter((g) => T.list.some((x) => x.group === g.id));
  const out = [];
  const done = new Set();
  for (const x of T.list) {
    if (!x.group) out.push(x);
    else if (!done.has(x.group)) {
      done.add(x.group);
      out.push(...T.list.filter((y) => y.group === x.group));
    }
  }
  T.list.splice(0, T.list.length, ...out);
  if (T.openGroup && !groupOf(T.openGroup)) T.openGroup = null;
  for (const id of [...T.selected]) if (!byId(id)) T.selected.delete(id);
}

function changed() {
  normalize();
  renderStrip();
  layoutPanes();
  saveSession();
  emit('tabs:changed');
}

// those tabs made a group of their own (pinned ones left out); its row opens if the tab shown is one
export function groupTabs(ids, opts) {
  const tabs = T.list.filter((x) => ids.includes(x.id) && !x.pinned);
  if (!tabs.length) return null;
  const g = newGroup(tabs, opts);
  for (const x of tabs) x.group = g.id;
  if (tabs.includes(active())) T.openGroup = g.id;
  clearSelection(false);
  changed();
  return g;
}

// those tabs moved into a group, after its tabs
export function addToGroup(ids, gid) {
  const run = membersOf(gid);
  const tabs = T.list.filter((x) => ids.includes(x.id) && !x.pinned && x.group !== gid);
  if (!run.length || !tabs.length) return;
  const last = run[run.length - 1];
  for (const x of tabs) {
    T.list.splice(indexOf(x.id), 1);
    x.group = gid;
  }
  T.list.splice(indexOf(last.id) + 1, 0, ...tabs);
  if (tabs.includes(active())) T.openGroup = gid;
  clearSelection(false);
  changed();
}

// those tabs out of their groups, each placed right after the group it was in
export function ungroup(ids) {
  const tabs = T.list.filter((x) => ids.includes(x.id) && x.group).reverse();
  for (const x of tabs) {
    const run = membersOf(x.group);
    const last = run[run.length - 1];
    x.group = null;
    if (last !== x) {
      T.list.splice(indexOf(x.id), 1);
      T.list.splice(indexOf(last.id) + 1, 0, x);
    }
  }
  if (!active()?.group) T.openGroup = null;
  clearSelection(false);
  changed();
}

// a group undone: its tabs stay where they are, in no group
export function dissolveGroup(gid) {
  for (const x of membersOf(gid)) x.group = null;
  changed();
}

export function renameGroup(gid, name) {
  const g = groupOf(gid);
  name = String(name || '').trim().slice(0, 60);
  if (!g || !name) return;
  g.name = name;
  renderStrip();
  saveSession();
}

export function recolorGroup(gid, color) {
  const g = groupOf(gid);
  if (!g || !GROUP_COLORS[color]) return;
  g.color = color;
  renderStrip();
  saveSession();
}

// its pill pressed: its row put away when it is open, else shown with the tab of it last looked at
export function toggleGroup(gid) {
  if (!groupOf(gid)) return;
  if (T.openGroup === gid) {
    T.openGroup = null;
    renderStrip();
    return;
  }
  const last = membersOf(gid).sort((a, b) => b.lastActive - a.lastActive)[0];
  if (last) activate(last.id);
}

// a group closed: kept in Lịch sử → Nhóm tab (reopened whole from there), then its tabs closed
export function closeGroup(gid) {
  const g = groupOf(gid);
  if (!g) return;
  const tabs = membersOf(gid);
  const kept = tabs.filter((x) => !x.incognito && !isNewTab(x.url));
  if (!S.private && kept.length) api.invoke('winhistory:addGroup', { tabs: payloads(kept, true) }).catch(() => {});
  closeTabs(tabs.map((x) => x.id));
}

// tabs as another window is given them: with their group only when all of its tabs go
export function payloads(tabs, whole = false) {
  return tabs.map((x) => {
    const p = tabPayload(x);
    if (p.group && !whole && !membersOf(x.group).every((y) => tabs.includes(y))) delete p.group;
    return p;
  });
}

// those tabs in a window of their own
export async function toNewWindow(ids) {
  const tabs = T.list.filter((x) => ids.includes(x.id));
  if (!tabs.length) return;
  clearSelection(false);
  const done = await api.invoke('tabs:release', { tabs: payloads(tabs), x: window.screenX + 60, y: window.screenY + 60, fresh: true }).catch(() => '');
  if (done) closeTabs(tabs.map((x) => x.id), { moved: true });
}

// tabs (or a group's, all together) moved next to an item of their row: a tab, or a group (before its
// first tab, or after its last)
export function moveTabs(ids, target, after) {
  const moving = T.list.filter((x) => ids.includes(x.id));
  const rest = T.list.filter((x) => !ids.includes(x.id));
  const run = groupOf(target) ? rest.filter((x) => x.group === target) : rest.filter((x) => x.id === target);
  if (!moving.length || !run.length) return;
  rest.splice(rest.indexOf(after ? run[run.length - 1] : run[0]) + (after ? 1 : 0), 0, ...moving);
  T.list.splice(0, T.list.length, ...rest);
  if (!active()?.group) T.openGroup = null;
  changed();
}

// the groups of tabs coming from elsewhere (restored, from another window, reopened from Lịch sử):
// each group they name made here once, under an id of this window's
export function groupJoiner() {
  const made = new Map();
  return (meta) => {
    if (!meta || typeof meta !== 'object' || !meta.id) return null;
    if (!made.has(meta.id)) made.set(meta.id, newGroup([], meta).id);
    return made.get(meta.id);
  };
}

// ---- tabs picked to act on together: Ctrl + click adds one or takes it back (the tab shown counts as
// picked), Shift + click picks all of them from the last one picked to this one, in its row
export const pickedTabs = () => T.list.filter((x) => T.selected.has(x.id));

export function clearSelection(render = true) {
  if (!T.selected.size) return;
  T.selected.clear();
  T.anchor = null;
  if (render) renderStrip();
}

const rowOf = (tab) => (tab.group ? membersOf(tab.group) : T.list.filter((x) => !x.group));

export function pickTab(id, { range = false } = {}) {
  const tab = byId(id);
  if (!tab) return;
  if (range) {
    if (!byId(T.anchor)) T.anchor = T.activeId;
    const row = rowOf(tab);
    const from = row.findIndex((x) => x.id === T.anchor);
    const to = row.indexOf(tab);
    if (from < 0) T.anchor = id;
    T.selected = new Set(from < 0 ? [id] : row.slice(Math.min(from, to), Math.max(from, to) + 1).map((x) => x.id));
  } else {
    if (!T.selected.size && T.activeId && T.activeId !== id) T.selected.add(T.activeId);
    if (T.selected.has(id)) T.selected.delete(id);
    else T.selected.add(id);
    T.anchor = id;
  }
  renderStrip();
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

// Giới hạn tài nguyên (Settings → Chung → Hiệu năng, main/limits.js): past the RAM limit, the tab
// looked at longest ago sleeps (never the one shown, a pinned one, or one playing sound)...
// Chặn trang lừa đảo: a page stopped by main/safebrowse.js, which fails without a did-fail-load: its
// warning, once the tab has stopped loading (the word may come before or after it does)
api.on('safe:blocked', ({ wcId, url } = {}) => {
  // (a tab whose first page is stopped has had no dom-ready to learn its id: its webview knows it)
  const tab =
    byWc(wcId) ||
    T.list.find((x) => {
      try {
        return !!x.webview && x.webview.getWebContentsId() === wcId;
      } catch {
        return false;
      }
    });
  if (!tab || !url) return;
  tab.safeBlocked = url;
  setTimeout(() => tab.safeBlocked && !tab.loading && safeBlockedPage(tab), 400);
});
// (as the tab's own events do: its button, and the address bar when it is shown)
function refreshTab(tab) {
  renderTab(tab);
  if (tab.id === T.activeId || inVisibleSplit(tab)) emit('tab:update', tab);
  emit('tabs:changed');
}
function safeBlockedPage(tab) {
  const url = tab.safeBlocked;
  tab.safeBlocked = null;
  let shown = '';
  try {
    shown = tab.webview?.getURL() || '';
  } catch {
    shown = '';
  }
  tab.loading = false;
  tab.error = { code: -20, desc: '', url, kept: !!shown && shown !== 'about:blank' && shown !== url ? shown : '', keptIcon: tab.favicon };
  tab.url = url;
  tab.title = hostOf(url) || url;
  tab.favicon = '';
  showError(tab);
  refreshTab(tab);
}
// back from the warning to the page still shown behind it
function keepPage(tab) {
  const page = tab.error?.kept;
  const icon0 = tab.error?.keptIcon || '';
  tab.error = null;
  tab.pane?.querySelector('.pane-overlay')?.remove();
  if (page) tab.url = readerPage(page) || page;
  tab.favicon = page ? icon0 : '';
  try {
    tab.title = tab.webview.getTitle() || hostOf(tab.url);
  } catch {
    /* gone */
  }
  syncNav(tab);
  refreshTab(tab);
}

api.on('limits:over', () => {
  const t = T.list
    .filter((x) => !x.sleeping && x.webview && !x.pinned && x.id !== T.activeId && !inVisibleSplit(x) && !x.audible)
    .sort((a, b) => (a.lastActive || 0) - (b.lastActive || 0))[0];
  if (t) unmount(t);
});
// ...and the tabs shown have the processor first
const tellShown = debounce(() => {
  if (!S.settings?.limits?.cpu) return;
  const ids = T.list.filter((x) => x.wcId && x.ready && (x.id === T.activeId || inVisibleSplit(x))).map((x) => x.wcId);
  api.invoke('limits:shown', ids).catch(() => {});
}, 300);
on('active', tellShown);
on('tabs:changed', tellShown);
on('settings', tellShown);

// ---------------------------------------------------------------- session
export const saveSession = debounce(() => {
  if (S.private) return;
  const kept = T.list.filter((t) => !t.incognito); // (incognito tabs are never restored)
  // (an open tab's back/forward list is read from its page, a sleeping one sends the one it keeps; its
  // group's name and colour with it)
  const tabs = kept.map(tabPayload);
  if (tabs.length) api.invoke('session:update', tabs, Math.max(0, kept.indexOf(active())));
}, 600);

// ---------------------------------------------------------------- tab strip
export function mountStrip(container) {
  if (!T.strip) {
    T.strip = h('div', { id: 'tabstrip' }, h('div', { class: 'tabs-scroll' }), h('button', { class: 'icon-btn newtab-btn', title: t('Tab mới (Ctrl+T) · chuột phải: tab ẩn danh'), html: icon('plus', 17), onclick: () => createTab(), oncontextmenu: (e) => (e.preventDefault(), emit('newtab-menu', { x: e.clientX, y: e.clientY })) }));
    // the open group's tabs (and a new tab in it): in a row under the top bar, or under its pill in
    // vertical tabs
    T.kidsNew = h('button', { class: 'icon-btn group-new', title: t('Tab mới trong nhóm'), html: icon('plus', 15), onclick: () => T.openGroup && createTab({ group: T.openGroup }) });
    T.kids = h('div', { class: 'group-tabs' });
    T.bar = h('div', { id: 'groupbar', hidden: true }, h('div', { class: 'group-panel' }, T.kids));
    $('#topbar').after(T.bar);
    wireStrip(T.strip);
  }
  container.append(T.strip);
  renderStrip();
}

const gels = new Map(); // group id → its pill

function tabEl(tab) {
  let el = T.els.get(tab.id);
  if (!el) T.els.set(tab.id, (el = buildTab(tab)));
  renderTab(tab, el);
  return el;
}

function groupEl(g) {
  let el = gels.get(g.id);
  if (!el) {
    el = h(
      'div',
      { class: 'tab-group', dataset: { group: g.id }, role: 'tab' },
      h('span', { class: 'tg-chev', html: icon('chevronRight', 13) }),
      h('span', { class: 'tg-icons' }),
      h('span', { class: 'tg-name' }),
      h('span', { class: 'tg-audio', html: icon('volume', 13) }),
      h('span', { class: 'tg-count' })
    );
    gels.set(g.id, el);
  }
  renderGroup(g, el);
  return el;
}

// (each element put in its box in this order; any other one there taken out)
function arrange(box, els) {
  const want = new Set(els);
  let prev = null;
  for (const el of els) {
    const at = prev ? prev.nextSibling : box.firstChild;
    if (at !== el) box.insertBefore(el, at);
    prev = el;
  }
  for (const el of [...box.children]) if (!want.has(el)) el.remove();
}

export function renderStrip() {
  if (!T.strip) return;
  normalize();
  const vertical = T.strip.classList.contains('vertical');
  const scroll = T.strip.querySelector('.tabs-scroll');
  const open = groupOf(T.openGroup);
  // the strip: the tabs of no group, and a pill for each group where its tabs are (in vertical tabs,
  // the open group's tabs under its pill)
  const main = [];
  const seen = new Set();
  for (const x of T.list) {
    if (!x.group) main.push(tabEl(x));
    else if (!seen.has(x.group)) {
      seen.add(x.group);
      const g = groupOf(x.group);
      main.push(groupEl(g));
      if (vertical && g === open) main.push(T.kids);
    }
  }
  arrange(scroll, main);
  const panel = T.bar.firstChild;
  if (!vertical && T.kids.parentElement !== panel) panel.append(T.kids);
  arrange(T.kids, open ? [...membersOf(open.id).map(tabEl), T.kidsNew] : []);
  T.bar.hidden = vertical || !open;
  if (open) for (const el of [T.bar, T.kids]) el.style.setProperty('--gc', GROUP_COLORS[open.color] || GROUP_COLORS.grey);
  $('#app')?.classList.toggle('group-open', !T.bar.hidden);
  // (the elements of tabs closed and of groups gone)
  for (const [id, el] of T.els)
    if (!byId(id)) {
      fitObs.unobserve(el);
      el.remove();
      T.els.delete(id);
    }
  for (const [id, el] of gels)
    if (!groupOf(id)) {
      el.remove();
      gels.delete(id);
    }
  // (very many tabs: icons only, like Chrome, each tab by its own width: fitTab)
}

function revealActive() {
  const el = T.els.get(T.activeId);
  (el?.isConnected ? el : gels.get(active()?.group))?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

// How much of a tab is shown, from its own width as the strip lays it out (many tabs, groups, the
// window's size): 'full' with its title; 'icon' without it, the close button only on the tab being
// viewed (the others close with a middle click), as in Chrome; 'tight' where even that does not fit:
// the tab being viewed shows only its close button, the others only their icon. (A tab could be
// made narrower than its parts before, and its close button stuck out of it or was cut off.)
// Horizontal tabs only: vertical ones have their own layout.
const FIT_FULL = 80; // 11 + icon 16 + 8 + title 12 + 8 + close 20 + 5
const FIT_ICON = 52; // 4 + icon 16 + 8 + close 20 + 4
const fitObs = new ResizeObserver((list) => {
  for (const e of list) {
    e.target._w = e.borderBoxSize?.[0]?.inlineSize ?? e.contentRect.width;
    fitTab(e.target);
  }
});
function fitTab(el) {
  if (!el._w || el.classList.contains('pinned') || el.closest('#tabstrip.vertical')) {
    if (el.dataset.fit) delete el.dataset.fit;
    return;
  }
  const audio = el.querySelector('.tab-audio').hidden ? 0 : 28;
  const incog = el.classList.contains('incognito') ? 21 : 0;
  const fit = el._w >= FIT_FULL + audio + incog ? 'full' : el._w >= FIT_ICON + audio ? 'icon' : 'tight';
  if (el.dataset.fit !== fit) el.dataset.fit = fit;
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
  fitObs.observe(el);
  return el;
}

const logoIcon = '<img class="favicon" src="tyran://shared/logo.svg" alt="">';

export function renderTab(tab, el = T.els.get(tab.id)) {
  if (tab.group) renderGroup(groupOf(tab.group));
  if (!el) return;
  const s = T.split;
  const inSplit = s && (s.a === tab.id || s.b === tab.id);
  el.classList.toggle('active', tab.id === T.activeId);
  el.classList.toggle('selected', T.selected.has(tab.id));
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
    iconBox.innerHTML = tab.loading ? '<span class="spinner"></span>' : isInternal(tab.url) ? logoIcon : faviconHtml(tab.favicon, tab.title, tab.url);
  }
  const title = el.querySelector('.tab-title');
  if (title.textContent !== tab.title) title.textContent = tab.title;
  const audio = el.querySelector('.tab-audio');
  const showAudio = tab.audible || tab.muted;
  audio.hidden = !showAudio;
  if (showAudio) audio.innerHTML = icon(tab.muted ? 'muted' : 'volume', 13);
  fitTab(el);
}

// a group's pill: its colour, the icons of its first tabs, its name, how many tabs it has, a sound
// playing in one of them; joined to its row while that is open
function renderGroup(g, el = gels.get(g?.id)) {
  if (!g || !el) return;
  const tabs = membersOf(g.id);
  el.style.setProperty('--gc', GROUP_COLORS[g.color] || GROUP_COLORS.grey);
  el.classList.toggle('open', T.openGroup === g.id);
  el.classList.toggle('active', tabs.some((x) => x.id === T.activeId));
  el.title = [g.name, ...tabs.map((x) => `· ${x.title}`)].join('\n');
  const name = el.querySelector('.tg-name');
  if (name.textContent !== g.name) name.textContent = g.name;
  el.querySelector('.tg-count').textContent = String(tabs.length);
  const shown = tabs.slice(0, 3);
  const key = shown.map((x) => `${x.favicon}|${x.title}|${isInternal(x.url)}`).join('\n');
  const icons = el.querySelector('.tg-icons');
  if (icons.dataset.key !== key) {
    icons.dataset.key = key;
    icons.innerHTML = shown.map((x) => `<span class="tg-icon">${isInternal(x.url) ? logoIcon : faviconHtml(x.favicon, x.title, x.url)}</span>`).join('');
  }
  el.querySelector('.tg-audio').hidden = !tabs.some((x) => x.audible && !x.muted);
}

function wireStrip(strip) {
  const scroll = strip.querySelector('.tabs-scroll');
  let dragged = false; // (a pill let go after a drag is not pressed)
  for (const box of [scroll, T.bar]) {
    box.addEventListener('mousedown', (e) => {
      const el = e.target.closest('.tab');
      if (!el) return;
      if (e.button === 1) {
        e.preventDefault();
        closeTab(el.dataset.id, { force: true });
      } else if (e.button === 0 && !e.target.closest('.tab-close, .tab-audio')) {
        if (e.ctrlKey || e.metaKey || e.shiftKey) {
          e.preventDefault();
          pickTab(el.dataset.id, { range: e.shiftKey });
        } else {
          clearSelection(false);
          activate(el.dataset.id);
        }
      }
    });
    box.addEventListener('click', (e) => {
      const pill = e.target.closest('.tab-group');
      if (pill) {
        if (!dragged) toggleGroup(pill.dataset.group);
        return;
      }
      const el = e.target.closest('.tab');
      if (!el) return;
      if (e.target.closest('.tab-close')) closeTab(el.dataset.id, { force: true });
      else if (e.target.closest('.tab-audio')) toggleMute(el.dataset.id);
    });
    box.addEventListener('dblclick', (e) => {
      if (e.target.closest('.tab, .tab-group, .group-new')) return;
      if (box === T.bar) {
        if (T.openGroup) createTab({ group: T.openGroup });
      } else if (!e.target.closest('.group-tabs')) createTab();
    });
    box.addEventListener('contextmenu', (e) => {
      const pill = e.target.closest('.tab-group');
      const el = e.target.closest('.tab');
      if (!pill && !el) return;
      e.preventDefault();
      if (pill) emit('group-menu', { group: groupOf(pill.dataset.group), x: e.clientX, y: e.clientY });
      else emit('tab-menu', { tab: byId(el.dataset.id), x: e.clientX, y: e.clientY });
    });
  }
  for (const box of [scroll, T.kids])
    box.addEventListener(
      'wheel',
      (e) => {
        if (strip.classList.contains('vertical')) return;
        if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
          box.scrollLeft += e.deltaY;
          e.preventDefault();
        }
      },
      { passive: false }
    );

  // ---- dragging a tab, as in Chrome (pointer events, not the page's drag and drop): along its row it
  // follows the pointer and the others slide out of its way (among the pinned tabs, the other tabs and
  // groups' pills, or the tabs of its group); held over the middle of a group's pill it goes into that
  // group. A group's pill takes all of its tabs along. Taken out of its row: dropped on the strip (from
  // the group's row) it leaves its group, dropped on the open group's row (from the strip) it joins it;
  // dropped on another window's strip it becomes one of that window's tabs, where it is dropped;
  // elsewhere it opens a window of its own there. All of a window's tabs take the window along instead
  // (into another window's strip as well).
  const OUT = 36; // px beyond the row's edge that take a tab out of it
  // Past the first or the last place it goes on a little, harder and harder as if held by a spring
  // (up to STRETCH px), rather than stopping dead; let go, it glides into its place (LAND ms).
  const STRETCH = 48;
  const LAND = 170;
  const stretch = (over) => STRETCH * (1 - 1 / ((over * 0.55) / STRETCH + 1));
  let drag = null;
  let landing = null; // { done }: a tab gliding into its place
  const along = (vertical, r) => (vertical ? r.top + r.height / 2 : r.left + r.width / 2);
  const shiftCss = (vertical, px) => (px ? (vertical ? `translateY(${px}px)` : `translateX(${px}px)`) : '');
  const inside = (r, x, y) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
  let hinted = null; // [element, class]: where a tab held out of its row would go
  const hint = (el, cls) => {
    if (hinted && (hinted[0] !== el || hinted[1] !== cls)) hinted[0].classList.remove(hinted[1]);
    hinted = el ? [el, cls] : null;
    el?.classList.add(cls);
  };
  // (the place among those elements a point is at: before the first whose middle is past it, else
  // after the last)
  const slotIn = (els, x) => {
    const el = els.find((y) => x < along(false, y.getBoundingClientRect()));
    return el ? { el, after: false } : els.length ? { el: els[els.length - 1], after: true } : null;
  };
  const down = (e) => {
    const el = e.target.closest('.tab, .tab-group');
    if (!el || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.target.closest('.tab-close, .tab-audio')) return;
    landing?.done(); // (the last one put in its place at once)
    dragged = false;
    drag = { id: el.dataset.id || null, gid: el.dataset.group || null, el, box: el.parentElement, pid: e.pointerId, x0: e.clientX, y0: e.clientY, on: false, out: false, win: false };
  };
  scroll.addEventListener('pointerdown', down);
  T.bar.addEventListener('pointerdown', down);
  const begin = () => {
    const d = drag;
    const tab = d.id && byId(d.id);
    d.vertical = strip.classList.contains('vertical');
    d.main = d.box === scroll;
    d.ids = d.gid ? membersOf(d.gid).map((x) => x.id) : [d.id];
    // (an open folder in vertical tabs folded while its pill moves)
    d.fold = d.vertical && d.gid && d.gid === T.openGroup;
    if (d.fold) T.kids.style.display = 'none';
    d.group = [...d.box.children].filter((x) => x.matches('.tab, .tab-group') && (!d.main || !!byId(x.dataset.id)?.pinned === !!tab?.pinned));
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
    T.bar.classList.add('tab-drag');
  };
  const settle = (d) => {
    if (d.fold) T.kids.style.display = '';
    strip.classList.remove('tab-drag');
    T.bar.classList.remove('tab-drag');
    for (const x of d.group || []) x.style.transform = '';
    d.el.classList.remove('dragging', 'torn');
    d.ghost?.remove();
    hint(null);
  };
  // (out of its row: the gap it leaves stays where it was; a ghost of it follows the pointer, or its
  // window does)
  const goOut = (d, e) => {
    for (const x of d.group) x.style.transform = '';
    hint(null);
    d.into = null;
    d.el.classList.add('torn');
    if (d.ids.length >= T.list.length) {
      d.win = true;
      api.invoke('win:dragStart', e.clientX, e.clientY).catch(() => {});
      return;
    }
    d.ghost = d.el.cloneNode(true);
    d.ghost.classList.remove('dragging', 'torn', 'active', 'open', 'selected');
    d.ghost.classList.add('tab-ghost');
    d.ghost.style.width = `${d.rects[d.from].width}px`;
    d.ghost.style.height = `${d.rects[d.from].height}px`;
    document.body.append(d.ghost);
  };
  const goIn = (d) => {
    d.el.classList.remove('torn');
    d.ghost?.remove();
    d.ghost = null;
    d.slot = null;
    hint(null);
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
    // the window going along with the pointer (all its tabs dragged out): until the pointer is let go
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
    // (the group's row is left upwards at once, for the strip just above it; the strip downwards at
    // once while a group's row is under it)
    const sr = (!d.main && !d.vertical ? T.bar : strip).getBoundingClientRect();
    const below = !d.vertical && d.main && !d.gid && !T.bar.hidden ? 4 : OUT;
    const out = d.vertical ? e.clientX < sr.left - OUT || e.clientX > sr.right + OUT : e.clientY < sr.top - (d.main ? OUT : 4) || e.clientY > sr.bottom + below;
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
      // (where it would go in this window's other row)
      d.slot = null;
      if (!d.vertical && !d.gid) {
        if (!d.main && inside(strip.getBoundingClientRect(), e.clientX, e.clientY)) d.slot = slotIn([...scroll.children].filter((x) => x.matches('.tab:not(.pinned), .tab-group')), e.clientX);
        else if (d.main && !T.bar.hidden && inside(T.bar.getBoundingClientRect(), e.clientX, e.clientY)) d.slot = slotIn([...T.kids.querySelectorAll('.tab')], e.clientX);
      }
      hint(d.slot?.el, d.slot?.after ? 'drop-after' : 'drop-before');
      return;
    }
    // along its row: it follows the pointer within its peers' span, and whichever one's middle it has
    // passed slides into the place it left; over the middle of a group's pill, it would go in there
    const me = d.rects[d.from];
    const first = d.rects[0];
    const last = d.rects[d.rects.length - 1];
    const lo = d.vertical ? first.top - me.top : first.left - me.left;
    const hi = d.vertical ? last.bottom - me.bottom : last.right - me.right;
    const raw = d.vertical ? dy : dx;
    d.el.style.transform = shiftCss(d.vertical, raw < lo ? lo - stretch(lo - raw) : raw > hi ? hi + stretch(raw - hi) : raw);
    // (where the pointer has taken it, not where it is drawn: held at the first or last place its
    // middle is just the end one's, and so the first and last places could not be had)
    const c = along(d.vertical, me) + raw;
    let to = d.from;
    let into = null;
    d.group.forEach((x, j) => {
      if (j === d.from) return;
      const r = d.rects[j];
      if (!d.gid && x.dataset.group) {
        const a = d.vertical ? r.top : r.left;
        const len = d.vertical ? r.height : r.width;
        if (c > a + len * 0.25 && c < a + len * 0.75) {
          into = x;
          x.style.transform = '';
          return;
        }
      }
      const cj = along(d.vertical, r);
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
    d.into = into?.dataset.group || null;
    hint(into, 'drop-into');
  });
  // (let go along its row: it glides from where it is to the place it takes, the others already
  // there; then the strip is drawn again in its new order, which looks just the same)
  const land = (d, then) => {
    const me = d.rects[d.from];
    const r = d.rects[d.to];
    const end = d.to > d.from ? (d.vertical ? r.bottom - me.bottom : r.right - me.right) : d.to < d.from ? (d.vertical ? r.top - me.top : r.left - me.left) : 0;
    let over = false;
    const done = () => {
      if (over) return;
      over = true;
      clearTimeout(timer);
      if (landing?.done === done) landing = null;
      for (const x of d.group) x.style.transition = 'none';
      settle(d);
      requestAnimationFrame(() => d.group.forEach((x) => (x.style.transition = '')));
      then();
    };
    d.el.style.transition = `transform ${LAND}ms var(--ease)`;
    d.el.style.transform = shiftCss(d.vertical, end);
    const timer = setTimeout(done, LAND + 20);
    landing = { done };
  };
  const finish = async (e) => {
    const d = drag;
    if (!d || e.pointerId !== d.pid) return;
    drag = null;
    if (!d.on) return;
    dragged = true;
    if (e.type !== 'pointercancel' && !d.win && !d.out && !d.into) {
      const { from, to } = d;
      land(d, () => to !== from && moveTabs(d.ids, d.group[to].dataset.group || d.group[to].dataset.id, to > from));
      return;
    }
    // (the others back in place at once, before the strip is drawn again in its new order)
    for (const x of d.group) x.style.transition = 'none';
    const slot = d.slot;
    settle(d);
    requestAnimationFrame(() => d.group.forEach((x) => (x.style.transition = '')));
    if (e.type === 'pointercancel') return;
    if (d.win) {
      const target = await api.invoke('win:dragEnd', e.screenX, e.screenY).catch(() => null);
      if (target) await giveAll(target, e.screenX, e.screenY);
      return;
    }
    if (!d.out) {
      if (d.into) addToGroup(d.ids, d.into);
      else if (d.to !== d.from) moveTabs(d.ids, d.group[d.to].dataset.group || d.group[d.to].dataset.id, d.to > d.from);
      return;
    }
    // into this window's other row: out of its group, or into the open one
    const tab = byId(d.id);
    if (slot && tab) {
      tab.group = d.main ? T.openGroup : null;
      moveTabs([d.id], slot.el.dataset.group || slot.el.dataset.id, slot.after);
      return;
    }
    const tabs = d.ids.map(byId).filter(Boolean);
    if (!tabs.length) return;
    const done = await api.invoke('tabs:release', { tabs: payloads(tabs), x: e.screenX, y: e.screenY }).catch(() => '');
    if (done) closeTabs(tabs.map((x) => x.id), { moved: true });
  };
  window.addEventListener('pointerup', finish);
  window.addEventListener('pointercancel', finish);

  // links dropped on the strip open in a tab there (on the open group's row: in that group); files
  // too (from File Explorer, or a download dragged out of Tải xuống gần đây), each in a tab of its own
  for (const box of [scroll, T.bar]) {
    box.addEventListener('dragover', (e) => e.preventDefault());
    box.addEventListener('drop', async (e) => {
      e.preventDefault();
      const inGroup = box === T.bar ? T.openGroup : null;
      const at = inGroup ? undefined : indexAt(e.clientX, e.clientY);
      const paths = [...(e.dataTransfer.files || [])].map((f) => api.pathOf?.(f)).filter(Boolean);
      if (paths.length) {
        const urls = await api.invoke('files:urls', paths).catch(() => []);
        urls.forEach((url, i) => createTab({ url, index: at === undefined ? undefined : at + i, background: i > 0, group: inGroup }));
        return;
      }
      const url = (e.dataTransfer.getData('text/uri-list') || e.dataTransfer.getData('text/plain') || '').split('\n')[0].trim();
      if (/^https?:\/\//i.test(url)) createTab({ url, index: at, group: inGroup });
    });
  }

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

// the place in the list a point on the strip (in the window) is at: before the first tab or group
// whose middle is past it
function indexAt(x, y) {
  if (!T.strip || x == null) return T.list.length;
  const vertical = T.strip.classList.contains('vertical');
  const els = [...T.strip.querySelectorAll('.tabs-scroll > .tab, .tabs-scroll > .tab-group')];
  const el = els.find((el) => {
    const r = el.getBoundingClientRect();
    return vertical ? y < r.top + r.height / 2 : x < r.left + r.width / 2;
  });
  if (!el) return T.list.length;
  const first = el.dataset.group ? membersOf(el.dataset.group)[0] : byId(el.dataset.id);
  return first ? indexOf(first.id) : T.list.length;
}

// every tab of this window given to another one (a window dropped on its strip); this one then closes
async function giveAll(targetId, x, y) {
  const ok = await api.invoke('tabs:sendTo', targetId, T.list.map(tabPayload), x, y, true).catch(() => false);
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

// tabs from another window (or a group reopened from Lịch sử), placed where they were dropped (else
// last), in their groups; the first one shown. A whole window's tabs of no group become a group of
// their own (two or more of them); a tab dropped on the open group's row goes into that group.
api.on('tabs:adopt', ({ tabs, x, y, whole }) => {
  const list = Array.isArray(tabs) ? tabs : [];
  const r = x == null || T.bar.hidden ? null : T.bar.getBoundingClientRect();
  const onRow = r && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom ? T.openGroup : null;
  let at = onRow ? undefined : indexAt(x, y);
  const join = groupJoiner();
  const loose = list.filter((t) => !t.group && !t.pinned);
  let own = null; // (made with its first tab, so it is never an empty group)
  let first = null;
  for (const t of list) {
    const group = t.group ? join(t.group) : t.pinned ? null : whole && loose.length > 1 ? (own ||= newGroup(loose).id) : onRow;
    const tab = createTab({ url: t.url, title: t.title, favicon: t.favicon, pinned: !!t.pinned, history: t.history || null, key: t.key, index: at === undefined ? undefined : at++, background: true, sleeping: !!first, group });
    first ||= tab;
  }
  if (first) activate(first.id);
});
