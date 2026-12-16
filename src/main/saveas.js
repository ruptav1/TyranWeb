'use strict';
// The types a page's picture, video or sound can be saved as (the arrow of Lưu ảnh… / Lưu GIF… /
// Lưu video… / Lưu âm thanh… in its menu: one picked there goes to the downloads folder, or where the
// save box says when TyranWeb asks where each download goes; Lưu … thành… there opens the save box with
// all of them) and Lưu trang thành…: not only the one the site sends. A click on Lưu ảnh… / Lưu video…
// itself still saves it as it comes, at once.
//  - pictures: read by Chromium as the page shows them (SVG, AVIF, animated GIF / WebP / PNG frame by
//    frame) in a hidden page of TyranWeb's own (main/picture.html); PNG, JPEG and WebP made there,
//    GIF, AVIF, BMP, TIFF, ICO and videos of an animated one by FFmpeg from its frames (main/tools.js:
//    one already on this PC, else fetched once and checked);
//  - videos and sounds: fetched, then remade by FFmpeg, their streams copied as they are where the
//    type takes them, a GIF / WebP made of a video, or its sound alone;
//  - pages: as before (HTML with its files), or as one MHTML file, a PDF, or a picture of all of it.
// Each picture, video or sound shows in Tải xuống while it is fetched and made (main/dljobs.js), and
// can be cancelled there; the same type as it comes is saved as it is, unchanged.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { BrowserWindow, dialog, nativeImage, session } = require('electron');
const { t } = require('./i18n');
const tools = require('./tools');
const dljobs = require('./dljobs');
const { fetchFrom } = require('./mediaprobe');
const store = require('./data');

const NAMES = { png: 'PNG', jpg: 'JPEG', webp: 'WebP', gif: 'GIF', avif: 'AVIF', bmp: 'BMP', tiff: 'TIFF', ico: 'ICO', svg: 'SVG', mp4: 'MP4', webm: 'WebM', mkv: 'MKV', mov: 'MOV', mp3: 'MP3', m4a: 'M4A', opus: 'Opus', ogg: 'OGG', wav: 'WAV', flac: 'FLAC' };
const MIME = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', avif: 'image/avif', bmp: 'image/bmp', tiff: 'image/tiff', ico: 'image/x-icon', svg: 'image/svg+xml', mp4: 'video/mp4', webm: 'video/webm', mkv: 'video/x-matroska', mov: 'video/quicktime', mp3: 'audio/mpeg', m4a: 'audio/mp4', opus: 'audio/ogg', ogg: 'audio/ogg', wav: 'audio/wav', flac: 'audio/flac' };
const FROM_MIME = { 'image/jpg': 'jpg', 'image/pjpeg': 'jpg', 'image/vnd.microsoft.icon': 'ico', 'audio/mp3': 'mp3', 'audio/x-m4a': 'm4a', 'audio/aac': 'm4a', 'audio/opus': 'opus', 'audio/x-wav': 'wav', 'audio/wave': 'wav', 'audio/x-flac': 'flac', 'audio/webm': 'webm', 'application/vnd.apple.mpegurl': 'm3u8', 'application/x-mpegurl': 'm3u8', 'audio/mpegurl': 'm3u8', 'application/dash+xml': 'mpd' };
for (const [ext, mime] of Object.entries(MIME)) if (!FROM_MIME[mime]) FROM_MIME[mime] = ext;
const ALIAS = { jpeg: 'jpg', jpe: 'jpg', jfif: 'jpg', tif: 'tiff', m4v: 'mp4', oga: 'ogg', htm: 'html', mht: 'mhtml' };
const EXTS = { jpg: ['jpg', 'jpeg'], tiff: ['tiff', 'tif'] };

const PICTURES = ['png', 'jpg', 'webp', 'gif', 'avif', 'bmp', 'tiff', 'ico'];
const MOVING = ['mp4', 'webm']; // (an animated picture made into a video)
const VIDEOS = ['mp4', 'webm', 'mkv', 'mov'];
const SOUNDS = ['mp3', 'm4a', 'opus', 'ogg', 'wav', 'flac'];
const LIMIT = 300 * 1024 * 1024; // (a picture, read whole)
const MAX_FRAMES = 5000;

