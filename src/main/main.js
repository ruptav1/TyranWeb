'use strict';
// TyranWeb — main process entry.
const path = require('path');
const mark = require('./timing');
const { app, BrowserWindow, Menu, nativeTheme, session } = require('electron');

// Started with Chromium's remote debugging (another program then drives the browser and reads every
// cookie through it, as cookie-stealing malware does with browsers): TyranWeb does not start, before
// any session is open. (--inspect and NODE_OPTIONS are refused by the packaged app's fuses: package.json)
if (app.isPackaged && ['remote-debugging-port', 'remote-debugging-pipe', 'remote-debugging-address', 'remote-allow-origins'].some((s) => app.commandLine.hasSwitch(s))) process.exit(0);

// Optional separate profile folder (portable use, testing): TYRAN_PROFILE=D:\path
if (process.env.TYRAN_PROFILE) app.setPath('userData', process.env.TYRAN_PROFILE);

const protocol = require('./protocol');
protocol.registerPrivileges();
if (process.env.TYRAN_SHOT) require('./devshot')();

if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}

const data = require('./data');
require('./wpfolders').organize(); // (the wallpaper folder sorted into its folders, before anything reads it)
const sessions = require('./sessions');
const windows = require('./windows');
const ipc = require('./ipc');
const adblock = require('./adblock');
const tabHistory = require('./tabhistory');
const otherSound = require('./othersound');
const { getShortcuts, toAccelerator } = require('./shortcuts');
mark('modules');

const WEBVIEW_PRELOAD = path.join(__dirname, '..', 'preload', 'webview.js');
const ALLOWED_PARTITIONS = new Set([sessions.PARTITION, sessions.PRIVATE_PARTITION]);

// Windows resolves the process group name using the Start Menu shortcut for this ID.
// Keep the development electron.exe separate from the installed TyranWeb.exe.
app.setAppUserModelId(app.isPackaged ? 'app.tyranweb.browser' : 'app.tyranweb.browser.dev');
data.advanced.apply(app);
if (!data.settings.data.general.smoothScrolling) app.commandLine.appendSwitch('disable-smooth-scrolling');

// ---------- keyboard shortcuts reserved by the browser ----------
let reservedKeys = new Map();
function rebuildShortcuts() {
  reservedKeys = new Map();
  for (const [id, def] of Object.entries(getShortcuts(data.settings.data.shortcuts))) {
    if (!def.reserved) continue;
    for (const k of def.keys) reservedKeys.set(k, id);
  }
}

function applyPageScheme(s) {
  const scheme = s.appearance.pageScheme || 'theme';
  nativeTheme.themeSource = scheme === 'theme' ? (s.appearance.dark ? 'dark' : 'light') : scheme;
}

// ---------- guests (web pages inside <webview>) ----------
// (handle: the page's window.open gets a stand-in for the tab's window, main/winopen.js)
function openInTab(guest, url, background, handle = null) {
  const host = guest.hostWebContents;
  if (host && !host.isDestroyed()) return host.send('tab:open', { url, background, openerWcId: guest.id, handle });
  const win = BrowserWindow.getFocusedWindow() || [...windows.windows.values()].find((w) => !w.private)?.win;
  win?.webContents.send('tab:open', { url, background: false, handle });
}

