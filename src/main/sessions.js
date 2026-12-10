'use strict';
// Browsing sessions (normal + private): user agent, permissions, downloads, privacy headers.
const fs = require('fs');
const path = require('path');
const { app, session, BrowserWindow, webContents, shell, dialog, desktopCapturer, nativeImage } = require('electron');
const data = require('./data');
const protocol = require('./protocol');
const adblock = require('./adblock');
const privacy = require('./privacy');
const { step } = require('./webrequest');

const PARTITION = data.PARTITION; // (the profile in use: main/profiles.js)
const PRIVATE_PARTITION = 'tyran-private';
// Live (web page) wallpapers run in their own session: no tyran://, no permissions, no downloads.
const WALLPAPER_PARTITION = 'persist:tyran-wallpaper';

// Everything else (incl. third-party cookie access requested by embedded iframes) is denied.
const ASK = new Set(['media', 'geolocation', 'notifications', 'midi', 'midiSysex', 'clipboard-read', 'idle-detection', 'openExternal', 'speaker-selection', 'window-management']);
// (sharing the screen asks in its own picker: see setupScreenShare)
const ALWAYS = new Set(['fullscreen', 'clipboard-sanitized-write', 'pointerLock', 'keyboardLock', 'display-capture']);

let broadcast = () => {};
const pendingPermissions = new Map();
const liveDownloads = new Map();

function cleanUserAgent(ua) {
  return ua.replace(/\s(tyranweb|TyranWeb|Electron)\/\S+/g, '');
}

// Google refuses to sign in from a browser it takes for an embedded one. On its sign-in pages the
// user agent loses the Chrome version ("Chrome/152.0.x.y" -> "Chrome"), as Ferdium (an Electron app)
// does; main.js switches it once a page there has loaded.
const GOOGLE_SIGNIN = /^https:\/\/accounts\.google\.com(\/|$)/i;
const isGoogleSignIn = (url) => GOOGLE_SIGNIN.test(url || '');
const googleSignInUserAgent = (ua) => ua.replace(/Chrome\/[\d.]+/, 'Chrome');

function originOf(url) {
  try {
    return new URL(url).origin;
  } catch {
    return url || '';
  }
}

function hostWindowOf(wc) {
  const host = wc.hostWebContents || wc;
  return BrowserWindow.fromWebContents(host) || BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0];
}

function setupPermissions(ses, isPrivate) {
  ses.setPermissionRequestHandler((wc, permission, callback, details) => {
    if (ALWAYS.has(permission)) return callback(true);
    // (sharing the screen asks for 'media' with no device in it: the picker is where it is asked)
    if (permission === 'media' && !details.mediaTypes?.length) return callback(true);
    if (!ASK.has(permission)) return callback(false);
    const origin = originOf(details.requestingUrl || wc.getURL());
    if (permission === 'openExternal') {
      // Asked every time: an external app is about to be launched.
      return ask(wc, origin, permission, details, callback, isPrivate);
    }
    const saved = data.settings.data.sitePermissions[origin]?.[permission];
    if (saved === 'allow') return callback(true);
    if (saved === 'deny') return callback(false);
    ask(wc, origin, permission, details, callback, isPrivate);
  });
  ses.setPermissionCheckHandler((wc, permission, requestingOrigin) => {
    if (ALWAYS.has(permission)) return true;
    const saved = data.settings.data.sitePermissions[originOf(requestingOrigin)]?.[permission];
    return saved === 'allow';
  });
}

function ask(wc, origin, permission, details, callback, isPrivate) {
  const win = hostWindowOf(wc);
  if (!win) return callback(false);
  const id = data.uid('p');
  pendingPermissions.set(id, { callback, origin, permission, isPrivate });
  win.webContents.send('perm:request', {
    id,
    wcId: wc.id,
    origin,
    permission,
    mediaTypes: details.mediaTypes || [],
    externalURL: details.externalURL || '',
    private: !!isPrivate, // (an incognito tab or window: nothing is remembered)
  });
}

