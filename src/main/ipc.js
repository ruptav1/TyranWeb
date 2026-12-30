'use strict';
// IPC between the browser UI / internal pages (tyran://) and the main process.
const fs = require('fs');
const path = require('path');
const { app, ipcMain, webContents, BrowserWindow, dialog, clipboard, shell } = require('electron');
const data = require('./data');
const sessions = require('./sessions');
const services = require('./services');
const windows = require('./windows');
const adblock = require('./adblock');
const tabHistory = require('./tabhistory');
const otherSound = require('./othersound');
const { getShortcuts } = require('./shortcuts');
const { SEARCH_ENGINES, SETTINGS } = require('./defaults');
const { t } = require('./i18n');

const SPECTRUM_WORLD = 1077; // (the bar's measuring in tabs: a script world of its own)

const isInternal = (e) => (e.senderFrame?.url || '').startsWith('tyran://');
const isUI = (e) => (e.senderFrame?.url || '').startsWith('tyran://app/');

function broadcast(channel, payload) {
  for (const wc of webContents.getAllWebContents()) {
    if (wc.isDestroyed()) continue;
    if (wc.getURL().startsWith('tyran://')) wc.send(channel, payload);
  }
}

// Register a handler callable from any tyran:// page (UI or internal page).
function handle(channel, fn, { uiOnly = false } = {}) {
  ipcMain.handle(channel, async (event, ...args) => {
    if (uiOnly ? !isUI(event) : !isInternal(event)) throw new Error('Not allowed');
    return fn(event, ...args);
  });
}

// The UI may only drive webviews that live inside its own window.
function guestOf(event, wcId) {
  const wc = webContents.fromId(Number(wcId));
  if (!wc || wc.isDestroyed() || wc.hostWebContents !== event.sender) throw new Error('Unknown tab');
  return wc;
}

let onSettingsChanged = () => {};
let pickLobbyNow = () => {};

function afterSettingsChange(prev) {
  const s = data.settings.data;
  broadcast('settings:changed', s);
  if (s.wallpaper.web?.lobbyPick === 'season' && prev.wallpaper.web?.lobbyPick !== 'season') pickLobbyNow();
  if (prev.privacy.adblockEngine !== s.privacy.adblockEngine) adblock.setMode(s.privacy.adblockEngine);
  // (the ad blocker and the cookie notices' run while Settings or any site's shield wants them)
  const shields = require('./siteshields');
  if (shields.needed('ads', prev.privacy) !== shields.needed('ads', s.privacy)) sessions.setAdblock(shields.needed('ads', s.privacy));
  const perSite = JSON.stringify(prev.privacy.siteShields || {}) !== JSON.stringify(s.privacy.siteShields || {});
  if (perSite || ['blockThirdPartyCookies', 'httpsOnly', 'stripParams', 'debounce', 'deAmp', 'languages', 'safeBrowsing'].some((k) => prev.privacy[k] !== s.privacy[k])) sessions.setPrivacy();
  if (shields.needed('notices', prev.privacy) !== shields.needed('notices', s.privacy)) adblock.setNotices(shields.needed('notices', s.privacy)).catch(() => {});
  if (prev.privacy.webrtc !== s.privacy.webrtc) require('./fingerprint').refreshWebrtc();
  if (JSON.stringify(prev.calendar) !== JSON.stringify(s.calendar)) require('./calendar').settingsChanged(prev); // (Lịch)
  if (JSON.stringify(prev.limits) !== JSON.stringify(s.limits)) require('./limits').apply(); // (Giới hạn tài nguyên)
  if (JSON.stringify(prev.reader) !== JSON.stringify(s.reader)) require('./reader').restyle(); // (Chế độ đọc: its look)
  // (Video ở tab mở nền: 'play' now, the tabs still waiting play)
  if (prev.general.backgroundMedia !== s.general.backgroundMedia && s.general.backgroundMedia === 'play') require('./bgmedia').releaseAll();
  if (prev.wallpaper.type !== s.wallpaper.type || prev.appearance.bg !== s.appearance.bg) windows.applyBackground(s);
  onSettingsChanged(s, prev);
  // another language (Settings → Chung): TyranWeb starts again in it, its tabs restored (the first
  // pick, on the first start, only reloads the window that asked)
  // ...as it does for a see-through window, or back from one (only made so: see windows.js)
  const clear = (x) => x.wallpaper.type === 'transparent';
  if (((prev.general.language && prev.general.language !== s.general.language) || clear(prev) !== clear(s)) && !process.env.TYRAN_SHOT) {
    data.flushAll();
    setTimeout(() => (app.relaunch(), app.exit(0)), 400);
  }
  // a new mouse cursor: every page (the window, its tabs, panels) takes it at once
  if (JSON.stringify(prev.appearance.cursor) !== JSON.stringify(s.appearance.cursor)) {
    const cfg = services.cursorConfig();
    for (const wc of webContents.getAllWebContents()) if (!wc.isDestroyed()) wc.send('cursor:changed', cfg);
  }
}

// the search engines, the ones named in words (Cốc Cốc, Tùy chỉnh) in the user's language
const enginesNamed = () => Object.fromEntries(Object.entries(SEARCH_ENGINES).map(([k, v]) => [k, { ...v, name: t(v.name) }]));

// file:// addresses of the files given that are there (dropped from File Explorer, or a download)
function fileUrls(paths) {
  const { pathToFileURL } = require('url');
  return (Array.isArray(paths) ? paths : [])
    .slice(0, 20)
    .filter((p) => {
      try {
        return typeof p === 'string' && path.isAbsolute(p) && fs.statSync(p).isFile();
      } catch {
        return false;
      }
    })
    .map((p) => pathToFileURL(p).href);
}

function changeSettings(patch) {
  const prev = structuredClone(data.settings.data);
  data.updateSettings(patch);
  afterSettingsChange(prev);
  return data.settings.data;
}

async function capture(wc) {
  const image = await wc.capturePage();
  const dir = path.join(app.getPath('pictures'), 'TyranWeb');
  fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const file = path.join(dir, `TyranWeb-${stamp}.png`);
  fs.writeFileSync(file, image.toPNG());
  clipboard.writeImage(image);
  return file;
}

function safeName(title, ext) {
  const base = String(title || 'trang').replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 80) || 'trang';
  return base + ext;
}

const PIP_SCRIPT = `(() => {
  if (document.pictureInPictureElement) { document.exitPictureInPicture(); return 'exit'; }
  const vids = [...document.querySelectorAll('video')].filter(v => v.readyState > 0);
  vids.sort((a, b) => (b.clientWidth * b.clientHeight) - (a.clientWidth * a.clientHeight));
  const v = vids.find(v => !v.paused) || vids[0];
  if (!v) return 'none';
  v.disablePictureInPicture = false;
  return v.requestPictureInPicture().then(() => 'ok', () => 'fail');
})()`;