function setupGuest(contents) {
  const popupGuard = require('./popupguard');
  const winOpen = require('./winopen');
  contents.once('destroyed', () => {
    popupGuard.forget(contents.id);
    winOpen.forget(contents.id);
  });
  contents.setWindowOpenHandler(({ url, disposition, features }) => {
    const isPopup = disposition === 'new-window' && !!features;
    // (Chặn tab tự nhảy: a page opening one by itself keeps it out of sight - main/popupguard.js)
    const verdict = popupGuard.judge(contents, { url, popup: isPopup });
    if (verdict === 'catch') popupGuard.keep(contents, url);
    if (verdict !== 'allow' && verdict !== 'watch') return { action: 'deny' };
    if (verdict === 'watch') popupGuard.expect(contents, url, isPopup || url === 'about:blank');
    if (isPopup || url === 'about:blank') {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 520,
          height: 680,
          autoHideMenuBar: true,
          backgroundColor: '#ffffff',
          icon: path.join(__dirname, '..', '..', 'assets', 'icon', 'icon.png'),
          webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
        },
      };
    }
    // only internal pages may open other internal pages; an extension's page (its popup), only its own
    // (Authenticator's "Import QR Images" / "Import OTP URLs" open its import.html so)
    const fromInternal = contents.getURL().startsWith('tyran:');
    const ext = /^chrome-extension:\/\/[a-p]{32}\//.exec(contents.getURL())?.[0];
    if (/^https?:/i.test(url) || (fromInternal && /^tyran:/i.test(url)) || (ext && url.startsWith(ext))) openInTab(contents, url, disposition === 'background-tab', winOpen.opened(contents, url));
    return { action: 'deny' };
  });

  if (contents.getType() === 'webview') {
    contents.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown') return;
      const acc = toAccelerator(input);
      const cmd = acc && reservedKeys.get(acc);
      if (!cmd) return;
      event.preventDefault();
      contents.hostWebContents?.send('command', { id: cmd, wcId: contents.id });
    });
    contents.on('zoom-changed', (e, direction) => {
      contents.hostWebContents?.send('command', { id: direction === 'in' ? 'page.zoomIn' : 'page.zoomOut', wcId: contents.id });
    });
    // (a page showing a comic chapter: the address bar offers to download it - main/manga.js)
    require('./manga').watch(contents);
  }

  // (a window this page opened, watched when it may be sent on to an ad - main/popupguard.js)
  contents.on('did-create-window', (win) => popupGuard.windowOpened(contents, win.webContents, () => !win.isDestroyed() && win.destroy()));

  // Web pages may not navigate to internal tyran:// pages (the address bar still can:
  // loadURL does not emit will-navigate).
  contents.on('will-navigate', (e) => {
    const from = contents.getURL();
    if ((e.url || '').startsWith('tyran:') && from && !from.startsWith('tyran:')) return e.preventDefault();
    // (Chặn tab tự nhảy: the tab itself sent to an ad as the page opens one, or on a press of nothing)
    if (contents.getType() !== 'webview' || e.isMainFrame === false) return;
    const verdict = popupGuard.judgeNav(contents, e.url || '');
    if (verdict === 'allow') return;
    e.preventDefault();
    if (verdict === 'catch') popupGuard.keep(contents, e.url);
  });
  contents.on('will-frame-navigate', (e) => {
    if ((e.url || '').startsWith('tyran:') && !e.isMainFrame) e.preventDefault();
  });

  contents.on('did-start-navigation', (e) => {
    if (e.isMainFrame && !e.isSameDocument) adblock.resetCount(contents.id);
  });

  // Google's sign-in pages get a user agent without the Chrome version (sessions.js says why). It is
  // switched once a page has loaded: changing it while a navigation or redirect is under way cancels
  // that navigation (cross-site sign-in form posts would break).
  let google = false;
  contents.on('did-navigate', (e, url) => {
    const want = sessions.isGoogleSignIn(url);
    if (want === google) return;
    google = want;
    const ua = contents.session.getUserAgent();
    contents.setUserAgent(want ? sessions.googleSignInUserAgent(ua) : ua);
  });
}

// Live wallpaper pages: untrusted, no preload, no popups; Esc / the Lobby shortcut leave Lobby mode.
function setupWallpaperGuest(contents) {
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-navigate', (e) => {
    if (!/^(https|livewp):/i.test(e.url || '')) e.preventDefault();
  });
  contents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    const acc = toAccelerator(input);
    const id = acc === 'Esc' ? 'wallpaper.lobbyExit' : reservedKeys.get(acc) === 'wallpaper.lobby' ? 'wallpaper.lobby' : null;
    if (!id) return;
    event.preventDefault();
    contents.hostWebContents?.send('command', { id });
  });
}

