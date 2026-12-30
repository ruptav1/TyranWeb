'use strict';
// User data: settings, history, bookmarks, downloads list, session and notes.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { app } = require('electron');
const { JsonStore, deepMerge } = require('./store');
const { SETTINGS, BOOKMARKS } = require('./defaults');
const { t } = require('./i18n');
const histquery = require('./histquery');

// TyranWeb's own data (these files, the wallpapers, downloaded characters, extensions...) lives in
// the profile folder (userData) or wherever it was moved to (Settings → Giới thiệu → Thư mục dữ
// liệu), recorded in the profile's data-folder.json. The browser profile itself (sign-ins, cookies,
// site data, caches) always stays in userData. What a move left behind is removed at the next start,
// when nothing has it open any more.
const profile = app.getPath('userData');
const DATA_FOLDER_FILE = path.join(profile, 'data-folder.json');
function dataFolder() {
  let p = null;
  try {
    p = JSON.parse(fs.readFileSync(DATA_FOLDER_FILE, 'utf8'));
  } catch {
    return profile;
  }
  if (Array.isArray(p.leftover)) {
    for (const f of p.leftover) {
      try {
        fs.rmSync(f, { recursive: true, force: true, maxRetries: 3 });
      } catch {
        /* still in use: it stays behind */
      }
    }
    delete p.leftover;
    try {
      if (p.dir) fs.writeFileSync(DATA_FOLDER_FILE, JSON.stringify(p));
      else fs.rmSync(DATA_FOLDER_FILE, { force: true });
    } catch {
      /* the next start tries again */
    }
  }
  return p.dir && fs.existsSync(p.dir) ? p.dir : profile;
}
const dir = dataFolder();
const uid = (p = '') => p + crypto.randomBytes(6).toString('hex');