const extOf = (file) => {
  const e = path.extname(String(file || '')).slice(1).toLowerCase();
  return ALIAS[e] || e;
};
const urlPath = (url) => {
  try {
    const u = new URL(url);
    return /^https?:$/.test(u.protocol) ? decodeURIComponent(u.pathname) : '';
  } catch {
    return '';
  }
};
const fromMime = (type) => FROM_MIME[String(type || '').split(';')[0].trim().toLowerCase()] || '';
const referrerOf = (wc) => (/^https?:/i.test(wc.getURL()) ? wc.getURL() : '');
const isPrivate = (wc) => {
  try {
    return !wc.session.isPersistent();
  } catch {
    return false;
  }
};
const known = (ext) => !!NAMES[ext];
const filter = (ext, name = NAMES[ext]) => ({ name, extensions: EXTS[ext] || [ext] });

// the file's name: from its address, else the page's title
function nameFrom(url, wc) {
  const base = path.posix.basename(urlPath(url)).replace(/\.[a-z0-9]{1,5}$/i, '');
  return dljobs.safe(base || wc.getTitle() || 'TyranWeb');
}

// what a file is, from its first bytes
function sniff(b) {
  if (!b || b.length < 12) return '';
  const s = (i, n) => b.toString('latin1', i, i + n);
  if (b[0] === 0x89 && s(1, 3) === 'PNG') return 'png';
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg';
  if (s(0, 4) === 'GIF8') return 'gif';
  if (s(0, 4) === 'RIFF' && s(8, 4) === 'WEBP') return 'webp';
  if (s(0, 4) === 'RIFF' && s(8, 4) === 'WAVE') return 'wav';
  if (s(4, 4) === 'ftyp') {
    const brands = s(8, Math.min(64, b.readUInt32BE(0)) - 8);
    if (/avi[fs]/.test(brands)) return 'avif';
    if (s(8, 4) === 'qt  ') return 'mov';
    if (/^M4[AB] /.test(s(8, 4))) return 'm4a';
    return 'mp4';
  }
  if (b.readUInt32BE(0) === 0x1a45dfa3) return s(0, 64).includes('webm') ? 'webm' : 'mkv';
  if (s(0, 4) === 'OggS') return s(0, 128).includes('OpusHead') ? 'opus' : 'ogg';
  if (s(0, 4) === 'fLaC') return 'flac';
  if (s(0, 3) === 'ID3' || (b[0] === 0xff && (b[1] & 0xe6) === 0xe2)) return 'mp3';
  if (s(0, 2) === 'BM') return 'bmp';
  if (s(0, 4) === 'II*\0' || s(0, 4) === 'MM\0*') return 'tiff';
  if (b.readUInt32BE(0) === 0x00000100) return 'ico';
  if (/<svg[\s>]/i.test(s(0, 1024))) return 'svg';
  return '';
}

// ---------------------------------------------------------------- the hidden page (main/picture.html)
let page = null;
let idle = null;
let chain = Promise.resolve();

async function picturePage() {
  clearTimeout(idle);
  if (page && !page.isDestroyed()) return page;
  // (TyranWeb's own session: no page of the web is opened in it, nothing is fetched)
  page = new BrowserWindow({ show: false, width: 64, height: 64, webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, session: session.defaultSession, spellcheck: false, backgroundThrottling: false } });
  page.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  page.webContents.on('will-navigate', (e) => e.preventDefault());
  await page.loadFile(path.join(__dirname, 'picture.html'));
  return page;
}
// one picture at a time there (it holds the one it read); the page goes after a minute unused
function exclusive(fn) {
  const run = chain.then(fn, fn);
  chain = run.catch(() => {});
  return run.finally(() => {
    clearTimeout(idle);
    idle = setTimeout(() => {
      if (page && !page.isDestroyed()) page.destroy();
      page = null;
    }, 60000);
  });
}
const call = async (fn, ...args) => (await picturePage()).webContents.executeJavaScript(`${fn}(${args.map((a) => JSON.stringify(a)).join(',')})`, true);