app.on('web-contents-created', (event, contents) => {
  contents.on('will-attach-webview', (e, prefs, params) => {
    if (params.partition === sessions.WALLPAPER_PARTITION) {
      delete prefs.preload;
      delete prefs.preloadURL;
      // a wallpaper's music may start on its own (it is muted unless the user turned sound on)
      Object.assign(prefs, { nodeIntegration: false, nodeIntegrationInSubFrames: false, contextIsolation: true, sandbox: true, webSecurity: true, allowRunningInsecureContent: false, plugins: false, spellcheck: false, autoplayPolicy: 'no-user-gesture-required' });
      if (!contents.getURL().startsWith('tyran://app/') || !/^(https|livewp):/i.test(params.src || '')) e.preventDefault();
      return;
    }
    tabHistory.claim(params); // (a tab given back its back/forward list)
    require('./bgmedia').claim(params); // (Video ở tab mở nền: opened in the background)
    delete prefs.preloadURL;
    prefs.preload = WEBVIEW_PRELOAD;
    prefs.nodeIntegration = false;
    // (the preloads run in every frame, still sandboxed and without Node: Brave's protections in the
    // page's iframes; the others look after the top frame only)
    prefs.nodeIntegrationInSubFrames = true;
    prefs.contextIsolation = true;
    prefs.sandbox = true;
    prefs.webSecurity = true;
    prefs.allowRunningInsecureContent = false;
    prefs.spellcheck = true;
    prefs.plugins = true; // built-in PDF viewer
    prefs.scrollBounce = false;
    prefs.transparent = true;
    if (!ALLOWED_PARTITIONS.has(params.partition)) e.preventDefault();
    // (an installed extension's own page: its popup or options, opened by TyranWeb itself)
    const extPage = /^chrome-extension:\/\/([a-p]{32})\//.exec(params.src || '');
    const extOk = extPage && contents.getURL().startsWith('tyran://app/') && sessions.browsing().extensions.getExtension(extPage[1]);
    if (!/^(https?|tyran|about|data|view-source):/i.test(params.src || 'about:blank') && !extOk) e.preventDefault();
    // (its popup told how big its page wants to be as it changes, as Chrome sizes popups)
    // ...and opaque: in a see-through page Chromium draws no backdrop blur, so the frosted panes of a
    // popup (PreMiD's notices over its own page) let the text under them show through
    if (extOk) {
      const panel = params.name === 'panel' || /(?:^|,)\s*tyranpanel=yes(?:,|$)/i.test(params.webpreferences || '');
      Object.assign(prefs, { enablePreferredSizeMode: !panel, transparent: false });
      if (panel) {
        if (params.partition !== sessions.PARTITION) return e.preventDefault();
        // A panel stays on its own extension. Open external links in regular tabs.
        contents.once('did-attach-webview', (_event, guest) => {
          const guard = (ev, link) => {
            if (ev.isMainFrame === false || ev.url?.startsWith(extPage[0])) return;
            ev.preventDefault();
            if (link && /^https?:/i.test(ev.url)) openInTab(guest, ev.url, false);
          };
          guest.on('will-navigate', (ev) => guard(ev, true));
          guest.on('will-redirect', (ev) => guard(ev, false));
        });
      }
    }
  });
  contents.on('did-attach-webview', (e, guest) => {
    tabHistory.attached(guest);
    // (only pages with the mode on tell it: an extension's popup)
    guest.on('preferred-size-changed', (ev, size) => !contents.isDestroyed() && contents.send('ext:popup-size', guest.id, size));
  });
  // tabs, and popup windows opened by web pages (they share the browsing session)
  const type = contents.getType();
  if (type === 'webview' && contents.session === sessions.wallpaper()) setupWallpaperGuest(contents);
  else if (type === 'webview' || (type === 'window' && contents.session !== session.defaultSession)) {
    if (type === 'webview') tabHistory.adopt(contents);
    if (type === 'webview') require('./bgmedia').adopt(contents);
    if (type === 'webview') require('./popupguard').adopt(contents); // (Chặn tab tự nhảy: a tab it watches)
    if (type === 'webview') require('./linkskip').watch(contents); // (Vượt link rút gọn: the destination held back)
    if (type === 'webview') require('./reader').watch(contents); // (Chế độ đọc: whether its page has an article)
    if (type === 'webview') require('./limits').adopt(contents); // (Giới hạn tốc độ mạng: each tab)
    require('./sniffer').guest(contents); // (Truy tìm video: its list starts again with each page)
    otherSound.watch(contents); // (its sound pauses the new tab page's music)
    setupGuest(contents);
  }
  if (type === 'window') {
    // The browser shell itself must never navigate away from tyran://app (reloading itself is fine:
    // the first-start language pick does that).
    contents.on('will-navigate', (e) => {
      if (contents.getURL().startsWith('tyran://app/') && e.url !== contents.getURL()) e.preventDefault();
    });
  }
});

// ---------- startup ----------
function openUrlFromArgs(argv) {
  const url = argv.slice(1).find((a) => /^(https?:\/\/|file:\/\/)/i.test(a));
  return url || null;
}

// Settings → Hình nền → Blue Archive → Chọn sảnh khi mở app (Ngẫu nhiên, Theo mùa và giờ): each start
// shows another lobby, picked among the ones that work (not waiting more than a moment for the list).
async function randomLobby() {
  const w = data.settings.data.wallpaper;
  // (it was a switch, "Sảnh ngẫu nhiên mỗi lần mở app", before the three choices)
  if (w.web?.randomLobby && w.web.lobbyPick === 'fixed') data.updateSettings({ wallpaper: { web: { lobbyPick: 'random', randomLobby: false } } });
  if (w.type !== 'web' || w.web?.preset !== 'bluearchive' || !['random', 'season'].includes(w.web.lobbyPick)) return;
  const services = require('./services');
  const key = await Promise.race([services.pickLobby(w.web).catch(() => ''), new Promise((r) => setTimeout(() => r(''), 2500))]);
  if (key) data.updateSettings({ wallpaper: { web: { model: key, autoPeriod: services.lobbyPeriod() } } });
}