function respondPermission(id, allow, remember) {
  const p = pendingPermissions.get(id);
  if (!p) return;
  pendingPermissions.delete(id);
  if (remember && !p.isPrivate && p.permission !== 'openExternal') {
    const all = data.settings.data.sitePermissions;
    all[p.origin] = { ...(all[p.origin] || {}), [p.permission]: allow ? 'allow' : 'deny' };
    data.settings.save();
    broadcast('settings:changed', data.settings.data);
  }
  p.callback(!!allow);
}

// ---------- sharing the screen ----------
// A page that asks to share the screen (getDisplayMedia: a Discord stream, a video call) gets a
// screen or a window the user picks in TyranWeb's picker (as Chrome asks; ui/js/prompts.js), with
// the computer's sound when the page asked for sound and the user leaves it on (Windows: all that
// plays, 'loopback'). Electron refuses every such request without this.
const pendingShares = new Map();
function setupScreenShare(ses, isPrivate) {
  ses.setDisplayMediaRequestHandler(async (request, callback) => {
    const wc = request.frame ? webContents.fromFrame(request.frame) : null;
    const win = wc && hostWindowOf(wc);
    if (!win) return callback({});
    let sources;
    try {
      sources = await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 320, height: 180 }, fetchWindowIcons: true });
    } catch {
      return callback({});
    }
    // ...and the window's tabs, each a picture of it as it is now (the UI keeps the tabs among them)
    const tabs = webContents.getAllWebContents().filter((t) => !t.isDestroyed() && t.getType() === 'webview' && t.session === ses && t.hostWebContents === win.webContents && !/^(chrome-extension|devtools):/.test(t.getURL()));
    const shots = await Promise.all(
      tabs.slice(0, 60).map((t) => Promise.race([t.capturePage().then((img) => (img.isEmpty() ? '' : img.resize({ width: 320 }).toDataURL()), () => ''), new Promise((r) => setTimeout(() => r(''), 800))]))
    );
    if (!sources.length && !tabs.length) return callback({});
    const id = data.uid('s');
    pendingShares.set(id, { callback, sources, win });
    win.webContents.send('share:request', {
      id,
      wcId: wc.id,
      origin: originOf(request.securityOrigin || wc.getURL()),
      audio: !!request.audioRequested,
      private: !!isPrivate,
      sources: [
        ...tabs.slice(0, 60).map((t, i) => ({ id: 'tab:' + t.id, wcId: t.id, name: t.getTitle() || t.getURL(), kind: 'tab', thumb: shots[i], icon: '' })),
        ...sources.map((x) => ({
          id: x.id,
          name: x.name,
          kind: x.id.startsWith('screen:') ? 'screen' : 'window',
          thumb: x.thumbnail && !x.thumbnail.isEmpty() ? x.thumbnail.toDataURL() : '',
          icon: x.appIcon && !x.appIcon.isEmpty() ? x.appIcon.toDataURL() : '',
        })),
      ],
    });
  });
}
// A tab shared while another one is shown still has to draw (a hidden page draws nothing): the
// window keeps it drawn, out of sight, for as long as it is captured (ui/js/prompts.js 'share:tab').
function keepDrawn(tab, win) {
  const send = (on) => win && !win.isDestroyed() && win.webContents.send('share:tab', tab.id, on);
  send(true);
  let seen = false;
  let waited = 0;
  const timer = setInterval(() => {
    if (tab.isDestroyed()) return clearInterval(timer);
    if (tab.isBeingCaptured()) seen = true;
    else if (seen || ++waited > 15) {
      clearInterval(timer);
      send(false);
    }
  }, 1000);
}

