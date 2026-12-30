'use strict';
// tyran://  — the browser UI, internal pages and wallpapers (trusted, gets the internal API).
// livewp:// — user-installed HTML wallpaper packages (untrusted, isolated origin per package).
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { net, protocol } = require('electron');
const { dir: userDir } = require('./data');

const ROOT = path.join(__dirname, '..', '..');
const readJson = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
};
// The user's wallpapers live in userData/wallpapers, or wherever they were moved to (Settings →
// Hình nền → Thư mục lưu), recorded in userData/wallpaper-folder.json.
const WALLPAPER_FOLDER_FILE = path.join(userDir, 'wallpaper-folder.json');
const movedTo = readJson(WALLPAPER_FOLDER_FILE)?.dir;
const USER_WALLPAPERS = movedTo && fs.existsSync(movedTo) ? movedTo : path.join(userDir, 'wallpapers');
// its own folders, each kind of wallpaper apart (wpfolders.js keeps it so)
const WALLPAPER_DIRS = {
  images: path.join(USER_WALLPAPERS, 'images'),
  videos: path.join(USER_WALLPAPERS, 'videos'),
  thumbnails: path.join(USER_WALLPAPERS, 'thumbnails'),
  live: path.join(USER_WALLPAPERS, 'live'),
  music: path.join(USER_WALLPAPERS, 'music'),
  previews: path.join(USER_WALLPAPERS, 'previews'),
};
// Live (web) wallpapers: its live/ (before 1.1.76 the data folder's live/: moved now when on the
// same drive; else copied over in the background by wpfolders.js and in use from the next start)
const OLD_LIVE = path.join(userDir, 'live');
if (!fs.existsSync(WALLPAPER_DIRS.live) && fs.existsSync(OLD_LIVE) && path.resolve(OLD_LIVE) !== path.resolve(WALLPAPER_DIRS.live)) {
  try {
    fs.mkdirSync(USER_WALLPAPERS, { recursive: true });
    fs.renameSync(OLD_LIVE, WALLPAPER_DIRS.live);
  } catch {
    /* (another drive) */
  }
}
const LIVE_WALLPAPERS = fs.existsSync(WALLPAPER_DIRS.live) || !fs.existsSync(OLD_LIVE) ? WALLPAPER_DIRS.live : OLD_LIVE;
// Folders linked as wallpapers (used in place, not copied): id -> folder, served as tyran://linked/<id>/...
const LINKED_FILE = path.join(userDir, 'linked-folders.json');
const linkedRoot = (id) => (readJson(LINKED_FILE) || []).find((f) => f.id === id)?.path || '';
const PAGES = ['newtab', 'settings', 'history', 'bookmarks', 'downloads', 'store', 'scan', 'doom', 'badapple'];

const HOSTS = {
  app: path.join(ROOT, 'src', 'ui'),
  shared: path.join(ROOT, 'src', 'shared'),
  assets: path.join(ROOT, 'assets'),
  userdata: USER_WALLPAPERS,
  fonts: path.join(userDir, 'fonts'), // (the user's own fonts: main/fonts.js)
  sorashop: path.join(LIVE_WALLPAPERS, 'sora-shop'), // (Sora's shop for the store page: main/sorashop.js)
};
HOSTS.flags = HOSTS.config = path.join(ROOT, 'src', 'pages', 'advanced');
for (const p of PAGES) HOSTS[p] = path.join(ROOT, 'src', 'pages', p);

// (codeCache: V8 keeps the pages' compiled scripts between loads and starts, as it does for http)
const PRIVILEGES = { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true, codeCache: true };

function registerPrivileges() {
  protocol.registerSchemesAsPrivileged([
    { scheme: 'tyran', privileges: PRIVILEGES },
    { scheme: 'livewp', privileges: PRIVILEGES },
  ]);
}

// Serve `rel` from inside `root` (never outside it). Range headers pass through so
// <video> can seek and loop.
async function serveFile(request, root, rel, cache) {
  if (!rel || rel === '/') rel = '/index.html';
  const file = path.normalize(path.join(root, rel));
  if (!file.startsWith(root + path.sep)) return new Response('Forbidden', { status: 403 });
  try {
    if (!fs.statSync(file).isFile()) throw new Error('not a file');
  } catch {
    return new Response('Not found', { status: 404 });
  }
  const range = request.headers.get('range');
  const res = await net.fetch(pathToFileURL(file).toString(), range ? { headers: { range } } : undefined);
  const headers = new Headers(res.headers);
  headers.set('Cache-Control', cache);
  // the browser window itself (and only it) may read the pixels of a wallpaper, to take the
  // interface's colours from it
  headers.set('Access-Control-Allow-Origin', 'tyran://app');
  return new Response(res.body, { status: res.status, headers });
}

function parse(request) {
  try {
    const url = new URL(request.url);
    return { url, rel: decodeURIComponent(url.pathname) };
  } catch {
    return null;
  }
}