function register({ onSettings } = {}) {
  if (onSettings) onSettingsChanged = onSettings;

  // ---- settings ----
  handle('settings:get', () => data.settings.data);
  handle('settings:set', (e, patch) => changeSettings(patch));
  // the ad blocker: the engine in use, and blocking on or off for a page's site (the address bar's
  // shield; on its own list, the rest stays as it is)
  handle('adblock:engine', () => adblock.engine());
  // whether TyranWeb's pages go through Tor right now (the address bar's VPN button), and its state
  // as it changes (the VPN popup, Settings)
  handle('vpn:routed', () => require('./vpn').routed());
  require('./vpn').onRouteChange((on) => broadcast('vpn:routed', on));
  require('./vpn').onChange(() => broadcast('vpn:changed', require('./vpn').state()));
  adblock.onEngineChange((name, asked) => broadcast('adblock:engine', { name, asked }));
  handle('adblock:site', (e, url, on) => {
    const site = adblock.siteOf(String(url || ''));
    if (site && typeof on === 'boolean') {
      const list = (data.settings.data.privacy.adblockOff || []).filter((d) => d !== site);
      changeSettings({ privacy: { adblockOff: on ? list : [...list, site] } });
    }
    return { site, on: !adblock.isOff(String(url || '')), items: require('./siteshields').state(String(url || '')) };
  });
  // one of the shield's switches for the page's site (siteshields.js): its own choice, or none when
  // it is put back to what Settings says; the ad blocker or the cookie notices' ready before the
  // page is loaded again
  handle('shields:set', async (e, url, key, on) => {
    const shields = require('./siteshields');
    const site = adblock.siteOf(String(url || ''));
    if (!site || !shields.KEYS.includes(key) || typeof on !== 'boolean') return null;
    const prev = structuredClone(data.settings.data);
    const all = (data.settings.data.privacy.siteShields ||= {});
    const mine = { ...(all[site] || {}) };
    delete mine[key];
    all[site] = mine;
    if (shields.want(key, url) !== on) mine[key] = on; // (what the site would get without a choice of its own)
    if (!Object.keys(mine).length) delete all[site];
    data.settings.save();
    afterSettingsChange(prev);
    if (key === 'ads') await sessions.setAdblock(shields.needed('ads'));
    if (key === 'notices') await adblock.setNotices(shields.needed('notices'));
    return shields.state(String(url || ''));
  });
  handle('i18n:get', () => require('./i18n').info());
  // NIKKE and Azur Lane, still being tried out, are opened with a password (only its SHA-256 is kept);
  // once given, Settings remembers it
  handle('labs:unlock', (e, password) => {
    const ok = typeof password === 'string' && require('crypto').createHash('sha256').update(password).digest('hex') === 'e5173fd908d33f67f21213c611a1cdcf92819fc920c76e977bd4e4fd23213e45';
    if (ok) changeSettings({ general: { labsUnlocked: true } });
    return ok;
  });
  handle('settings:reset', (e, section) => {
    const prev = structuredClone(data.settings.data);
    if (section && SETTINGS[section]) data.settings.data[section] = structuredClone(SETTINGS[section]);
    else if (!section) data.settings.data = structuredClone(SETTINGS);
    data.settings.save();
    afterSettingsChange(prev);
    return data.settings.data;
  });
  handle('settings:export', async (e) => {
    const win = BrowserWindow.fromWebContents(e.sender.hostWebContents || e.sender);
    const r = await dialog.showSaveDialog(win, { title: t('Xuất theme'), defaultPath: 'tyranweb-theme.json', filters: [{ name: 'JSON', extensions: ['json'] }] });
    if (r.canceled) return false;
    const { appearance, wallpaper, layout, newtab } = data.settings.data;
    fs.writeFileSync(r.filePath, JSON.stringify({ tyranweb: 1, appearance, wallpaper, layout, newtab }, null, 2));
    return r.filePath;
  });
  handle('settings:import', async (e) => {
    const win = BrowserWindow.fromWebContents(e.sender.hostWebContents || e.sender);
    const r = await dialog.showOpenDialog(win, { title: t('Nhập theme'), properties: ['openFile'], filters: [{ name: 'JSON', extensions: ['json'] }] });
    if (r.canceled) return false;
    const json = JSON.parse(fs.readFileSync(r.filePaths[0], 'utf8'));
    if (!json || json.tyranweb !== 1) throw new Error(t('File theme không hợp lệ'));
    const patch = {};
    for (const k of ['appearance', 'wallpaper', 'layout', 'newtab']) if (json[k] && typeof json[k] === 'object') patch[k] = json[k];
    changeSettings(patch);
    return true;
  });
  handle('shortcuts:get', () => getShortcuts(data.settings.data.shortcuts));
  // Any tab's preload may ask for the page-overridable shortcuts (accelerator -> command).
  ipcMain.handle('guest:shortcuts', () => {
    const map = {};
    for (const [id, def] of Object.entries(getShortcuts(data.settings.data.shortcuts))) {
      if (!def.reserved) for (const k of def.keys) map[k] = id;
    }
    return map;
  });
  handle('search:engines', () => enginesNamed());
  handle('search:regionUrl', (e, url, id) => require('./searchregion').regionUrl(String(url || ''), id ? guestOf(e, id) : null), { uiOnly: true });
  ipcMain.handle('search:filter', (e) => {
    if (!e.senderFrame || e.senderFrame !== e.sender.mainFrame) return null;
    return require('./searchregion').filterFor(e.senderFrame.url);
  });

  // ---- history ----
  handle('history:query', (e, q) => data.history.query(q));
  handle('history:suggest', (e, text) => data.history.suggest(text));
  handle('history:top', (e, n) => data.history.topSites(n));
  handle('history:remove', (e, ids) => (data.history.remove(ids), broadcast('history:changed'), true));
  handle('history:clear', (e, since) => (data.history.clear(since), broadcast('history:changed'), true));
  handle('history:add', (e, entry) => data.history.add(entry), { uiOnly: true });
  handle('history:update', (e, entry) => data.history.update(entry), { uiOnly: true });
  // Lịch sử's list: words (with or without marks), a site, a time span, an order; per site; and all
  // those matching deleted (main/histquery.js)
  handle('history:find', (e, f) => data.history.find(f));
  handle('history:domains', (e, f) => data.history.domains(f));
  // ...per tab (Theo tab), the tabs open now among them, and one of those shown
  handle('history:tabs', (e, f) => data.history.tabs(f));
  // ...Tab tự mở: the tabs pages opened by themselves (kept, not loaded) and the sites blocked from
  // opening any (main/popupguard.js)
  const popups = require('./popupguard');
  popups.onChange = (() => {
    let t = null;
    return () => {
      clearTimeout(t);
      t = setTimeout(() => broadcast('popups:changed'), 150);
    };
  })();
  handle('popups:list', (e) => popups.listFor(e.sender));
  handle('popups:remove', (e, id) => popups.remove(e.sender, String(id || '')));
  handle('popups:clear', (e, since) => popups.clear(e.sender, Number(since) || 0));
  handle('popups:block', (e, site) => popups.block(String(site || '')));
  handle('popups:unblock', (e, site) => popups.unblock(String(site || '')));
  handle('tabs:openKeys', () => windows.openTabKeys());
  handle('tabs:focusKey', (e, key) => windows.focusTab(String(key || '')));
  handle('history:removeWhere', (e, f) => {
    const n = data.history.removeWhere(f);
    if (n) broadcast('history:changed');
    return n;
  });

  // ---- Lịch sử tab ẩn danh (main/privhistory.js): written by the incognito tabs, read in Lịch sử →
  // Ẩn danh (the page that opened it with the PIN only), the PIN set in Settings → Ẩn danh
  const privHistory = require('./privhistory');
  const fromPage = (e, page) => {
    if (!new RegExp(`^tyran://${page}(?:[/?#]|$)`).test(e.senderFrame?.url || '')) throw new Error('Not allowed');
  };
  function advancedPage(e) {
    const page = new URL(e.senderFrame.url).hostname;
    if (!['flags', 'config'].includes(page) || e.senderFrame !== e.sender.mainFrame) throw Error('Not allowed');
    return page;
  }
  handle('advanced:edit', (e, key, value) => {
    const result = data.advanced.edit(advancedPage(e), key, value);
    if (key !== undefined) broadcast('advanced:changed', data.advanced.values);
    return result;
  });
  let restarting = false;
  handle('advanced:restart', (e) => {
    if (advancedPage(e) !== 'flags' || !data.advanced.pending() || restarting || process.env.TYRAN_SHOT) return false;
    if (sessions.activeDownloads().length) return false;
    restarting = true;
    app.once('will-quit', () => app.relaunch());
    setImmediate(() => app.quit());
    return true;
  });
  privHistory.onChange = () => broadcast('privhistory:changed');
  handle('privhistory:add', (e, entry) => privHistory.add(entry), { uiOnly: true });
  handle('privhistory:update', (e, entry) => privHistory.update(entry), { uiOnly: true });
  handle('privhistory:status', (e) => privHistory.status(e.sender.id));
  handle('privhistory:unlock', (e, pin) => (fromPage(e, 'history'), privHistory.unlock(e.sender.id, pin)));
  handle('privhistory:lock', (e) => privHistory.lock(e.sender.id));
  // (its tab out of sight: the window says so, as a page in a tab behind others may not know it)
  handle('privhistory:hidden', (e, wcId) => privHistory.hide(guestOf(e, wcId).id), { uiOnly: true });
  handle('privhistory:find', (e, f) => (fromPage(e, 'history'), privHistory.find(e.sender.id, f)));
  handle('privhistory:domains', (e, f) => (fromPage(e, 'history'), privHistory.domains(e.sender.id, f)));
  handle('privhistory:tabs', (e, f) => (fromPage(e, 'history'), privHistory.tabs(e.sender.id, f)));
  handle('privhistory:remove', (e, ids) => (fromPage(e, 'history'), privHistory.remove(e.sender.id, Array.isArray(ids) ? ids : [])));
  handle('privhistory:removeWhere', (e, f) => (fromPage(e, 'history'), privHistory.removeWhere(e.sender.id, f)));
  handle('privhistory:check', (e, pin) => (fromPage(e, 'settings'), privHistory.check(pin)));
  handle('privhistory:setPin', (e, current, next) => (fromPage(e, 'settings'), privHistory.setPin(current, next ?? null)));
  handle('privhistory:reset', (e) => (fromPage(e, 'settings'), privHistory.reset()));

  // ---- bookmarks ----
  const bm = (fn) => (...args) => {
    const r = fn(...args);
    broadcast('bookmarks:changed', data.bookmarks.all());
    return r;
  };
  handle('bookmarks:get', () => data.bookmarks.all());
  handle('bookmarks:add', bm((e, b) => data.bookmarks.add(b)));
  handle('bookmarks:update', bm((e, id, patch) => data.bookmarks.update(id, patch)));
  handle('bookmarks:remove', bm((e, id) => data.bookmarks.remove(id)));
  handle('bookmarks:move', bm((e, id, beforeId) => data.bookmarks.move(id, beforeId)));
  handle('bookmarks:folderAdd', bm((e, name) => data.bookmarks.addFolder(name)));
  handle('bookmarks:folderRename', bm((e, id, name) => data.bookmarks.renameFolder(id, name)));
  handle('bookmarks:folderRemove', bm((e, id) => data.bookmarks.removeFolder(id)));
  handle('bookmarks:export', async (e) => {
    const win = BrowserWindow.fromWebContents(e.sender.hostWebContents || e.sender);
    const r = await dialog.showSaveDialog(win, { title: t('Xuất dấu trang'), defaultPath: 'tyranweb-bookmarks.html', filters: [{ name: 'HTML', extensions: ['html'] }] });
    if (r.canceled) return false;
    fs.writeFileSync(r.filePath, data.bookmarks.exportHtml());
    return r.filePath;
  });
  handle('bookmarks:import', async (e) => {
    const win = BrowserWindow.fromWebContents(e.sender.hostWebContents || e.sender);
    const r = await dialog.showOpenDialog(win, { title: t('Nhập dấu trang (HTML từ Chrome, Edge, Firefox...)'), properties: ['openFile'], filters: [{ name: 'HTML', extensions: ['html', 'htm'] }] });
    if (r.canceled) return 0;
    const n = data.bookmarks.importHtml(fs.readFileSync(r.filePaths[0], 'utf8'));
    broadcast('bookmarks:changed', data.bookmarks.all());
    return n;
  });

  // ---- downloads ----
  handle('downloads:list', () => sessions.downloadsList());
  handle('downloads:action', (e, id, action) => sessions.downloadAction(id, action));
  handle('downloads:drag', (e, id) => sessions.downloadDrag(e.sender, String(id || '')));
  // files dropped on the tabs (from File Explorer, or a download dragged out): their addresses
  handle('files:urls', (e, paths) => fileUrls(paths), { uiOnly: true });
  // Dịch trang (main/translate.js): a tab translated where it is, and its original back
  const translate = require('./translate').register(guestOf);
  handle('translate:start', translate.start, { uiOnly: true });
  handle('translate:stop', translate.stop, { uiOnly: true });
  handle('translate:state', translate.state, { uiOnly: true });
  // Vượt link rút gọn (main/linkskip.js): asked by the pages themselves (preload/webview.js); the
  // toolbar's button asks what a tab's page is, and opens the destination in a window of its own
  require('./linkskip').register();
  // Video ở tab mở nền (main/bgmedia.js): asked by the pages (preload/bgmedia.js), told by the tab strip
  require('./bgmedia').register();
  handle('linkskip:get', (e, wcId) => require('./linkskip').stateOf(guestOf(e, wcId).id), { uiOnly: true });
  handle('win:openUrl', (e, url) => {
    if (typeof url !== 'string' || !/^https?:\/\//i.test(url) || url.length > 8192) return false;
    windows.createWindow({ url });
    return true;
  }, { uiOnly: true });
  // a file dropped on a page that did not take it (preload/webview.js): it opens in that tab, any
  // others in new tabs beside it, as in Chrome
  ipcMain.handle('guest:openFiles', (e, paths) => {
    const guest = e.sender;
    if (!guest.hostWebContents) return false;
    const urls = fileUrls(paths);
    if (!urls.length) return false;
    guest.loadURL(urls[0]);
    for (const url of urls.slice(1)) guest.hostWebContents.send('tab:open', { url, background: true, openerWcId: guest.id });
    return true;
  });
  handle('downloads:clear', () => sessions.clearDownloads());
  // Kiểm tra tệp tải về: the result page (tyran://scan) and the VirusTotal key (Settings)
  handle('scan:get', (e, id) => require('./filescan').details(id));
  handle('scan:recheck', (e, id) => require('./filescan').recheck(String(id || '')));
  // Lịch sử → Đã quét
  handle('scanhistory:list', (e, text) => require('./filescan').historyList(text));
  handle('scanhistory:remove', (e, id) => require('./filescan').historyRemove(String(id || '')));
  handle('scanhistory:clear', (e, since) => require('./filescan').historyClear(since));
  handle('vt:status', () => ({ hasKey: require('./virustotal').hasKey() }));
  handle('vt:setKey', (e, key) => require('./virustotal').setKey(key));
  handle('vt:clearKey', () => require('./virustotal').clearKey());
  handle('downloads:pickDir', async (e) => {
    const win = BrowserWindow.fromWebContents(e.sender.hostWebContents || e.sender);
    const r = await dialog.showOpenDialog(win, { title: t('Chọn thư mục tải xuống'), properties: ['openDirectory', 'createDirectory'] });
    return r.canceled ? null : r.filePaths[0];
  });

  // ---- notes ----
  handle('notes:get', () => data.notes.get());
  handle('notes:set', (e, text) => data.notes.set(text));

  // ---- wallpapers & online services ----
  handle('wallpapers:list', () => services.listWallpapers());
  handle('wallpapers:import', (e) => services.importLocalWallpaper(BrowserWindow.fromWebContents(e.sender.hostWebContents || e.sender)));
  handle('wallpapers:remove', (e, file) => services.removeUserWallpaper(file));
  // ---- Kho nền video (tyran://store: main/livewalls.js), and Sora's shop for it (main/sorashop.js)
  handle('livewalls:page', (e, url) => require('./livewalls').page(url));
  handle('livewalls:download', async (e, item) => {
    const entry = await require('./livewalls').download(e.sender, item);
    broadcast('wallpapers:changed');
    return entry;
  });
  handle('livewalls:cancel', (e, id) => require('./livewalls').cancel(id));
  handle('wallpapers:meta', (e, file, patch) => services.updateUserWallpaper(String(file || ''), patch));
  handle('sorashop:prepare', () => require('./sorashop').prepare());
  // Dọn rác (main/cleaner.js)
  // Truy tìm video (main/sniffer.js): what a tab plays, and downloading one of them
  handle('media:list', (e, wcId) => require('./sniffer').list(guestOf(e, wcId).id), { uiOnly: true });
  handle('media:download', (e, wcId, id, variant) => require('./sniffer').download(guestOf(e, wcId), String(id || ''), Number.isInteger(variant) ? variant : undefined), { uiOnly: true });
  handle('media:probe', (e, wcId, id) => require('./sniffer').probe(guestOf(e, wcId), String(id || '')), { uiOnly: true });
  // Tải từ đường dẫn (main/grab.js): a post's link read (yt-dlp; Pixiv by main/pixiv.js) in the tab's
  // session (its logins), and one of its videos downloaded
  handle('grab:analyze', (e, url, wcId) => require('./grab').analyze(String(url || ''), wcId ? guestOf(e, wcId).session : require('electron').session.fromPartition(require('./sessions').PARTITION)), { uiOnly: true });
  handle('grab:download', (e, token, index, key) => require('./grab').download(String(token || ''), Number(index), String(key || '')), { uiOnly: true });
  handle('grab:ready', () => require('./tools').haveYtdlp(), { uiOnly: true });
  // Tải truyện tranh (main/manga.js): the comic chapter shown in a tab, its pages' small pictures, and
  // downloading it (and the chapters after it)
  handle('manga:scan', (e, wcId, opts) => require('./manga').scan(guestOf(e, wcId), opts || {}), { uiOnly: true });
  handle('manga:thumbs', (e, wcId, urls) => require('./manga').thumbs(guestOf(e, wcId), urls), { uiOnly: true });
  handle('manga:download', (e, wcId, opts) => require('./manga').start(guestOf(e, wcId), opts || {}), { uiOnly: true });
  handle('cleaner:measure', () => require('./cleaner').measure());
  handle('cleaner:clean', (e, what) => require('./cleaner').clean({ app: !!what?.app, temp: !!what?.temp }));
  // Đổi vị trí (main/vpn.js, Tor): its state, where the pages come from, and the user's presses
  handle('vpn:state', () => require('./vpn').state());
  handle('vpn:action', (e, what) => require('./vpn').action(String(what || '')));
  // Web động → Special: interactive web wallpapers on GitHub (main/specials.js)
  handle('specials:search', (e, q, page) => require('./specials').search(q, page));
  handle('specials:inspect', (e, full, branch) => require('./specials').inspect(String(full || ''), String(branch || '')));
  handle('specials:install', async (e, item) => {
    const entry = await require('./specials').install(e.sender, item);
    broadcast('wallpapers:changed');
    return entry;
  });
  handle('specials:cancel', (e, id) => require('./specials').cancel(id));
  handle('wallpapers:search', (e, q) => services.searchWallhaven(q));
  handle('wallpapers:wallhaven', (e, item) => services.downloadWallhaven(item));
  handle('wallpapers:fromUrl', (e, url) => services.downloadImage(url, { source: url }));
  handle('wallpapers:importVideo', (e) => services.importLocalVideo(BrowserWindow.fromWebContents(e.sender.hostWebContents || e.sender)));
  // many at once (files / a folder / a zip), linked folders, and where the wallpapers are kept
  const winOf = (e) => BrowserWindow.fromWebContents(e.sender.hostWebContents || e.sender);
  handle('wallpapers:importMany', (e, kind) => services.importMany(winOf(e), ['files', 'folder', 'zip'].includes(kind) ? kind : 'files'));
  handle('wallpapers:linkFolder', (e) => services.linkFolder(winOf(e)));
  handle('wallpapers:unlinkFolder', (e, id) => services.unlinkFolder(String(id || '')));
  // NIKKE wallpapers: downloaded on request (Settings → Hình nền → Web động → NIKKE)
  const nikke = require('./nikke');
  handle('nikke:list', () => nikke.list());
  handle('nikke:install', async (e, id) => {
    try {
      return await nikke.install(String(id || ''), (p) => broadcast('nikke:progress', { id, ...p }));
    } finally {
      broadcast('nikke:changed');
      nikke.makeCards(() => broadcast('nikke:cards')).catch(() => {});
    }
  });
  // one of her outfits (she comes first when she is not downloaded yet)
  handle('nikke:installOutfit', async (e, id, outfit) => {
    try {
      return await nikke.installOutfit(String(id || ''), String(outfit || ''), (p) => broadcast('nikke:progress', { id: outfit, ...p }));
    } finally {
      broadcast('nikke:changed');
      nikke.makeCards(() => broadcast('nikke:cards')).catch(() => {});
    }
  });
  handle('nikke:removeOutfit', (e, id, outfit) => {
    const ok = nikke.removeOutfit(String(id || ''), String(outfit || ''));
    broadcast('nikke:changed');
    return ok;
  });
  handle('nikke:cancel', () => nikke.cancel());
  // the cards' pictures still missing (Settings asks when it shows them)
  handle('nikke:cards', () => (nikke.makeCards(() => broadcast('nikke:cards')).catch(() => {}), true));
  handle('nikke:remove', (e, id) => {
    const ok = nikke.remove(String(id || ''));
    broadcast('nikke:changed');
    return ok;
  });
  // her backdrop: a picture of the user's (chosen here), or none (only the colour)
  handle('nikke:backdrop', async (e, choose) => {
    const file = choose ? await services.pickImage(winOf(e)) : '';
    if (choose && !file) return null;
    const name = nikke.setBackdrop(file);
    changeSettings({ wallpaper: { web: { nikkeImage: name } } });
    return name;
  });
  // Azur Lane wallpapers: downloaded on request too (Settings → Hình nền → Web động → Azur Lane)
  const azur = require('./azurlane');
  handle('azur:list', () => azur.list());
  handle('azur:install', async (e, id) => {
    try {
      return await azur.install(String(id || ''), (p) => broadcast('azur:progress', { id, ...p }));
    } finally {
      broadcast('azur:changed');
      azur.makeCards(() => broadcast('azur:cards')).catch(() => {});
    }
  });
  handle('azur:cancel', () => azur.cancel());
  handle('azur:remove', (e, id) => {
    const ok = azur.remove(String(id || ''));
    broadcast('azur:changed');
    return ok;
  });
  handle('azur:cards', () => (azur.makeCards(() => broadcast('azur:cards')).catch(() => {}), true));
  handle('azur:tracks', () => azur.tracks());
  handle('azur:music', (e, name) => azur.music(String(name || '')));
  // The computer's signed apps, from the sidebar (only those of the list are ever started)
  const apps = require('./apps');
  apps.init(() => broadcast('apps:changed'));
  handle('apps:list', (e, force) => apps.list(!!force), { uiOnly: true });
  handle('apps:icon', (e, id) => apps.icon(String(id || '')), { uiOnly: true });
  handle('apps:launch', (e, id) => apps.launch(String(id || '')), { uiOnly: true });
  // updates from GitHub Releases (Settings → Giới thiệu → Cập nhật; main/updates.js)
  const updates = require('./updates');
  updates.init((u) => broadcast('update:state', u));
  handle('update:status', () => updates.status());
  handle('update:check', () => updates.check(true));
  handle('update:download', () => updates.download());
  handle('update:install', () => updates.install());
  // "Brave đầy đủ" (Settings → Quyền riêng tư): Brave's engine, built here on request, then in use
  const braveBuild = require('./brave-build');
  braveBuild.cleanup();
  handle('adblock:brave', () => braveBuild.status());
  handle('adblock:braveInstall', async () => {
    await braveBuild.install((p) => broadcast('adblock:braveProgress', p));
    changeSettings({ privacy: { adblockEngine: 'brave-full' } });
    return true;
  });
  handle('adblock:braveCancel', () => braveBuild.cancel());
  // Project SEKAI wallpapers: one outfit at a time, downloaded on request (Settings → Hình nền → Web động)
  const sekai = require('./sekai');
  handle('sekai:list', () => sekai.list());
  handle('sekai:install', async (e, id, outfit) => {
    try {
      return await sekai.install(String(id || ''), String(outfit || ''), (p) => broadcast('sekai:progress', { id, ...p }));
    } finally {
      broadcast('sekai:changed');
      sekai.makeCards(() => broadcast('sekai:cards')).catch(() => {});
    }
  });
  handle('sekai:cancel', () => sekai.cancel());
  handle('sekai:remove', (e, id) => {
    const ok = sekai.remove(String(id || ''));
    broadcast('sekai:changed');
    return ok;
  });
  handle('sekai:cards', () => (sekai.makeCards(() => broadcast('sekai:cards')).catch(() => {}), true));
  // Chrome extensions (Settings → Tiện ích, the toolbar button, the Chrome Web Store bar)
  const ext = require('./extensions');
  handle('ext:list', () => ext.list());
  handle('ext:prepare', (e, raw) => ext.prepare(String(raw || '')));
  handle('ext:cancel', (e, token) => ext.cancel(String(token || '')));
  handle('ext:confirm', (e, token) => ext.confirm(String(token || '')));
  handle('ext:setEnabled', (e, id, on) => ext.setEnabled(String(id || ''), !!on));
  handle('ext:siteAccess', (e, id, on) => ext.setSiteAccess(String(id || ''), !!on));
  handle('ext:remove', (e, id) => ext.remove(String(id || '')));
  handle('ext:checkUpdates', () => ext.checkUpdates());
  handle('ext:update', (e, id) => ext.update(String(id || '')));
  // (from a window's toolbar: its popup opened on that window's tab, Chrome's activeTab for it)
  handle('ext:pages', (e, id) => ext.pages(String(id || ''), e.sender.hostWebContents ? null : (BrowserWindow.fromWebContents(e.sender)?.id ?? null)));
  handle('crx:tabs-state', (e, list) => ext.setTabs(BrowserWindow.fromWebContents(e.sender), list), { uiOnly: true });
  ext.registerBridge(ipcMain);
  handle('ext:addFolder', async (e) => {
    const r = await dialog.showOpenDialog(winOf(e), { title: t('Chọn thư mục tiện ích đã giải nén (có manifest.json)'), properties: ['openDirectory'] });
    return r.canceled ? null : ext.addFolder(r.filePaths[0]);
  });
  // the mouse cursor (Settings → Giao diện): any page's preload, and the window, ask for it
  ipcMain.handle('guest:cursor', () => services.cursorConfig());
  handle('cursor:import', (e) => services.importCursor(winOf(e)));
  // a wallpaper's own music: key (see musicKey in shared/theme.js) -> entry, or null to remove it
  handle('wallpapers:importMusic', (e) => services.importMusic(winOf(e)));

  // ---- the user's own fonts (main/fonts.js): picked or dropped; the first one added is used ----
  const addFonts = (files) => {
    const added = require('./fonts').add(files);
    if (!added.length) return [];
    const a = data.settings.data.appearance;
    changeSettings({ appearance: { customFonts: [...(a.customFonts || []), ...added], font: `"${added[0].family}", "Segoe UI", system-ui, sans-serif` } });
    return [...new Set(added.map((f) => f.family))];
  };
  handle('fonts:pick', async (e) => {
    const r = await dialog.showOpenDialog(winOf(e), { title: t('Chọn phông chữ'), properties: ['openFile', 'multiSelections'], filters: [{ name: t('Phông chữ'), extensions: ['ttf', 'otf', 'ttc', 'woff', 'woff2'] }] });
    return r.canceled ? [] : addFonts(r.filePaths);
  });
  handle('fonts:add', (e, files) => addFonts(Array.isArray(files) ? files.slice(0, 200) : []));
  handle('fonts:remove', (e, family) => {
    const left = require('./fonts').removeFamily(String(family));
    const a = data.settings.data.appearance;
    // (the interface back on the first font when it was using this one)
    const font = a.font.startsWith(`"${family}"`) ? SETTINGS.appearance.font : a.font;
    changeSettings({ appearance: { customFonts: left, font } });
    return true;
  });
  handle('wallpapers:musicLink', (e, url) => services.musicLink(url));
  handle('wallpapers:setMusic', (e, key, entry) => {
    key = String(key || '').slice(0, 2000);
    if (!key) return false;
    changeSettings({ wallpaper: { music: { [key]: null } } }); // (replaced whole, never merged)
    if (entry && typeof entry === 'object') changeSettings({ wallpaper: { music: { [key]: entry } } });
    services.cleanMusic(data.settings.data.wallpaper.music);
    return true;
  });
  // the window's shape, for framing a wallpaper by hand
  handle('wallpapers:frameAspect', (e) => {
    const [w, h] = winOf(e)?.getContentSize() || [16, 9];
    return w / h || 16 / 9;
  });
  handle('wallpapers:openFolder', () => shell.openPath(services.wallpaperFolder()));
  handle('wallpapers:moveFolder', async (e) => {
    const dest = await services.moveWallpaperFolder(winOf(e));
    if (dest && !process.env.TYRAN_SHOT) setTimeout(() => (app.relaunch(), app.exit(0)), 300); // (the app restarts to use it)
    return dest;
  });
  services.watchLinked(() => broadcast('wallpapers:changed'));
  handle('wallpapers:videoFromUrl', (e, url) => services.downloadVideo(String(url || '')));
  handle('wallpapers:importWeb', (e) => services.importLiveWallpaper(BrowserWindow.fromWebContents(e.sender.hostWebContents || e.sender)));
  // Settings → Giới thiệu → Sao lưu / Khôi phục (backup.js)
  const testFile = (f) => (process.env.TYRAN_SHOT && typeof f === 'string' ? f : undefined); // (headless tests only)
  handle('backup:make', (e, f) => require('./backup').make(BrowserWindow.fromWebContents(e.sender.hostWebContents || e.sender), !!data.settings.data.general.backupMedia, testFile(f)));
  handle('backup:restore', (e, f) => require('./backup').restore(BrowserWindow.fromWebContents(e.sender.hostWebContents || e.sender), testFile(f)));
  handle('wallpapers:removeWeb', (e, id) => services.removeLiveWallpaper(String(id || '')));
  handle('wallpapers:baModels', () => services.blueArchiveModels());
  handle('balobby:song', () => require('./balobby').song());
  // a lobby chosen by itself (Settings → Chọn sảnh khi mở app → Theo mùa và giờ): at the turn of day
  // and night, or of a season, another one that fits, unless a lobby was chosen by hand since
  // (now: just switched to it)
  const autoLobby = async (now) => {
    const w = data.settings.data.wallpaper;
    if (w.type !== 'web' || w.web?.preset !== 'bluearchive' || w.web.lobbyPick !== 'season' || (!now && w.web.autoPeriod === services.lobbyPeriod())) return;
    const key = await services.pickLobby(w.web).catch(() => '');
    if (key) changeSettings({ wallpaper: { web: { model: key, autoPeriod: services.lobbyPeriod() } } });
  };
  setInterval(autoLobby, 60e3);
  pickLobbyNow = () => autoLobby(true);
  handle('wallpapers:baPicture', (e, key) => services.baPictureBytes(String(key || '')), { uiOnly: true });
  handle('wallpapers:baBrightness', () => services.baBrightness(), { uiOnly: true });
  handle('wallpapers:baSaveBrightness', (e, found) => services.saveBaBrightness(found), { uiOnly: true });
  handle('wallpapers:baBroken', (e, key, counts) => services.blueArchiveBroken(String(key), counts !== false), { uiOnly: true });
  handle('wallpapers:baWorks', (e, key) => services.blueArchiveWorks(String(key)), { uiOnly: true });
  handle('wallpapers:baNames', (e, list) => services.saveBlueArchiveNames(list), { uiOnly: true });
  handle('wallpapers:liveUrl', (e, web) => services.liveUrl(web), { uiOnly: true });
  handle(
    'wallpaper:savePreview',
    async (e, wcId, key) => {
      const wc = guestOf(e, wcId);
      if (wc.session !== sessions.wallpaper()) throw new Error('Not a wallpaper');
      const url = await services.saveBlueArchivePreview(wc, String(key || ''));
      broadcast('ba:preview', { key, url });
      return url;
    },
    { uiOnly: true }
  );
  // Last frame of a live wallpaper, shown in its place while the page is paused.
  handle(
    'wallpaper:snapshot',
    async (e, wcId) => {
      const wc = guestOf(e, wcId);
      if (wc.session !== sessions.wallpaper()) throw new Error('Not a wallpaper');
      try {
        return 'data:image/jpeg;base64,' + (await wc.capturePage()).toJPEG(88).toString('base64');
      } catch {
        return null; // nothing to capture yet (or shutting down)
      }
    },
    { uiOnly: true }
  );
  handle('anime:today', (e, genre) => services.animeOfTheDay(genre));
  // Thời tiết (main/weather.js): places named like the words typed, the forecast of the one picked
  handle('weather:places', (e, q) => require('./weather').places(String(q || ''), require('./i18n').current().split('-')[0]));
  handle('weather:forecast', () => require('./weather').forecast());
  // Hồ sơ (main/profiles.js) and Chuyển dữ liệu from other browsers (main/browserimport.js): only
  // the Settings page asks
  const profiles = require('./profiles');
  profiles.onChange = () => broadcast('profiles:changed');
  handle('profiles:list', (e) => (fromPage(e, 'settings'), profiles.list()));
  handle('profiles:create', (e, name) => (fromPage(e, 'settings'), profiles.create({ name: String(name || '') })));
  handle('profiles:rename', (e, id, name) => (fromPage(e, 'settings'), profiles.rename(String(id || ''), String(name || ''))));
  handle('profiles:avatar', (e, id) => (fromPage(e, 'settings'), profiles.pickAvatar(BrowserWindow.fromWebContents(e.sender.hostWebContents || e.sender), String(id || ''))));
  handle('profiles:avatarClear', (e, id) => (fromPage(e, 'settings'), profiles.clearAvatar(String(id || ''))));
  handle('profiles:remove', (e, id) => (fromPage(e, 'settings'), profiles.remove(String(id || ''))));
  handle('profiles:use', (e, id) => (fromPage(e, 'settings'), profiles.use(String(id || ''))));
  handle('import:detect', (e) => (fromPage(e, 'settings'), require('./browserimport').detect()));
  handle('import:run', (e, browser, profile, what) => {
    fromPage(e, 'settings');
    const w = what && typeof what === 'object' ? what : {};
    return require('./browserimport').importFrom(String(browser || ''), String(profile || ''), { bookmarks: !!w.bookmarks, history: !!w.history, cookies: !!w.cookies });
  });
  handle('suggest', (e, text) => services.suggest(String(text || '')));

  // ---- privacy ----
  handle('data:clear', async (e, opts) => {
    await sessions.clearBrowsingData(opts);
    broadcast('history:changed');
    if (opts?.history) broadcast('closed:cleared');
    return true;
  });
  handle('perm:reset', (e, origin) => {
    const prev = structuredClone(data.settings.data);
    delete data.settings.data.sitePermissions[origin];
    data.settings.save();
    afterSettingsChange(prev);
    return true;
  });
  handle('app:info', () => ({
    version: app.getVersion(),
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
    userData: data.dir,
    aiCutoff: services.AI_CUTOFF,
  }));
  handle('data:move', async (e) => {
    const dest = await services.moveData(winOf(e), (p) => broadcast('data:progress', p));
    if (dest && !process.env.TYRAN_SHOT) setTimeout(() => (app.relaunch(), app.exit(0)), 300); // (the app restarts to use it)
    return dest;
  });
  handle('app:openPath', (e, which) => {
    const target = which === 'screenshots' ? path.join(app.getPath('pictures'), 'TyranWeb') : which === 'userData' ? data.dir : null;
    if (target) {
      fs.mkdirSync(target, { recursive: true });
      shell.openPath(target);
    }
  });

  // ---- UI-only: windows, tabs, guests ----
  handle('win:init', (e) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    const entry = windows.windows.get(win.id);
    const initial = entry?.initial || {};
    entry && (entry.initial = {});
    return {
      winId: win.id,
      private: !!entry?.private,
      restore: initial.restore || null,
      url: initial.url || null,
      closed: initial.closed ? data.sessionStore.data.closed || [] : [],
      otherAudio: otherSound.isOther(),
      settings: data.settings.data,
      advanced: data.advanced.values,
      shortcuts: getShortcuts(data.settings.data.shortcuts),
      engines: enginesNamed(),
      partition: data.PARTITION, // (the profile in use: its sign-ins and site data)
      state: windows.state(win),
    };
  }, { uiOnly: true });
  handle('win:placement', (e) => windows.placement(BrowserWindow.fromWebContents(e.sender)), { uiOnly: true });
  handle('desktop:wallpaper', () => require('./desktop').desktopWallpaper());

  handle('win:action', (e, action) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    switch (action) {
      case 'minimize': win.minimize(); break;
      case 'maximize': win.isMaximized() ? win.unmaximize() : win.maximize(); break;
      case 'close': win.close(); break;
      // (its tabs went to another window: not a group for Lịch sử → Nhóm tab)
      case 'closeMoved': { const entry = windows.windows.get(win.id); if (entry) entry.noHistory = true; win.close(); break; }
      case 'fullscreen': win.setFullScreen(!win.isFullScreen()); break;
      case 'leaveFullscreen': if (win.isFullScreen()) win.setFullScreen(false); break;
      case 'new': windows.createWindow(); break;
      case 'private': windows.createWindow({ isPrivate: true }); break;
      case 'uiDevtools': e.sender.openDevTools({ mode: 'detach' }); break;
      case 'quit': app.quit(); break;
    }
    return windows.state(win);
  }, { uiOnly: true });

  handle('win:chrome', (e, opts) => windows.applyChrome(BrowserWindow.fromWebContents(e.sender), opts), { uiOnly: true });

  // (an open tab's history is read from its page; a sleeping one sends the one it keeps)
  const liveTab = (e, wcId) => {
    try {
      return wcId ? guestOf(e, wcId) : null;
    } catch {
      return null;
    }
  };
  // (a tab's lasting key: Lịch sử → Theo tab)
  const keyOf = (t) => (/^[\w-]{6,40}$/.test(String(t?.key || '')) ? { key: t.key } : {});
  // (the group a tab is in: its id in its window, its name and colour)
  const groupOf = (t) => {
    const g = t?.group;
    return g && typeof g === 'object' && /^[\w-]{1,40}$/.test(String(g.id || '')) ? { group: { id: String(g.id), name: String(g.name || '').slice(0, 60), color: String(g.color || '').slice(0, 12) } } : {};
  };
  handle('session:update', (e, tabs, active) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    const clean = (Array.isArray(tabs) ? tabs : [])
      .filter((t) => t && typeof t.url === 'string')
      .slice(0, 300)
      .map((t) => {
        const wc = liveTab(e, t.wcId);
        const history = wc ? tabHistory.read(wc) : tabHistory.clean(t.history);
        return { url: t.url, title: String(t.title || ''), favicon: String(t.favicon || ''), pinned: !!t.pinned, ...keyOf(t), ...groupOf(t), ...(wc ? { wcId: wc.id } : {}), ...(history ? { history } : {}) };
      });
    windows.updateSession(win.id, clean, active | 0);
  }, { uiOnly: true });
  handle('tabs:history', (e, wcId) => tabHistory.read(liveTab(e, wcId)), { uiOnly: true });
  handle('tabs:stash', (e, token, history) => tabHistory.stash(String(token), history), { uiOnly: true });

  // ---- tabs between windows, as in Chrome: a tab dragged out of its strip goes to the window whose
  // strip it is dropped on, else into a window of its own where it is dropped; a window dragged (by
  // its title bar, or by its only tab) onto another window's strip gives it its tabs
  const tabsOf = (e, tabs) =>
    (Array.isArray(tabs) ? tabs : [])
      .filter((t) => t && typeof t.url === 'string')
      .slice(0, 300)
      .map((t) => {
        const wc = liveTab(e, t.wcId);
        const history = wc ? tabHistory.read(wc) : tabHistory.clean(t.history);
        return { url: t.url.slice(0, 8192), title: String(t.title || '').slice(0, 500), favicon: String(t.favicon || '').slice(0, 100000), pinned: !!t.pinned, ...keyOf(t), ...groupOf(t), ...(history ? { history } : {}) };
      });
  const entryOf = (e) => windows.windows.get(BrowserWindow.fromWebContents(e.sender)?.id);
  handle('win:strip', (e, r) => {
    const entry = entryOf(e);
    const n = (v) => Math.round(Number(v) || 0);
    if (entry) entry.strip = r ? { x: n(r.x), y: n(r.y), w: n(r.w), h: n(r.h) } : null;
  }, { uiOnly: true });
  // (→ 'moved': into that window, 'window': a window of its own; the sender then closes those tabs.
  // fresh: into a new window whatever is there)
  handle('tabs:release', (e, { tabs, x, y, fresh } = {}) => {
    const src = BrowserWindow.fromWebContents(e.sender);
    const entry = windows.windows.get(src.id);
    const list = tabsOf(e, tabs);
    if (!list.length) return '';
    const at = { x: Number(x) || 0, y: Number(y) || 0 };
    const target = fresh ? null : windows.stripAt(at, src.id, !!entry?.private);
    if (target) {
      windows.adopt(target, list, at);
      return 'moved';
    }
    const b = src.getBounds();
    const w = src.isMaximized() ? Math.round(b.width * 0.7) : b.width;
    const h = src.isMaximized() ? Math.round(b.height * 0.75) : b.height;
    windows.createWindow({ isPrivate: !!entry?.private, restore: { tabs: list, active: 0 }, bounds: { x: Math.round(at.x - Math.min(160, w / 3)), y: Math.round(at.y - 18), width: w, height: h } });
    return 'window';
  }, { uiOnly: true });
  // (whole: all of the sender's tabs, its window going: those of no group become one there)
  handle('tabs:sendTo', (e, targetId, tabs, x, y, whole) => {
    const entry = entryOf(e);
    const target = windows.windows.get(Number(targetId));
    if (!target || target.win.isDestroyed() || !!target.private !== !!entry?.private) return false;
    windows.adopt(target, tabsOf(e, tabs), x == null ? null : { x: Number(x), y: Number(y) }, !!whole);
    return true;
  }, { uiOnly: true });
  // the only tab of a window dragged out of its strip: the window follows the pointer
  handle('win:dragStart', (e, gx, gy) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    const entry = windows.windows.get(win.id);
    if (!entry) return;
    let grab = { x: Number(gx) || 0, y: Number(gy) || 0 };
    if (win.isMaximized()) {
      const wide = win.getContentBounds().width;
      win.unmaximize();
      grab = { x: Math.round(grab.x * (win.getContentBounds().width / wide)), y: grab.y };
    }
    const b = win.getBounds();
    const c = win.getContentBounds();
    entry.drag = { grab, edge: { x: c.x - b.x, y: c.y - b.y } };
  }, { uiOnly: true });
  handle('win:dragMove', (e, x, y) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    const d = windows.windows.get(win.id)?.drag;
    if (d) win.setPosition(Math.round(Number(x) - d.grab.x - d.edge.x), Math.round(Number(y) - d.grab.y - d.edge.y));
  }, { uiOnly: true });
  // (→ the window whose strip the pointer is over, if any)
  handle('win:dragEnd', (e, x, y) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    const entry = windows.windows.get(win.id);
    if (!entry) return null;
    setTimeout(() => entry && (entry.drag = null), 300); // (its last 'moved' is not a drop of its own)
    return windows.stripAt({ x: Number(x) || 0, y: Number(y) || 0 }, win.id, entry.private)?.win.id ?? null;
  }, { uiOnly: true });

  // ---- Lịch sử → Nhóm tab: the windows closed (windows.js), reopened whole; and the groups of tabs
  // closed (Đóng nhóm), reopened as a group in the window used last
  windows.onGroupsChange(() => broadcast('winhistory:changed'));
  handle('winhistory:list', () => (data.windowHistoryStore.data.items || []).map((g) => ({ id: g.id, at: g.at, active: g.active, ...(g.group ? { group: g.group } : {}), tabs: g.tabs.map((t) => ({ url: t.url, title: t.title, favicon: t.favicon })) })));
  handle('winhistory:addGroup', (e, { tabs } = {}) => {
    if (entryOf(e)?.private) return false;
    const list = tabsOf(e, tabs);
    const meta = list[0]?.group;
    if (!list.length || !meta) return false;
    windows.recordGroup({ tabs: list, active: 0 }, { name: meta.name, color: meta.color });
    return true;
  }, { uiOnly: true });
  handle('winhistory:open', (e, id) => {
    const g = (data.windowHistoryStore.data.items || []).find((x) => x.id === id);
    if (!g) return false;
    const open = new Set(windows.openTabKeys());
    const tabs = g.tabs.map(({ key, ...t }) => (key && !open.has(key) ? { ...t, key } : t));
    const last = g.group && [...windows.windows.values()].filter((w) => !w.private && !w.win.isDestroyed()).sort((a, b) => (b.focusedAt || 0) - (a.focusedAt || 0))[0];
    if (last) windows.adopt(last, tabs, null);
    else windows.createWindow({ restore: { tabs, active: g.active | 0 } });
    return true;
  });
  handle('winhistory:remove', (e, id) => {
    const store = data.windowHistoryStore;
    store.data.items = (store.data.items || []).filter((x) => x.id !== id);
    store.save();
    broadcast('winhistory:changed');
    return true;
  });
  handle('winhistory:clear', (e, since) => {
    const store = data.windowHistoryStore;
    const from = Number(since) || 0;
    store.data.items = from ? (store.data.items || []).filter((x) => x.at < from) : [];
    store.save();
    broadcast('winhistory:changed');
    return true;
  });
  handle('closed:add', (e, tab) => {
    if (!tab || typeof tab.url !== 'string' || !/^[\w-]{1,80}$/.test(String(tab.id))) return;
    const history = tabHistory.clean(tab.history);
    const keep = { id: String(tab.id), url: tab.url.slice(0, 8192), title: String(tab.title || '').slice(0, 500), favicon: String(tab.favicon || '').slice(0, 100000), index: Math.max(0, tab.index | 0), pinned: !!tab.pinned, ...keyOf(tab), ...(history ? { history } : {}) };
    windows.addClosed(BrowserWindow.fromWebContents(e.sender).id, keep);
  }, { uiOnly: true });
  handle('closed:remove', (e, id) => windows.removeClosed(String(id)), { uiOnly: true });
  // the new tab page's music: its own players' pages, and whether it is meant to play (othersound.js)
  handle('audio:mine', (e, wcId) => otherSound.markMine(guestOf(e, wcId)), { uiOnly: true });
  handle('audio:listen', (e, on) => otherSound.listen(e.sender, !!on), { uiOnly: true });
  // Thanh nhạc → Nhận cả âm thanh từ tab khác: the levels of this window's tab that makes sound,
  // measured in a world of its own in the page (the page cannot see or change it); undefined: no tab
  // makes sound. The measuring code is the bar's own (visualizer.js spectrumHook), given once.
  let spectrumCode = '';
  handle('spectrum:code', (e, code) => (spectrumCode = String(code || '')), { uiOnly: true });
  handle('spectrum:tab', async (e, n) => {
    const wc = otherSound.audibleGuest(e.sender);
    if (!wc) return undefined;
    n = Math.max(1, Math.min(128, n | 0));
    const run = (code) => wc.executeJavaScriptInIsolatedWorld(SPECTRUM_WORLD, [{ code }]).catch(() => null);
    let v = await run(`typeof window.__tyranSpectrum === 'function' ? window.__tyranSpectrum(${n}) : 'install'`);
    if (v === 'install' && spectrumCode) v = await run(`(${spectrumCode})()(${n})`);
    return Array.isArray(v) ? v.slice(0, n).map((x) => Math.max(0, Math.min(255, Number(x) | 0))) : null;
  }, { uiOnly: true });

  handle('perm:respond', (e, id, allow, remember) => sessions.respondPermission(id, allow, remember), { uiOnly: true });
  handle('share:respond', (e, id, sourceId, audio) => sessions.respondShare(String(id), String(sourceId || ''), !!audio), { uiOnly: true });
  handle('adblock:count', (e, wcId) => adblock.getCount(Number(wcId)), { uiOnly: true });
  // HTTPS-only: a page that could not be reached over https:// (the tab's error page offers http://)
  handle('privacy:httpUrl', (e, url) => require('./privacy').httpUrl(String(url || '')), { uiOnly: true });
  // Lịch (main/calendar.js): what happens in a span, the next week (the new tab page's card); the
  // user's events (the sidebar); the calendars subscribed to (Settings)
  const cal = () => require('./calendar');
  handle('calendar:range', (e, from, to) => cal().range(from, to));
  handle('calendar:upcoming', () => cal().upcoming());
  handle('calendar:state', () => cal().state());
  handle('calendar:save', (e, ev) => cal().saveEvent(ev), { uiOnly: true });
  handle('calendar:delete', (e, id) => cal().deleteEvent(String(id || '')), { uiOnly: true });
  handle('calendar:subAdd', (e, url, name) => cal().addSub(url, name));
  handle('calendar:subSet', (e, id, patch) => cal().setSub(String(id || ''), patch));
  handle('calendar:subRemove', (e, id) => cal().removeSub(String(id || '')));
  handle('calendar:refresh', () => cal().refresh(true));
  // Tin RSS (main/feeds.js): the feeds followed and their items; a feed fetched
  handle('feeds:get', () => require('./feeds').get(), { uiOnly: true });
  handle('feeds:set', (e, patch) => require('./feeds').set(patch), { uiOnly: true });
  handle('feeds:fetch', (e, url) => require('./feeds').fetchFeed(String(url || '')), { uiOnly: true });
  // Giới hạn tài nguyên (main/limits.js): the RAM TyranWeb uses now (Settings); the tabs a window shows
  handle('limits:usage', () => require('./limits').usage());
  handle('limits:shown', (e, ids) => require('./limits').setShown(e.sender, ids), { uiOnly: true });
  // Chế độ đọc (main/reader.js)
  handle('reader:open', (e, wcId) => require('./reader').open(guestOf(e, wcId)), { uiOnly: true });
  handle('reader:able', (e, wcId) => require('./reader').ableOf(guestOf(e, wcId).id), { uiOnly: true });
  handle('safe:kind', (e, url) => require('./safebrowse').stoppedKind(String(url || '')), { uiOnly: true });
  handle('safe:allow', (e, url) => require('./safebrowse').allow(String(url || '')), { uiOnly: true });
  handle('privacy:allowHttp', (e, url) => require('./privacy').allowHttp(String(url || '')), { uiOnly: true });
  handle('clipboard:write', (e, text) => clipboard.writeText(String(text)), { uiOnly: true });

  handle('wc:action', async (e, wcId, action, arg = {}) => {
    const wc = guestOf(e, wcId);
    const win = BrowserWindow.fromWebContents(e.sender);
    switch (action) {
      case 'capture':
        return capture(wc);
      // (as a whole page with its files as before, or one MHTML file, a PDF, a picture: main/saveas.js)
      case 'savePage':
        return require('./saveas').savePage(win, wc, path.join(app.getPath('downloads'), safeName(wc.getTitle(), '.html')));
      case 'pdf': {
        const r = await dialog.showSaveDialog(win, { title: t('Lưu thành PDF'), defaultPath: path.join(app.getPath('downloads'), safeName(wc.getTitle(), '.pdf')), filters: [{ name: 'PDF', extensions: ['pdf'] }] });
        if (r.canceled) return false;
        fs.writeFileSync(r.filePath, await wc.printToPDF({ printBackground: true }));
        return r.filePath;
      }
      case 'copyImageAt':
        wc.copyImageAt(arg.x | 0, arg.y | 0);
        return true;
      case 'download':
        if (/^(https?|data|blob):/i.test(arg.url || '')) wc.downloadURL(arg.url);
        return true;
      // Lưu ảnh thành… / Lưu video thành… / Lưu âm thanh thành…: in the type picked (main/saveas.js)
      case 'saveMediaAs':
        return require('./saveas').saveMedia(win, wc, { url: String(arg.url || ''), kind: String(arg.kind || ''), to: String(arg.to || '').toLowerCase() });
      // what that picture, video or sound is (its menu's name and the types it lists)
      case 'mediaInfo':
        return require('./saveas').mediaInfo(wc, { url: String(arg.url || ''), kind: String(arg.kind || '') });
      case 'pip':
        return wc.executeJavaScript(PIP_SCRIPT, true);
      case 'wallpaperFromImage': {
        const w = await services.downloadImage(arg.url, { source: wc.getURL() });
        changeSettings({ wallpaper: { type: 'image', image: w.url } });
        return w;
      }
      case 'resetAdblockCount':
        adblock.resetCount(wc.id);
        return 0;
      default:
        throw new Error('Unknown action ' + action);
    }
  }, { uiOnly: true });
}

module.exports = { register, broadcast, changeSettings };