// The user's pick ('' when they cancelled): a screen or a window (with the computer's sound), or a
// tab (with its own sound, still heard here while it is shared)
function respondShare(id, sourceId, audio) {
  const p = pendingShares.get(id);
  if (!p) return false;
  pendingShares.delete(id);
  if (sourceId.startsWith('tab:')) {
    const tab = webContents.fromId(Number(sourceId.slice(4)));
    if (!tab || tab.isDestroyed()) return p.callback({}), true;
    keepDrawn(tab, p.win);
    setTimeout(() => p.callback({ video: tab.mainFrame, ...(audio ? { audio: tab.mainFrame, enableLocalEcho: true } : {}) }), 150);
    return true;
  }
  const source = p.sources.find((x) => x.id === sourceId);
  p.callback(source ? { video: source, ...(audio ? { audio: 'loopback' } : {}) } : {});
  return true;
}

// ---------- downloads ----------
function uniquePath(dir, name) {
  const ext = path.extname(name);
  const base = path.basename(name, ext);
  let p = path.join(dir, name);
  for (let i = 1; fs.existsSync(p); i++) p = path.join(dir, `${base} (${i})${ext}`);
  return p;
}

function serializeDownload(id, item, extra = {}) {
  return {
    id,
    url: item.getURL(),
    filename: item.getFilename(),
    path: item.getSavePath(),
    mime: item.getMimeType(),
    totalBytes: item.getTotalBytes(),
    receivedBytes: item.getReceivedBytes(),
    state: item.getState(),
    paused: item.isPaused(),
    scan: require('./filescan').scanOf(id), // (Defender's verdict: Kiểm tra tệp tải về)
    canResume: item.canResume(),
    startTime: Math.round(item.getStartTime() * 1000),
    ...extra,
  };
}

function setupDownloads(ses, isPrivate) {
  ses.on('will-download', (event, item, wc) => {
    // (a file asked for through Đổi vị trí's Tor: asked for again on this computer's own network,
    // at its full speed, the user's choice; its host goes straight out for a while: main/vpn.js)
    const vpn = require('./vpn');
    const from = item.getURL();
    if (vpn.routed() && /^https?:/i.test(from) && !vpn.goesDirect(from)) {
      event.preventDefault();
      vpn.direct(from);
      const ref = wc && !wc.isDestroyed() && /^https?:/i.test(wc.getURL()) ? wc.getURL() : '';
      Promise.resolve(ses.closeAllConnections?.()).finally(() => (wc && !wc.isDestroyed() ? wc.downloadURL(from, ref ? { headers: { Referer: ref } } : undefined) : ses.downloadURL(from)));
      return;
    }
    const g = data.settings.data.general;
    const dir = g.downloadDir && fs.existsSync(g.downloadDir) ? g.downloadDir : app.getPath('downloads');
    if (!g.askDownloadLocation) item.setSavePath(uniquePath(dir, item.getFilename()));
    else item.setSaveDialogOptions({ defaultPath: path.join(dir, item.getFilename()) });

    const id = data.uid('d');
    liveDownloads.set(id, item);
    let last = 0;
    const push = (force) => {
      const now = Date.now();
      if (!force && now - last < 250) return;
      last = now;
      broadcast('downloads:update', serializeDownload(id, item, { private: isPrivate }));
    };
    push(true);
    let broke = false;
    item.on('updated', (e, state) => {
      push(false);
      // (broken off, maybe by Defender taking the file away: Chromium tells it here, not in 'done')
      if (state === 'interrupted' && !broke) {
        broke = true;
        require('./filescan').interrupted(serializeDownload(id, item, { private: isPrivate }));
      }
    });
    item.once('done', (e, state) => {
      liveDownloads.delete(id);
      const record = serializeDownload(id, item, { state, endTime: Date.now(), private: isPrivate });
      if (!isPrivate && item.getSavePath()) {
        data.downloadStore.data.items.unshift(record);
        data.downloadStore.data.items.splice(500);
        data.downloadStore.save();
      }
      broadcast('downloads:update', record);
      if (state === 'completed') {
        broadcast('downloads:done', record);
        require('./filescan').add(record); // (marked as from the internet, scanned: Kiểm tra tệp tải về)
      } else if (state === 'interrupted' && !broke) require('./filescan').interrupted(record); // (Defender may have taken it)
    });
  });
}