async function handle(request) {
  const p = parse(request);
  if (!p) return new Response('Bad request', { status: 400 });
  // Only this local video belongs to the player. A file: fetch may return
  // the entire MP4 for a Range request, which disables seeking in Chromium.
  if (p.url.hostname === 'badapple' && p.rel === '/badapple.mp4') {
    const file = path.join(userDir, 'media', 'badapple.mp4');
    const headers = {
      'Accept-Ranges': 'bytes', 'Content-Type': 'video/mp4',
      'Cache-Control': 'no-store', 'Cross-Origin-Resource-Policy': 'same-origin',
    };
    let blob;
    try {
      blob = await fs.openAsBlob(file);
    } catch {
      return new Response(null, { status: 404, headers });
    }
    if (!blob?.size) return new Response(null, { status: 404, headers });
    const range = /^bytes=(\d*)-(\d*)$/i.exec(request.headers.get('range') || '');
    let start = 0, end = blob.size - 1;
    if (range) {
      start = range[1] ? Number(range[1]) : Math.max(0, blob.size - Number(range[2]));
      if (range[1] && range[2]) end = Math.min(end, Number(range[2]));
      if (start > end) {
        headers['Content-Range'] = 'bytes */' + blob.size;
        return new Response(null, { status: 416, headers });
      }
      headers['Content-Range'] = `bytes ${start}-${end}/${blob.size}`;
    }
    headers['Content-Length'] = String(end - start + 1);
    const body = request.method === 'HEAD' ? null : blob.slice(start, end + 1);
    return new Response(body, { status: range ? 206 : 200, headers });
  }
  if (p.url.hostname === 'linked') {
    // only files inside a folder the user linked
    const [, id, ...rest] = p.rel.split('/');
    const root = /^[a-z0-9-]+$/.test(id || '') ? linkedRoot(id) : '';
    if (!root) return new Response('Not found', { status: 404 });
    return serveFile(request, path.resolve(root), '/' + rest.join('/'), 'no-cache');
  }
  const root = HOSTS[p.url.hostname];
  if (!root) return new Response('Not found', { status: 404 });
  const longCache = p.url.hostname === 'assets' || p.url.hostname === 'userdata';
  return serveFile(request, root, p.rel, longCache ? 'max-age=31536000' : 'no-cache');
}

// ---- Wallpaper Engine's and Lively's web API, for an imported web wallpaper package: the page
// gets it before its own scripts (a script put first in its <head>). Its user properties at their
// defaults (project.json, LivelyProperties.json), the music's levels pushed in by TyranWeb
// (wallpaper.js: __tyranAudio, 64 left + 64 right, 0..1), the media listeners present but quiet.
const PACKAGE = /^w[0-9a-f]{12}$/;
function liveApi(dir) {
  const we = readJson(path.join(dir, 'project.json'))?.general?.properties || null;
  const lively = readJson(path.join(dir, 'LivelyProperties.json'));
  const props = lively ? Object.fromEntries(Object.entries(lively).filter(([, v]) => v && 'value' in v && v.type !== 'button').map(([k, v]) => [k, v.value])) : null;
  return `(() => {
  const P = ${JSON.stringify({ we, lively: props }).replace(/</g, '\\u003c')};
  const audio = [];
  window.wallpaperRegisterAudioListener = (fn) => { if (typeof fn === 'function') audio.push(fn); console.debug('tyran:audio'); };
  for (const n of ['wallpaperRegisterMediaStatusListener', 'wallpaperRegisterMediaPropertiesListener', 'wallpaperRegisterMediaThumbnailListener', 'wallpaperRegisterMediaPlaybackListener', 'wallpaperRegisterMediaTimelineListener', 'wallpaperRequestRandomFileForProperty']) window[n] = () => {};
  window.__tyranAudio = (a) => {
    for (const fn of audio) try { fn(a); } catch {}
    if (typeof window.livelyAudioListener === 'function') try { window.livelyAudioListener(a); } catch {}
  };
  addEventListener('load', () => {
    const l = window.wallpaperPropertyListener;
    try { l && l.applyGeneralProperties && l.applyGeneralProperties({ fps: 60 }); } catch {}
    try { P.we && l && l.applyUserProperties && l.applyUserProperties(P.we); } catch {}
    if (P.lively && typeof window.livelyPropertyListener === 'function') for (const k in P.lively) try { window.livelyPropertyListener(k, P.lively[k]); } catch {}
    if (typeof window.livelyAudioListener === 'function') console.debug('tyran:audio');
  });
})();`;
}

// livewp://<package-id>/index.html
async function handleLive(request) {
  const p = parse(request);
  if (!p || !/^[a-z0-9-]+$/.test(p.url.hostname)) return new Response('Bad request', { status: 400 });
  const dir = path.join(LIVE_WALLPAPERS, p.url.hostname);
  if (PACKAGE.test(p.url.hostname)) {
    if (p.rel === '/__tyran/api.js') return new Response(liveApi(dir), { headers: { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-cache' } });
    if (/\.html?$/i.test(p.rel)) {
      const res = await serveFile(request, dir, p.rel, 'no-cache');
      if (res.status !== 200) return res;
      const html = await res.text();
      const tag = '<script src="/__tyran/api.js"></script>';
      const at = /<head(\s[^>]*)?>/i.exec(html); // (not <header>)
      const out = at ? html.slice(0, at.index + at[0].length) + tag + html.slice(at.index + at[0].length) : tag + html;
      return new Response(out, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' } });
    }
  }
  const res = await serveFile(request, dir, p.rel, 'no-cache');
  // (the Azur Lane lobby songs, shared by its pages, may be measured by them for the spectrum bar)
  if (p.url.hostname === 'azur-music') res.headers.set('Access-Control-Allow-Origin', '*');
  return res;
}

function install(ses) {
  if (!ses.protocol.isProtocolHandled('tyran')) ses.protocol.handle('tyran', handle);
}

function installLive(ses) {
  if (!ses.protocol.isProtocolHandled('livewp')) ses.protocol.handle('livewp', handleLive);
}

module.exports = { registerPrivileges, install, installLive, ROOT, USER_WALLPAPERS, WALLPAPER_DIRS, LIVE_WALLPAPERS, OLD_LIVE, PAGES, WALLPAPER_FOLDER_FILE, LINKED_FILE };