// (a profile that already has settings is from before languages could be picked: it was Vietnamese)
const existing = fs.existsSync(path.join(dir, 'settings.json'));
const settings = new JsonStore(path.join(dir, 'settings.json'), SETTINGS, { delay: 250 });
if (existing && !settings.data.general.language) settings.data.general.language = 'vi';
// (the bookmarks bar was a switch: on is now "on the new tab page", off stays off)
if ('showBookmarksBar' in settings.data.layout) {
  if (settings.data.layout.showBookmarksBar === false) settings.data.layout.bookmarksBar = 'off';
  delete settings.data.layout.showBookmarksBar;
  settings.save();
}
// (Kiểm tra tệp: only programs, scripts and archives with them inside are scanned now, so "all files"
// means those, as "programs and archives" does)
if (settings.data.general.scanTab === 'all') settings.data.general.scanTab = 'risky';
// (Cloudflare WARP gave way to Tor, main/vpn.js: off until asked for, as Tor is fetched then)
delete settings.data.privacy.warp;
if (settings.data.general.vtUpload === 'all') settings.data.general.vtUpload = 'risky';
// ---- Hồ sơ (profiles: main/profiles.js): which one TyranWeb runs in, chosen before anything opens.
// Each has its own sign-ins and site data (a Chromium partition), history, bookmarks, open tabs and
// window groups, those four sealed with Windows' keys (store.js); the first one's files are the ones
// in the data folder, the others' in profiles/<id>/. Everything else here is shared.
const profilesStore = new JsonStore(path.join(dir, 'profiles.json'), { active: 'default', list: [{ id: 'default', name: 'TyranWeb', avatar: '', created: 0 }] });
// (the first profile, from a version without profiles or a first start: named TyranWeb)
const firstProfile = profilesStore.data.list.find((p) => p.id === 'default');
if (firstProfile && !firstProfile.name) {
  firstProfile.name = 'TyranWeb';
  profilesStore.save();
}
const PROFILE_ID = /^(default|p[0-9a-z]{6,20})$/;
const activeProfile = (() => {
  const want = profilesStore.data.active;
  return PROFILE_ID.test(want) && profilesStore.data.list.some((x) => x.id === want) ? want : 'default';
})();
const profileDir = (id) => (id === 'default' ? dir : path.join(dir, 'profiles', id));
const partitionOf = (id) => (id === 'default' ? 'persist:tyran' : `persist:tyran-${id}`);
// A profile's key: 256 random bits made the first time, kept in its folder (profile.key) wrapped with
// Windows' keys for this account (Electron's safeStorage), only once the app is ready (null before).
// A key file that cannot be opened here (another computer or account) is kept aside and a new key
// made: what it sealed cannot be read anyway (store.js keeps those files aside too).
const KEY_HEAD = 'TYRANWEB-PROFILE-KEY-1';
const profileKeys = new Map();
function profileKey(id) {
  if (profileKeys.has(id)) return profileKeys.get(id);
  const { safeStorage } = require('electron');
  if (!app.isReady() || !safeStorage.isEncryptionAvailable()) return null;
  const f = path.join(profileDir(id), 'profile.key');
  let key = null;
  try {
    const text = fs.readFileSync(f, 'utf8');
    if (text.startsWith(KEY_HEAD)) key = Buffer.from(safeStorage.decryptString(Buffer.from(text.slice(KEY_HEAD.length).trim(), 'base64')), 'base64');
  } catch {
    key = null;
  }
  if (!key || key.length !== 32) {
    if (fs.existsSync(f)) fs.renameSync(f, f + '.unreadable');
    key = crypto.randomBytes(32);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, KEY_HEAD + '\n' + safeStorage.encryptString(key.toString('base64')).toString('base64'));
  }
  profileKeys.set(id, key);
  return key;
}
// a profile's own stores (the one in use, or another one being filled: Chuyển dữ liệu)
function profileStores(id) {
  const d = profileDir(id);
  const seal = () => profileKey(id);
  return {
    history: new JsonStore(path.join(d, 'history.json'), { visits: [] }, { delay: 1500, seal }),
    bookmarks: new JsonStore(path.join(d, 'bookmarks.json'), BOOKMARKS, { seal }),
    session: new JsonStore(path.join(d, 'session.json'), { windows: [] }, { delay: 800, seal }),
    windowHistory: new JsonStore(path.join(d, 'window-history.json'), { items: [] }, { delay: 800, seal }),
    // Tin RSS: the feeds followed, their last items, the items opened (main/feeds.js)
    feeds: new JsonStore(path.join(d, 'feeds.json'), { feeds: [], items: {}, read: [] }, { delay: 1500, seal }),
    // Lịch: the events written, the calendars subscribed to (main/calendar.js)
    calendar: new JsonStore(path.join(d, 'calendar.json'), { events: [], subs: [] }, { delay: 600, seal }),
  };
}
const own = profileStores(activeProfile);
const historyStore = own.history;
const bookmarkStore = own.bookmarks;
const downloadStore = new JsonStore(path.join(dir, 'downloads.json'), { items: [] });
const sessionStore = own.session;
const notesStore = new JsonStore(path.join(dir, 'notes.json'), { text: '', updated: 0 });
const windowStore = new JsonStore(path.join(dir, 'window-state.json'), { bounds: null, maximized: false });
// windows closed (and those open when TyranWeb quit), each with its tabs: Lịch sử → Nhóm tab (windows.js)
const windowHistoryStore = own.windowHistory;
// files scanned, each with Defender's and VirusTotal's verdicts: Lịch sử → Đã quét (filescan.js)
const scanHistoryStore = new JsonStore(path.join(dir, 'scan-history.json'), { items: [] }, { delay: 800 });

const MAX_VISITS = 40000;
const advanced = require('./advanced')(path.join(dir, 'advanced.json'));

const isRecordable = (url) => /^https?:\/\//i.test(url || '');
// (the tab a page was opened in: its lasting key, ui/js/tabs.js; Lịch sử → Theo tab)
const tabKey = (k) => (/^[\w-]{6,40}$/.test(String(k || '')) ? String(k) : '');