function startup() {
  openWindows(openUrlFromArgs(process.argv));
}
// the windows as they were (at start, and back from running in the background: main/dlkeep.js)
function openWindows(url = null) {
  const s = data.settings.data;
  const saved = data.sessionStore.data.windows || [];
  // (the tabs closed before quitting go to the first window: Ctrl+Shift+T reopens them there)
  if (s.general.startup === 'restore' && saved.length) {
    saved.forEach((w, i) => windows.createWindow({ restore: w, url: i === 0 ? url : null, closed: i === 0 }));
  } else {
    windows.createWindow({ url, closed: true });
  }
}

app.on('second-instance', (event, argv) => {
  const url = openUrlFromArgs(argv);
  // (running in the background with its downloads: its windows back, main/dlkeep.js)
  if (require('./dlkeep').unpark(url)) return;
  const entry = [...windows.windows.values()].find((w) => !w.private);
  if (!entry) return windows.createWindow({ url });
  if (entry.win.isMinimized()) entry.win.restore();
  entry.win.focus();
  entry.win.webContents.send('tab:open', { url: url || null, background: false });
});

app.whenReady().then(async () => {
  mark('ready');
  data.unseal(); // (the profile's sealed history, bookmarks and tabs read: main/store.js)
  require('./profiles').startup(); // (profiles deleted last time: their site data gone now)
  Menu.setApplicationMenu(null);
  rebuildShortcuts();
  applyPageScheme(data.settings.data);
  mark('shortcuts+scheme');
  sessions.init(ipc.broadcast);
  mark('sessions');
  // Chrome extensions, in the browsing session (not in incognito, as in Chrome)
  require('./extensions').init(sessions.browsing(), () => ipc.broadcast('extensions:changed'));
  ipc.register({
    onSettings: (s, prev) => {
      if (JSON.stringify(s.shortcuts) !== JSON.stringify(prev.shortcuts)) {
        rebuildShortcuts();
        ipc.broadcast('shortcuts:changed', getShortcuts(s.shortcuts));
      }
      applyPageScheme(s);
      otherSound.settingsChanged();
      if (!!s.privacy?.vpn !== !!prev.privacy?.vpn || s.privacy?.vpnCountry !== prev.privacy?.vpnCountry) require('./vpn').sync().catch(() => {});
      else if (['vpnMode', 'vpnSkip', 'vpnOnly'].some((k) => JSON.stringify(s.privacy?.[k]) !== JSON.stringify(prev.privacy?.[k]))) require('./vpn').reroute();
    },
  });
  otherSound.init(ipc.broadcast);
  require('./dljobs').init(ipc.broadcast);
  require('./filescan').init(ipc.broadcast); // (Kiểm tra tệp tải về)
  require('./dlkeep').init({ reopen: openWindows }); // (closing while downloading)
  require('./tools').init((name, at) => ipc.broadcast('grab:tool', { name, at }));
  mark('sessions+extensions');
  await randomLobby();
  mark('randomLobby');
  startup();
  require('./cleaner').auto(); // (Dọn rác, once a week)
  setTimeout(() => require('./cookieseal').seal().catch(() => {}), 5000); // (saved logins encrypted on disk, once)
  setTimeout(() => require('./wpfolders').moveLive().catch((err) => console.warn('[wallpapers] live:', err.message)), 20000); // (live/ beside the wallpapers)
  if (data.settings.data.privacy?.vpn) require('./vpn').sync().catch(() => {}); // (Đổi vị trí: through Tor)
});

let cleaned = false;
app.on('before-quit', async (e) => {
  // (files still downloading: asked first, main/dlkeep.js)
  if (require('./dlkeep').quitting(e)) return;
  windows.saveSession({ fresh: true }); // (each open tab's history as it is now: where its pages are scrolled to)
  windows.recordAll(); // (the windows open now, as groups in Lịch sử → Nhóm tab)
  windows.setQuitting();
  data.flushAll();
  if (data.settings.data.privacy.clearOnExit && !cleaned) {
    e.preventDefault();
    cleaned = true;
    try {
      await sessions.clearBrowsingData({ history: true, cookies: true, cache: true });
    } finally {
      data.flushAll();
      app.quit();
    }
  }
});

app.on('window-all-closed', () => {
  data.flushAll();
  if (require('./dlkeep').parked()) return; // (its downloads going on in the background)
  app.quit();
});

process.on('uncaughtException', (err) => console.error('[main] uncaught', err));