function downloadsList() {
  const live = [...liveDownloads.entries()].map(([id, item]) => serializeDownload(id, item));
  return [...live, ...data.downloadStore.data.items];
}

async function downloadAction(id, action) {
  const item = liveDownloads.get(id);
  const record = data.downloadStore.data.items.find((d) => d.id === id);
  const file = item ? item.getSavePath() : record?.path;
  switch (action) {
    case 'pause': item?.pause(); break;
    case 'resume': if (item?.canResume()) item.resume(); break;
    case 'cancel': if (item) item.cancel(); else require('./dljobs').cancel(id); break; // (one TyranWeb makes itself: a stream, a post, a Pixiv animation)
    case 'open':
      // (not a file a threat was found in; a program still being scanned once it is found clean)
      if (!(await require('./filescan').mayOpen(id, file))) return 'threat';
      if (file && fs.existsSync(file)) return shell.openPath(file);
      return 'missing';
    case 'quarantine': return require('./filescan').quarantine(id);
    case 'show': if (file && fs.existsSync(file)) shell.showItemInFolder(file); else return 'missing'; break;
    case 'remove':
      data.downloadStore.data.items = data.downloadStore.data.items.filter((d) => d.id !== id);
      data.downloadStore.save();
      break;
    case 'retry': {
      const url = item ? item.getURL() : record?.url;
      if (url) session.fromPartition(PARTITION).downloadURL(url);
      break;
    }
  }
  broadcast('downloads:changed');
  return true;
}

// A finished download dragged out of a list (Tải xuống gần đây, the Tải xuống page): the file itself,
// as File Explorer gives one. A page's upload box takes it; dropped on a page or the tabs it opens
// there; into a folder or another program it is copied. Not one a threat was found in.
async function downloadDrag(wc, id) {
  const record = data.downloadStore.data.items.find((d) => d.id === id);
  const file = record?.path;
  let st = null;
  try {
    st = file ? fs.statSync(file) : null;
  } catch {
    /* gone */
  }
  if (!st?.isFile()) return 'missing';
  // (still being scanned: not waited on for long, the mouse is down)
  const ok = await Promise.race([require('./filescan').mayOpen(id, file), new Promise((r) => setTimeout(() => r(true), 250))]);
  if (!ok) return 'threat';
  let icon = await app.getFileIcon(file, { size: 'normal' }).catch(() => null);
  if (!icon || icon.isEmpty()) icon = nativeImage.createFromPath(path.join(__dirname, '..', '..', 'assets', 'icon', 'icon.png')).resize({ width: 32 });
  if (!wc.isDestroyed()) wc.startDrag({ file, icon });
  return true;
}

function clearDownloads() {
  data.downloadStore.data.items = [];
  data.downloadStore.save();
  broadcast('downloads:changed');
}

// ---------- session setup ----------
function setupSession(ses, isPrivate) {
  protocol.install(ses);
  ses.setUserAgent(cleanUserAgent(ses.getUserAgent()));
  setupPermissions(ses, isPrivate);
  setupScreenShare(ses, isPrivate);
  setupDownloads(ses, isPrivate);
  step(ses, 'onBeforeSendHeaders', 'dnt', (details, cb) => {
    if (!data.settings.data.privacy.doNotTrack) return cb({});
    cb({ requestHeaders: { ...details.requestHeaders, DNT: '1', 'Sec-GPC': '1' } });
  });
  step(ses, 'onBeforeRequest', 'region', require('./searchregion').step); // (Kết quả tìm kiếm ở)
  privacy.apply(ses, data.settings.data.privacy);
  require('./fingerprint').setup(ses); // (Brave's protections in the pages, WebRTC)
  // (the user's presses in the pages: Chặn tab tự nhảy, main/popupguard.js)
  ses.registerPreloadScript({ type: 'frame', filePath: path.join(__dirname, '..', 'preload', 'popups.js') });
  adblock.attach(ses);
  try {
    const langs = ses.availableSpellCheckerLanguages || [];
    ses.setSpellCheckerLanguages(['en-US', 'vi'].filter((l) => langs.includes(l)));
  } catch {
    /* spellchecker unavailable */
  }
  if (require('./siteshields').needed('ads')) adblock.setEnabled(ses, true); // (in Settings, or for a site: the shield)
  require('./sniffer').watch(ses); // (Truy tìm video)
  return ses;
}