const history = {
  add({ url, title, favicon, tab }) {
    if (!isRecordable(url)) return null;
    const visits = historyStore.data.visits;
    const now = Date.now();
    const last = visits[visits.length - 1];
    tab = tabKey(tab);
    if (last && last.url === url && (last.tab || '') === tab && now - last.time < advanced.values['history.mergeMinutes'] * 60000) {
      last.time = now;
      if (title) last.title = title;
      if (favicon) last.favicon = favicon;
    } else {
      visits.push({ id: uid('h'), url, title: title || url, favicon: favicon || '', time: now, ...(tab ? { tab } : {}) });
      if (visits.length > MAX_VISITS) visits.splice(0, visits.length - MAX_VISITS);
    }
    historyStore.save();
    return true;
  },
  update({ url, title, favicon, tab }) {
    const visits = historyStore.data.visits;
    const key = tabKey(tab);
    // A tab can keep playing or navigating while many other tabs add visits.
    // Only use the short lookback when we cannot identify the original tab.
    const oldest = key ? 0 : Math.max(0, visits.length - 30);
    for (let i = visits.length - 1; i >= oldest; i--) {
      if (visits[i].url === url && (!key || visits[i].tab === key)) {
        if (title) visits[i].title = title;
        if (favicon) visits[i].favicon = favicon;
        historyStore.save();
        return true;
      }
    }
    return false;
  },
  query({ text = '', limit = 100, offset = 0 } = {}) {
    const q = text.trim().toLowerCase();
    const visits = historyStore.data.visits;
    const out = [];
    let skipped = 0;
    for (let i = visits.length - 1; i >= 0 && out.length < limit; i--) {
      const v = visits[i];
      if (q && !v.url.toLowerCase().includes(q) && !(v.title || '').toLowerCase().includes(q)) continue;
      if (skipped++ < offset) continue;
      out.push(v);
    }
    return out;
  },
  // Lịch sử's list: the words typed (with or without marks), a site, a time span, an order
  // (main/histquery.js)
  find: (f) => histquery.find(historyStore.data.visits, f),
  // ...the same visits counted per site (Theo trang web)
  domains: (f) => histquery.domains(historyStore.data.visits, f),
  // ...and per tab (Theo tab)
  tabs: (f) => histquery.tabs(historyStore.data.visits, f),
  // ...and taken out, all those matching (the words typed, the site, the time span): how many
  removeWhere(f) {
    const { keep, removed } = histquery.without(historyStore.data.visits, f);
    if (removed) {
      historyStore.data.visits = keep;
      historyStore.save();
    }
    return removed;
  },
  // The address bar's suggestions: each page once, by how often and how lately it was opened.
  suggest: (text, limit = 6) => histquery.suggest(historyStore.data.visits, text, limit),
  topSites(limit = 8) {
    const counts = new Map();
    for (const v of historyStore.data.visits.slice(-5000)) {
      let origin;
      try { origin = new URL(v.url).origin; } catch { continue; }
      const c = counts.get(origin) || { url: origin + '/', title: v.title, favicon: v.favicon, n: 0 };
      c.n++;
      if (v.favicon) c.favicon = v.favicon;
      counts.set(origin, c);
    }
    return [...counts.values()].sort((a, b) => b.n - a.n).slice(0, limit);
  },
  remove(ids) {
    const set = new Set(ids);
    historyStore.data.visits = historyStore.data.visits.filter((v) => !set.has(v.id));
    historyStore.save();
  },
  clear(sinceMs = 0) {
    historyStore.data.visits = sinceMs ? historyStore.data.visits.filter((v) => v.time < sinceMs) : [];
    historyStore.save();
  },
};