// ---------------------------------------------------------------- FFmpeg
async function ffmpeg(ff, args, { signal, duration = 0, onPart } = {}) {
  const r = await tools.run(ff, ['-y', '-hide_banner', '-v', 'error', '-nostdin', '-progress', 'pipe:1', '-nostats', ...args], {
    signal,
    onLine: (line) => {
      const us = /^out_time_(?:us|ms)=(\d+)/.exec(line);
      if (us && duration > 0 && onPart) onPart(Math.min(1, Number(us[1]) / 1e6 / duration));
    },
  });
  if (signal?.aborted) throw new Error('aborted');
  if (r.code !== 0) throw new Error(r.err.trim().split('\n').pop() || 'ffmpeg');
}

// the streams of a file: its video's and its sound's codecs, and its length in seconds
async function streams(ff, file) {
  const r = await tools.run(ff, ['-hide_banner', '-nostdin', '-i', file]);
  const lines = r.err.split(/\r?\n/);
  const codec = (kind) => lines.map((l) => new RegExp(`Stream #\\d+:\\d+.*?: ${kind}: (\\w+)`).exec(l)).find((m, i) => m && !/\(attached pic\)/.test(lines[i]))?.[1] || '';
  const d = /Duration: (\d+):(\d+):(\d+(?:\.\d+)?)/.exec(r.err);
  return { v: codec('Video'), a: codec('Audio'), duration: d ? Number(d[1]) * 3600 + Number(d[2]) * 60 + Number(d[3]) : 0 };
}

const EVEN = 'pad=ceil(iw/2)*2:ceil(ih/2)*2';
const PALETTE = 'split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4';
const SMALL = "fps=15,scale='min(iw,640)':-2:flags=lanczos";

// a picture's type made by FFmpeg from `input`: a picture file (an animated one with its own frame
// times), frames listed for FFmpeg's concat reader (how 'list'), or one picture as a 1 s video ('still')
function pictureArgs(to, input, out, how = '') {
  const i = how === 'list' ? ['-f', 'concat', '-safe', '0', '-i', input] : how === 'still' ? ['-loop', '1', '-framerate', '1', '-t', '1', '-i', input] : ['-i', input];
  switch (to) {
    case 'gif':
      return [...i, '-vf', PALETTE, '-loop', '0', '-fps_mode', 'passthrough', '-f', 'gif', out];
    case 'webp':
      return [...i, '-c:v', 'libwebp', '-q:v', '85', '-loop', '0', '-fps_mode', 'passthrough', '-f', 'webp', out];
    case 'mp4':
      return [...i, '-vf', EVEN, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '18', '-movflags', '+faststart', '-fps_mode', 'vfr', '-f', 'mp4', out];
    case 'webm':
      return [...i, '-vf', EVEN, '-c:v', 'libvpx-vp9', '-pix_fmt', 'yuva420p', '-crf', '30', '-b:v', '0', '-row-mt', '1', '-fps_mode', 'vfr', '-f', 'webm', out];
    case 'avif':
      return [...i, '-frames:v', '1', '-c:v', 'libaom-av1', '-still-picture', '1', '-crf', '28', '-cpu-used', '6', '-f', 'avif', out];
    case 'ico':
      return [...i, '-frames:v', '1', '-vf', "scale='min(256,iw)':'min(256,ih)':force_original_aspect_ratio=decrease", '-c:v', 'png', '-f', 'ico', out];
    case 'jpg':
      return [...i, '-frames:v', '1', '-c:v', 'mjpeg', '-q:v', '2', '-update', '1', '-f', 'image2', out];
    case 'png':
    case 'bmp':
    case 'tiff':
      return [...i, '-frames:v', '1', '-c:v', to, '-update', '1', '-f', 'image2', out];
  }
  throw new Error('type');
}