function setupWallpaperSession(ses) {
  protocol.installLive(ses);
  ses.setUserAgent(cleanUserAgent(ses.getUserAgent()));
  ses.setPermissionRequestHandler((wc, permission, callback) => callback(false));
  ses.setPermissionCheckHandler(() => false);
  ses.on('will-download', (e) => e.preventDefault());
  return ses;
}

let browsing;
let privateSes;
let wallpaperSes;

function init(broadcastFn) {
  broadcast = broadcastFn;
  app.userAgentFallback = cleanUserAgent(app.userAgentFallback);
  protocol.install(session.defaultSession);
  setupPermissions(session.defaultSession, false);
  adblock.setMode(data.settings.data.privacy.adblockEngine);
  browsing = setupSession(session.fromPartition(PARTITION), false);
  privateSes = setupSession(session.fromPartition(PRIVATE_PARTITION), true);
  wallpaperSes = setupWallpaperSession(session.fromPartition(WALLPAPER_PARTITION));
  adblock.setNotices(require('./siteshields').needed('notices')).catch(() => {});
  // Incognito tabs can sit in ordinary windows too: once nothing uses the private session any more
  // (its last tab or window closed), whatever it kept is wiped.
  app.on('web-contents-created', (e, wc) => {
    if (wc.session !== privateSes) return;
    wc.once('destroyed', () =>
      setTimeout(() => {
        if (!webContents.getAllWebContents().some((w) => !w.isDestroyed() && w.session === privateSes)) clearPrivate().catch(() => {});
      }, 1000)
    );
  });
  adblock.onBlockedCount((wcId, count) => {
    const wc = webContents.fromId(wcId);
    const host = wc?.hostWebContents;
    if (host && !host.isDestroyed()) host.send('adblock:count', { wcId, count });
  });
}

// third-party cookies, HTTPS-only, Brave's protections (Settings → Quyền riêng tư)
function setPrivacy() {
  for (const ses of [browsing, privateSes]) privacy.apply(ses, data.settings.data.privacy);
}

async function setAdblock(enabled) {
  await adblock.setEnabled(browsing, enabled);
  await adblock.setEnabled(privateSes, enabled);
}

async function clearBrowsingData({ history, cookies, cache, downloads } = {}) {
  if (history) {
    data.history.clear();
    data.sessionStore.data.closed = []; // (and the tabs closed, which Ctrl+Shift+T reopens)
    data.sessionStore.save();
  }
  if (cookies) await browsing.clearStorageData();
  if (cache) {
    await browsing.clearCache();
    await browsing.clearCodeCaches({});
  }
  if (downloads) clearDownloads();
}

async function clearPrivate() {
  await privateSes.clearStorageData();
  await privateSes.clearCache();
}

module.exports = {
  downloadDrag,
  cleanUserAgent,
  PARTITION,
  PRIVATE_PARTITION,
  WALLPAPER_PARTITION,
  init,
  respondPermission,
  respondShare,
  downloadsList,
  downloadAction,
  clearDownloads,
  setAdblock,
  setPrivacy,
  clearBrowsingData,
  clearPrivate,
  isGoogleSignIn,
  googleSignInUserAgent,
  browsing: () => browsing,
  wallpaper: () => wallpaperSes,
};