const bookmarks = {
  all() {
    // (the two folders of its own, named in the user's language unless renamed)
    const d = bookmarkStore.data;
    return { ...d, folders: d.folders.map((f) => (f.system ? { ...f, name: t(f.name) } : f)) };
  },
  find(url) {
    return bookmarkStore.data.items.find((b) => b.url === url) || null;
  },
  add({ url, title, favicon = '', folder = 'bar' }) {
    const existing = bookmarks.find(url);
    if (existing) return existing;
    const item = { id: uid('b'), url, title: title || url, favicon, folder, created: Date.now() };
    bookmarkStore.data.items.push(item);
    bookmarkStore.save();
    return item;
  },
  update(id, patch) {
    const item = bookmarkStore.data.items.find((b) => b.id === id);
    if (!item) return null;
    for (const k of ['url', 'title', 'favicon', 'folder']) if (k in patch) item[k] = patch[k];
    bookmarkStore.save();
    return item;
  },
  remove(id) {
    bookmarkStore.data.items = bookmarkStore.data.items.filter((b) => b.id !== id);
    bookmarkStore.save();
  },
  move(id, beforeId) {
    const items = bookmarkStore.data.items;
    const from = items.findIndex((b) => b.id === id);
    if (from < 0) return;
    const [item] = items.splice(from, 1);
    const to = beforeId ? items.findIndex((b) => b.id === beforeId) : -1;
    if (to < 0) items.push(item);
    else items.splice(to, 0, item);
    bookmarkStore.save();
  },
  addFolder(name) {
    const folder = { id: uid('f'), name: name || t('Thư mục mới') };
    bookmarkStore.data.folders.push(folder);
    bookmarkStore.save();
    return folder;
  },
  renameFolder(id, name) {
    const f = bookmarkStore.data.folders.find((x) => x.id === id);
    if (f && name) f.name = name;
    bookmarkStore.save();
  },
  removeFolder(id) {
    const f = bookmarkStore.data.folders.find((x) => x.id === id);
    if (!f || f.system) return;
    bookmarkStore.data.folders = bookmarkStore.data.folders.filter((x) => x.id !== id);
    for (const b of bookmarkStore.data.items) if (b.folder === id) b.folder = 'other';
    bookmarkStore.save();
  },
  exportHtml() {
    const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
    const { folders, items } = bookmarkStore.data;
    let html = '<!DOCTYPE NETSCAPE-Bookmark-file-1>\n<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">\n<TITLE>Bookmarks</TITLE>\n<H1>Bookmarks</H1>\n<DL><p>\n';
    for (const f of folders) {
      const own = items.filter((b) => b.folder === f.id);
      html += `  <DT><H3${f.id === 'bar' ? ' PERSONAL_TOOLBAR_FOLDER="true"' : ''}>${esc(f.name)}</H3>\n  <DL><p>\n`;
      for (const b of own) html += `    <DT><A HREF="${esc(b.url)}" ADD_DATE="${Math.floor((b.created || 0) / 1000)}">${esc(b.title)}</A>\n`;
      html += '  </DL><p>\n';
    }
    return html + '</DL><p>\n';
  },
  // Import a Netscape bookmark HTML file (exported by Chrome, Edge, Firefox, Cốc Cốc...).
  importHtml(html) {
    const folder = bookmarks.addFolder(t('Đã nhập ') + new Date().toLocaleDateString(require('./i18n').info().locale));
    const re = /<A\s[^>]*HREF="([^"]+)"[^>]*>([^<]*)<\/A>/gi;
    let m;
    let n = 0;
    const known = new Set(bookmarkStore.data.items.map((b) => b.url));
    const decode = (s) => s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
    while ((m = re.exec(html))) {
      const url = decode(m[1]);
      if (!/^https?:/i.test(url) || known.has(url)) continue;
      known.add(url);
      bookmarkStore.data.items.push({ id: uid('b'), url, title: decode(m[2]) || url, favicon: '', folder: folder.id, created: Date.now() });
      n++;
    }
    bookmarkStore.save();
    return n;
  },
};

const notes = {
  get: () => notesStore.data,
  set(text) {
    notesStore.data = { text: String(text || ''), updated: Date.now() };
    notesStore.save();
  },
};

function updateSettings(patch) {
  deepMerge(settings.data, patch);
  settings.save();
  return settings.data;
}

// (the app is ready: the profile's key can be had; its sealed stores read, plain ones sealed)
function unseal() {
  for (const st of Object.values(own)) st.open();
}

function flushAll() {
  for (const s of [settings, historyStore, bookmarkStore, downloadStore, sessionStore, notesStore, windowStore, windowHistoryStore, scanHistoryStore, profilesStore, own.feeds, own.calendar]) {
    if (s.timer) s.flush();
  }
}

module.exports = {
  advanced,
  dir,
  profile,
  DATA_FOLDER_FILE,
  uid,
  settings,
  updateSettings,
  history,
  historyStore,
  bookmarks,
  bookmarkStore,
  downloadStore,
  sessionStore,
  notes,
  windowStore,
  windowHistoryStore,
  scanHistoryStore,
  feedStore: own.feeds,
  calendarStore: own.calendar,
  flushAll,
  unseal,
  profilesStore,
  activeProfile,
  profileDir,
  partitionOf,
  profileStores,
  PARTITION: partitionOf(activeProfile),
  MAX_VISITS,
};