// a video or sound remade as `to`: what it holds copied where the type takes it as it is
function movieArgs(to, s, input, out) {
  const i = ['-i', input];
  const needVideo = () => {
    if (!s.v) throw new Error('novideo');
  };
  const needSound = () => {
    if (!s.a) throw new Error('noaudio');
  };
  const sound = (ok, make) => (!s.a ? ['-an'] : ok.includes(s.a) ? ['-map', '0:a:0', '-c:a', 'copy'] : ['-map', '0:a:0', ...make]);
  switch (to) {
    case 'mp4':
    case 'mov': {
      needVideo();
      const v = ['h264', 'hevc'].includes(s.v) ? ['-c:v', 'copy', ...(s.v === 'hevc' ? ['-tag:v', 'hvc1'] : [])] : ['-vf', EVEN, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p'];
      return [...i, '-map', '0:v:0', ...v, ...sound(['aac', 'mp3'], ['-c:a', 'aac', '-b:a', '192k']), '-movflags', '+faststart', '-f', to, out];
    }
    case 'webm': {
      needVideo();
      const v = ['vp8', 'vp9', 'av1'].includes(s.v) ? ['-c:v', 'copy'] : ['-c:v', 'libvpx-vp9', '-crf', '32', '-b:v', '0', '-row-mt', '1', '-deadline', 'good', '-cpu-used', '5'];
      return [...i, '-map', '0:v:0', ...v, ...sound(['opus', 'vorbis'], ['-c:a', 'libopus', '-b:a', '160k']), '-f', 'webm', out];
    }
    case 'mkv':
      if (!s.v && !s.a) throw new Error('empty');
      return [...i, '-map', '0:v?', '-map', '0:a?', '-c', 'copy', '-f', 'matroska', out];
    case 'gif':
      needVideo();
      return [...i, '-an', '-vf', `${SMALL},${PALETTE}`, '-loop', '0', '-f', 'gif', out];
    case 'webp':
      needVideo();
      return [...i, '-an', '-vf', SMALL, '-c:v', 'libwebp', '-q:v', '75', '-loop', '0', '-f', 'webp', out];
    case 'mp3':
      needSound();
      return [...i, '-vn', '-map', '0:a:0', ...(s.a === 'mp3' ? ['-c:a', 'copy'] : ['-c:a', 'libmp3lame', '-q:a', '2']), '-f', 'mp3', out];
    case 'm4a':
      needSound();
      return [...i, '-vn', '-map', '0:a:0', ...(s.a === 'aac' ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-b:a', '192k']), '-movflags', '+faststart', '-f', 'ipod', out];
    case 'opus':
      needSound();
      return [...i, '-vn', '-map', '0:a:0', ...(s.a === 'opus' ? ['-c:a', 'copy'] : ['-c:a', 'libopus', '-b:a', '160k']), '-f', 'opus', out];
    case 'ogg':
      needSound();
      return [...i, '-vn', '-map', '0:a:0', ...(['vorbis', 'opus'].includes(s.a) ? ['-c:a', 'copy'] : ['-c:a', 'libvorbis', '-q:a', '5']), '-f', 'ogg', out];
    case 'wav':
      needSound();
      return [...i, '-vn', '-map', '0:a:0', '-c:a', 'pcm_s16le', '-f', 'wav', out];
    case 'flac':
      needSound();
      return [...i, '-vn', '-map', '0:a:0', '-c:a', 'flac', '-f', 'flac', out];
  }
  throw new Error('type');
}

// ---------------------------------------------------------------- fetching
// a picture whole: from the web in the tab's session with its page as referrer, from a data: address,
// or from the page itself (a blob: one only it can read)
async function pictureBytes(wc, url) {
  const data = /^data:([^;,]*)((?:;[^;,]*)*?)(;base64)?,(.*)$/is.exec(url);
  if (data) {
    let text = data[4];
    if (!data[3])
      try {
        text = decodeURIComponent(text);
      } catch {
        /* (as it is) */
      }
    return { buf: Buffer.from(text, data[3] ? 'base64' : 'utf8'), type: data[1] };
  }
  if (/^blob:/i.test(url)) {
    const [type, b64] = await wc.executeJavaScriptInIsolatedWorld(1081, [
      { code: `fetch(${JSON.stringify(url)}).then((r) => r.blob()).then((b) => new Promise((ok, no) => { const f = new FileReader(); f.onload = () => ok([b.type, String(f.result).split(',')[1] || '']); f.onerror = () => no(f.error); f.readAsDataURL(b); }))` },
    ]);
    return { buf: Buffer.from(b64, 'base64'), type };
  }
  if (!/^https?:/i.test(url)) throw new Error('address');
  const res = await fetchFrom(wc.session, url, referrerOf(wc), { credentials: 'include' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  if (Number(res.headers.get('content-length')) > LIMIT) throw new Error('big');
  return { buf: Buffer.from(await res.arrayBuffer()), type: res.headers.get('content-type') || '' };
}

// a video or sound, streamed into `file`
async function fetchTo(wc, url, file, job, signal) {
  const res = await fetchFrom(wc.session, url, referrerOf(wc), { credentials: 'include', signal });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const total = Number(res.headers.get('content-length')) || 0;
  const out = fs.createWriteStream(file);
  try {
    const reader = res.body.getReader();
    let got = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      got += value.length;
      if (!out.write(Buffer.from(value))) await new Promise((ok) => out.once('drain', ok));
      job.update({ receivedBytes: got, totalBytes: total || got });
    }
    await new Promise((ok, fail) => out.end((err) => (err ? fail(err) : ok())));
    return got;
  } catch (err) {
    out.destroy();
    throw err;
  }
}

function head(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const b = Buffer.alloc(4096);
    return b.subarray(0, fs.readSync(fd, b, 0, b.length, 0));
  } finally {
    fs.closeSync(fd);
  }
}

// whether a picture moves: more than one frame in a GIF, an animated WebP, APNG or AVIF sequence
function moves(b, type) {
  const s = (i, n) => b.toString('latin1', i, i + n);
  if (type === 'gif') {
    let i = 13;
    if (b[10] & 0x80) i += 3 * (2 << (b[10] & 7));
    let n = 0;
    while (i < b.length) {
      if (b[i] === 0x2c) {
        if (++n > 1) return true;
        const flags = b[i + 9];
        i += 10 + (flags & 0x80 ? 3 * (2 << (flags & 7)) : 0) + 1;
      } else if (b[i] === 0x21) i += 2;
      else return false;
      while (i < b.length && b[i]) i += b[i] + 1; // (its blocks, to the empty one)
      i++;
    }
    return false;
  }
  if (type === 'webp') return s(12, 4) === 'VP8X' && !!(b[20] & 0x02);
  if (type === 'png') {
    for (let i = 8; i + 12 <= b.length; ) {
      const len = b.readUInt32BE(i);
      const kind = s(i + 4, 4);
      if (kind === 'acTL') return b.readUInt32BE(i + 8) > 1;
      if (kind === 'IDAT') return false;
      i += 12 + len;
    }
    return false;
  }
  if (type === 'avif') return s(4, 4) === 'ftyp' && s(8, Math.min(64, b.readUInt32BE(0)) - 8).includes('avis');
  return false;
}

// the picture last asked about, kept a minute: the menu of it fetched it to name it, saving it right
// after takes it from here (a big one is fetched again)
let kept = null;
async function picture(wc, url) {
  if (kept && kept.wc === wc.id && kept.url === url && Date.now() - kept.at < 60000) return kept.got;
  const got = await pictureBytes(wc, url);
  if (!got.buf.length || got.buf.length > LIMIT) throw new Error('fetch');
  kept = got.buf.length <= 64 * 1024 * 1024 ? { wc: wc.id, url, got, at: Date.now() } : null;
  return got;
}
const pictureType = (got, url) => sniff(got.buf) || fromMime(got.type) || (known(extOf(urlPath(url))) ? extOf(urlPath(url)) : '') || 'png';

// what a page's picture, video or sound is, for its menu (Lưu ảnh… / Lưu GIF… / Lưu ảnh động… /
// Lưu video… and the types it lists): a picture fetched as the page has it; a video's or sound's type
// from its address, else from what the site says it is
async function mediaInfo(wc, { url, kind } = {}) {
  url = String(url || '');
  if (kind === 'image') {
    const got = await picture(wc, url);
    const type = pictureType(got, url);
    return { type, moving: moves(got.buf, type), size: got.buf.length };
  }
  if (!/^https?:/i.test(url)) return null;
  let type = extOf(urlPath(url));
  if (!known(type) && type !== 'm3u8' && type !== 'mpd') type = await headType(wc, url);
  return { type, stream: type === 'm3u8' || type === 'mpd' };
}

// a type picked from the menu: a free name in the downloads folder, or the one given in the save box
// (with that type only) when TyranWeb asks where each download goes
async function target(win, wc, url, to, title) {
  const name = path.join(dljobs.dir(), `${nameFrom(url, wc)}.${to}`);
  if (!store.settings.data.general.askDownloadLocation) {
    const file = dljobs.unique(name);
    fs.writeFileSync(file + '.part', ''); // (taken, for another saved right after)
    return file;
  }
  const r = await dialog.showSaveDialog(win, { title, defaultPath: name, filters: [filter(to)] });
  return r.canceled || !r.filePath ? '' : r.filePath;
}

// ---------------------------------------------------------------- Lưu ảnh thành…
async function savePicture(win, wc, url, pick = '') {
  let got;
  try {
    got = await picture(wc, url);
  } catch {
    return { error: 'fetch' };
  }
  const { buf } = got;
  const src = pictureType(got, url);
  const mime = MIME[src] || String(got.type).split(';')[0] || 'application/octet-stream';
  const data = buf.toString('base64');
  // (read once now: how many frames it has decides whether it may become a video)
  const info = await exclusive(() => call('open', data, mime)).catch(() => null);
  const moving = (info?.frames || 1) > 1;
  let file = '';
  if (pick) file = await target(win, wc, url, pick, t('Lưu ảnh thành'));
  else {
    const kinds = [src, ...PICTURES.filter((x) => x !== src), ...(moving ? MOVING.filter((x) => x !== src) : [])];
    const r = await dialog.showSaveDialog(win, {
      title: t('Lưu ảnh thành'),
      defaultPath: path.join(dljobs.dir(), `${nameFrom(url, wc)}.${src}`),
      filters: kinds.map((x, n) => filter(x, n === 0 ? t('{0} (giữ nguyên)', NAMES[x] || x.toUpperCase()) : MOVING.includes(x) ? t('{0} (video)', NAMES[x]) : NAMES[x])),
    });
    if (!r.canceled) file = r.filePath || '';
  }
  if (!file) return false;
  const to = extOf(file);
  const ctrl = new AbortController();
  const job = dljobs.start({ url: /^https?:/i.test(url) ? url : wc.getURL(), path: file, mime: MIME[to] || mime, totalBytes: buf.length, private: isPrivate(wc), cancel: () => ctrl.abort() });
  const part = file + '.part';
  (async () => {
    if (to === src || !(PICTURES.includes(to) || MOVING.includes(to))) fs.writeFileSync(part, buf);
    else await makePicture({ buf, data, mime, src, info, to, part, job, signal: ctrl.signal });
    if (ctrl.signal.aborted) throw new Error('aborted');
    fs.renameSync(part, file);
    const size = fs.statSync(file).size;
    job.finish('completed', { receivedBytes: size, totalBytes: size });
  })().catch((err) => {
    fs.rmSync(part, { force: true });
    job.finish(ctrl.signal.aborted ? 'cancelled' : 'interrupted', { error: String(err?.message || err) });
  });
  return { kind: 'job', id: job.rec.id };
}

async function makePicture({ buf, data, mime, src, info, to, part, job, signal }) {
  const step = (f) => job.update({ receivedBytes: Math.round(buf.length * f) });
  // PNG, JPEG and a still WebP: made by Chromium, from what it read
  if (info && (to === 'png' || to === 'jpg' || (to === 'webp' && info.frames < 2))) {
    const f = await exclusive(async () => {
      await call('open', data, mime);
      return call('frame', 0, MIME[to]);
    });
    fs.writeFileSync(part, Buffer.from(f.data, 'base64'));
    return;
  }
  const ff = await tools.ffmpeg();
  if (signal.aborted) throw new Error('aborted');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tyranweb-picture-'));
  try {
    const source = path.join(tmp, `source.${src}`);
    fs.writeFileSync(source, buf);
    const moving = ['gif', 'webp', 'mp4', 'webm'].includes(to) && info?.frames > 1;
    // FFmpeg reads it itself: one Chromium could not read (a TIFF), and an animated one, each frame
    // for its own time as the file says
    if (!info || moving) {
      try {
        return await ffmpeg(ff, pictureArgs(to, source, part), { signal });
      } catch (err) {
        if (!info || signal.aborted) throw err;
      }
    }
    // else from the frames Chromium read (an animated WebP an older FFmpeg cannot read; SVG; a still one)
    const n = moving ? Math.min(info.frames, MAX_FRAMES) : 1;
    const list = ['ffconcat version 1.0'];
    await exclusive(async () => {
      await call('open', data, mime);
      for (let i = 0; i < n; i++) {
        if (signal.aborted) throw new Error('aborted');
        const f = await call('frame', i, 'image/png', to === 'mp4');
        const name = `f${String(i).padStart(5, '0')}.png`;
        fs.writeFileSync(path.join(tmp, name), Buffer.from(f.data, 'base64'));
        // (a frame of 10 ms or less shows for 100 ms, as browsers show it)
        list.push(`file '${name}'`, `duration ${((f.ms > 10 ? f.ms : 100) / 1000).toFixed(3)}`);
        step(((i + 1) / n) * 0.8);
      }
    });
    const one = path.join(tmp, 'f00000.png');
    if (!moving) return await ffmpeg(ff, pictureArgs(to, one, part, to === 'mp4' || to === 'webm' ? 'still' : ''), { signal });
    // (the last one listed again, as FFmpeg's concat reader wants, or it would not keep its time)
    list.push(list[list.length - 2]);
    fs.writeFileSync(path.join(tmp, 'list.txt'), list.join('\n') + '\n');
    await ffmpeg(ff, pictureArgs(to, path.join(tmp, 'list.txt'), part, 'list'), { signal });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------- Lưu video thành… / Lưu âm thanh thành…
async function headType(wc, url) {
  try {
    const res = await fetchFrom(wc.session, url, referrerOf(wc), { method: 'HEAD', credentials: 'include', signal: AbortSignal.timeout(5000) });
    return res.ok ? fromMime(res.headers.get('content-type')) : '';
  } catch {
    return '';
  }
}

async function saveMovie(win, wc, url, kind, pick = '') {
  if (!/^https?:/i.test(url)) return { error: 'fetch' };
  const sound = kind === 'audio';
  let src = extOf(urlPath(url));
  if (!known(src) && src !== 'm3u8' && src !== 'mpd') src = (await headType(wc, url)) || (sound ? 'mp3' : 'mp4');
  // (a stream in pieces is no file: Truy tìm video joins it)
  if (src === 'm3u8' || src === 'mpd') return { error: 'stream' };
  const title = sound ? t('Lưu âm thanh thành') : t('Lưu video thành');
  let file = '';
  if (pick) file = await target(win, wc, url, pick, title);
  else {
    const kinds = sound ? [src, ...SOUNDS.filter((x) => x !== src)] : [src, ...VIDEOS.filter((x) => x !== src), 'gif', 'webp', ...SOUNDS.filter((x) => x !== src)];
    const r = await dialog.showSaveDialog(win, {
      title,
      defaultPath: path.join(dljobs.dir(), `${nameFrom(url, wc)}.${src}`),
      filters: kinds.map((x, n) => filter(x, n === 0 ? t('{0} (giữ nguyên)', NAMES[x] || x.toUpperCase()) : !sound && SOUNDS.includes(x) ? t('{0} (chỉ âm thanh)', NAMES[x]) : !sound && (x === 'gif' || x === 'webp') ? t('{0} (ảnh động)', NAMES[x]) : NAMES[x])),
    });
    if (!r.canceled) file = r.filePath || '';
  }
  if (!file) return false;
  const to = extOf(file);
  const ctrl = new AbortController();
  const job = dljobs.start({ url, path: file, mime: MIME[to] || MIME[src] || 'video/mp4', private: isPrivate(wc), cancel: () => ctrl.abort() });
  const source = file + '.source.part';
  const part = file + '.part';
  (async () => {
    const size = await fetchTo(wc, url, source, job, ctrl.signal);
    const have = sniff(head(source)) || src;
    if (have === to || !known(to)) {
      fs.renameSync(source, file);
      fs.rmSync(part, { force: true });
    } else {
      const ff = await tools.ffmpeg();
      if (ctrl.signal.aborted) throw new Error('aborted');
      const s = await streams(ff, source);
      // (the bar fills again while it is made)
      job.update({ receivedBytes: 0, totalBytes: size }, true);
      await ffmpeg(ff, movieArgs(to, s, source, part), { signal: ctrl.signal, duration: s.duration, onPart: (f) => job.update({ receivedBytes: Math.round(size * f) }) });
      fs.renameSync(part, file);
      fs.rmSync(source, { force: true });
    }
    const done = fs.statSync(file).size;
    job.finish('completed', { receivedBytes: done, totalBytes: done });
  })().catch((err) => {
    fs.rmSync(source, { force: true });
    fs.rmSync(part, { force: true });
    job.finish(ctrl.signal.aborted ? 'cancelled' : 'interrupted', { error: String(err?.message || err) });
  });
  return { kind: 'job', id: job.rec.id };
}

// saveMedia(win, wc, { url, kind: 'image' | 'video' | 'audio', to }): in the type `to` (from the menu),
// else in the one picked in the save box
function saveMedia(win, wc, { url, kind, to = '' } = {}) {
  url = String(url || '');
  to = ALIAS[to] || to;
  if (kind === 'image') return to && !PICTURES.includes(to) && !MOVING.includes(to) ? { error: 'type' } : savePicture(win, wc, url, to);
  if (kind === 'video' || kind === 'audio') return to && !known(to) ? { error: 'type' } : saveMovie(win, wc, url, kind, to);
  return { error: 'fetch' };
}

// ---------------------------------------------------------------- Lưu trang thành…
// all of the page as one picture (Chromium draws what is below the window too), else what is in sight
// (the tab's DevTools open: it cannot be asked then). Its debugger may be Giới hạn tốc độ mạng's
// already (main/limits.js): asked through it, and left to it.
async function wholePage(wc) {
  const dbg = wc.debugger;
  const own = !dbg.isAttached();
  try {
    if (own) dbg.attach('1.3');
  } catch {
    return wc.capturePage();
  }
  // (not waited on for ever: a page that does not draw gives what is in sight after 15 s)
  const within = (p) => Promise.race([p, new Promise((ok, no) => setTimeout(() => no(new Error('timeout')), 15000))]);
  try {
    const m = await within(dbg.sendCommand('Page.getLayoutMetrics'));
    const size = m.cssContentSize || m.contentSize;
    const clip = { x: 0, y: 0, width: Math.max(1, Math.ceil(size.width)), height: Math.max(1, Math.min(Math.ceil(size.height), 16384)), scale: 1 };
    const shot = await within(dbg.sendCommand('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip }));
    const img = nativeImage.createFromBuffer(Buffer.from(shot.data, 'base64'));
    if (img.isEmpty()) throw new Error('empty');
    return img;
  } catch {
    return wc.capturePage();
  } finally {
    try {
      if (own) dbg.detach();
    } catch {
      /* (gone) */
    }
  }
}

async function savePage(win, wc, defaultPath) {
  const r = await dialog.showSaveDialog(win, {
    title: t('Lưu trang'),
    defaultPath,
    filters: [
      { name: t('Trang web, hoàn chỉnh'), extensions: ['html', 'htm'] },
      { name: t('Trang web, một tệp (MHTML)'), extensions: ['mhtml', 'mht'] },
      { name: 'PDF', extensions: ['pdf'] },
      ...['png', 'jpg', 'webp'].map((x) => filter(x, t('Ảnh chụp cả trang ({0})', NAMES[x]))),
    ],
  });
  if (r.canceled || !r.filePath) return false;
  const file = r.filePath;
  const to = extOf(file);
  if (to === 'mhtml') await wc.savePage(file, 'MHTML');
  else if (to === 'pdf') fs.writeFileSync(file, await wc.printToPDF({ printBackground: true }));
  else if (to === 'png' || to === 'jpg' || to === 'webp') {
    const img = await wholePage(wc);
    if (img.isEmpty()) return { error: 'capture' };
    if (to === 'png') fs.writeFileSync(file, img.toPNG());
    else if (to === 'jpg') fs.writeFileSync(file, img.toJPEG(92));
    else {
      const f = await exclusive(async () => {
        await call('open', img.toPNG().toString('base64'), 'image/png');
        return call('frame', 0, 'image/webp');
      });
      fs.writeFileSync(file, Buffer.from(f.data, 'base64'));
    }
  } else await wc.savePage(file, 'HTMLComplete'); // (as before, whatever the name ends with)
  return file;
}

module.exports = { saveMedia, mediaInfo, savePage, sniff };
