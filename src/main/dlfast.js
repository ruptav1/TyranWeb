'use strict';
// Tăng tốc độ tải (Settings → Chung → Tải xuống, general.downloadBoost): a file from a server that
// sends it in pieces (a range of its bytes, on request) is fetched over several connections at once,
// as download managers do. Chromium's own download of it is handed over here (main/sessions.js) once
// the server is seen to answer a range; its row in Tải xuống stays the same (main/dljobs.js shows and
// keeps it), paused, resumed and cancelled from there.
//
// Tự nối lại khi tải bị đứng (general.downloadAutoFix): a connection that brings nothing for a while,
// or breaks, is started again from where it was (waiting a little longer each time); a connection
// done early takes over half of the largest piece left, so the last one is not left alone.
// Written into "<file>.part" (taken from the start to its whole size), renamed once whole.
const fs = require('fs');
const path = require('path');
const { app, session } = require('electron');
const data = require('./data');
const dljobs = require('./dljobs');
const { fetchFrom } = require('./mediaprobe');
const { step } = require('./webrequest');

const MIN_SIZE = 2 * 1024 * 1024; // (files from this size up)
const MIN_PIECE = 512 * 1024; // (a piece is split no smaller than twice this)
const STALL = 20000; // (a connection that brings nothing this long is started again)
const TRIES = 10; // (a piece failing this many times in a row: the download failed)
const running = new Map(); // record id → job (quitting: their part files removed)
const log = (...a) => process.env.TYRAN_SHOT && console.log('[dlfast]', ...a); // (the headless tests)

const general = () => data.settings.data.general || {};
const COOKIE = 'x-tyran-cookie';
const PER_LANE = 6; // (Chromium: at most 6 requests at once to a server, from one session)

// The pieces go through sessions of their own (in memory), 6 connections each: the file gets as many
// as chosen, and the site's pages and its other downloads keep theirs (in the user's session, which
// it would otherwise fill). They carry the user's cookies for it (and the page as their Referer) in
// headers of TyranWeb's, made the real ones here; their own cookie jars are left unused.
const lanes = new Map(); // the user's session → its lanes
let laneSeq = 0;
function lane(src, k) {
  let list = lanes.get(src);
  if (!list) lanes.set(src, (list = []));
  while (list.length <= k) {
    const ses = session.fromPartition(`tyran-dlfast-${laneSeq++}`); // (no persist: in memory)
    ses.setUserAgent(src.getUserAgent());
    step(ses, 'onBeforeSendHeaders', 'dlfast', (d, cb) => {
      const headers = {};
      let changed = false;
      for (const [key, v] of Object.entries(d.requestHeaders)) {
        const low = key.toLowerCase();
        if (low === COOKIE) headers.Cookie = v;
        else if (low === 'x-tyran-referer') headers.Referer = v;
        else headers[key] = v;
        changed ||= low === COOKIE || low === 'x-tyran-referer';
      }
      cb(changed ? { requestHeaders: headers } : {});
    });
    list.push(ses);
  }
  return list[k];
}
// the user's cookies for `url`, as a Cookie header's value
async function cookiesFor(src, url) {
  try {
    return (await src.cookies.get({ url })).map((c) => `${c.name}=${c.value}`).join('; ');
  } catch {
    return '';
  }
}
// a piece of `url`, through lane `k`
function piece(o, k, range, signal) {
  const headers = { Range: range, ...(o.cookie ? { [COOKIE]: o.cookie } : {}) };
  return fetchFrom(lane(o.ses, k), o.url, o.ref, { headers, credentials: 'omit', signal, cache: 'no-store', redirect: 'follow' });
}
const connections = () => Math.max(1, Math.min(16, Number(general().downloadConnections) || 8));

// worth asking the server for pieces? (a web address, a size known and big enough)
function wanted(item) {
  return /^https?:/i.test(item.getURL()) && item.getTotalBytes() >= MIN_SIZE;
}

// does the server send `url` in pieces? (one byte asked for: a 206 with the whole size)
async function ranged(ses, url, ref, total) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 10000);
  try {
    const res = await piece({ ses, url, ref, cookie: await cookiesFor(ses, url) }, 0, 'bytes=0-0', ctrl.signal);
    const m = /\/(\d+)\s*$/.exec(res.headers.get('content-range') || '');
    ctrl.abort(); // (its byte is not wanted)
    return res.status === 206 && !!m && Number(m[1]) === total;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

const writeAt = (fd, buf, pos) => new Promise((resolve, reject) => fs.write(fd, buf, 0, buf.length, pos, (err) => (err ? reject(err) : resolve())));
// (a name not taken in its folder now)
function free(file) {
  const { dir, name, ext } = path.parse(file);
  let out = file;
  for (let i = 1; fs.existsSync(out); i++) out = path.join(dir, `${name} (${i})${ext}`);
  return out;
}

// start({ id, url, file, total, ses, ref, mime, private, startTime, many, extra }): the download, its
// row in Tải xuống `id`'s. `many` false: one connection (Tự nối lại alone, with Tăng tốc off)
async function start(o) {
  const total = o.total;
  const want = o.many === false ? 1 : Math.max(1, Math.min(connections(), Math.floor(total / (2 * MIN_PIECE))));
  const ways = Math.ceil(want / PER_LANE);
  o = { ...o, cookie: await cookiesFor(o.ses, o.url) };
  const part = o.file + '.part';
  let fd = null;
  try {
    fd = fs.openSync(part, 'w');
    fs.ftruncateSync(fd, total);
  } catch (err) {
    log('cannot write', part, err.message);
    if (fd !== null) fs.closeSync(fd);
    return null;
  }
  // its pieces: [start, end] each, `pos` the next byte to fetch
  const size = Math.ceil(total / want);
  const pieces = [];
  for (let s = 0; s < total; s += size) pieces.push({ start: s, pos: s, end: Math.min(total, s + size) - 1, lane: pieces.length % ways, fails: 0, ctrl: null, running: false, waiting: false });
  let paused = false;
  let over = false;
  let lastData = Date.now();
  // (a connection bringing nothing for a while is started again; one still waiting for its turn,
  // Chromium sending at most 6 at once to a server, only once none of the others brings anything)
  const dog = setInterval(() => {
    const now = Date.now();
    for (const p of pieces) if (p.ctrl && now - (p.flowing ? p.since : Math.max(p.since, lastData)) > STALL) p.ctrl.abort();
  }, 2000);
  const samples = [];
  const received = () => pieces.reduce((n, p) => n + (p.pos - p.start), 0);
  const left = (p) => p.end - p.pos + 1;

  const job = dljobs.start({
    id: o.id,
    url: o.url,
    path: o.file,
    filename: path.basename(o.file),
    mime: o.mime || 'application/octet-stream',
    totalBytes: total,
    private: o.private,
    startTime: o.startTime,
    extra: { ...(o.extra || {}), receivedBytes: 0, speed: 0, parts: 0 },
    cancel: () => end('cancelled'),
    pause() {
      if (over || paused) return;
      paused = true;
      for (const p of pieces) p.ctrl?.abort();
      job.update({ paused: true, speed: 0, parts: 0 }, true);
    },
    resume() {
      if (over || !paused) return;
      paused = false;
      samples.length = 0;
      job.update({ paused: false }, true);
      fill();
    },
  });
  running.set(o.id, { part, end });
  log('start', o.url.slice(0, 120), total, 'bytes,', pieces.length, 'connections in', ways, 'lanes', o.cookie ? '(with cookies)' : '');

  let told = 0;
  function tell(now = false) {
    const t = Date.now();
    if (!now && t - told < 250) return;
    told = t;
    const got = received();
    samples.push([t, got]);
    while (samples.length > 2 && t - samples[0][0] > 3000) samples.shift();
    const [t0, g0] = samples[0];
    const speed = t > t0 ? Math.round(((got - g0) * 1000) / (t - t0)) : 0;
    job.update({ receivedBytes: got, speed, parts: pieces.filter((p) => p.flowing).length }, now);
  }

  // a piece fetched from where it is; again after a break or a stall; when done, half of the largest
  // piece left taken over
  async function run(p) {
    if (p.running || over || paused || left(p) <= 0) return;
    p.running = true;
    p.flowing = false;
    p.since = Date.now();
    const ctrl = new AbortController();
    p.ctrl = ctrl;
    try {
      const res = await piece(o, p.lane, `bytes=${p.pos}-${p.end}`, ctrl.signal);
      const from = Number((/bytes\s+(\d+)-/.exec(res.headers.get('content-range') || '') || [])[1]);
      if (res.status !== 206 || from !== p.pos) throw new Error(`answered ${res.status} from ${from}`);
      p.flowing = true;
      p.since = Date.now();
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        p.since = lastData = Date.now();
        // (its end may have come nearer: another connection took over its tail)
        let buf = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
        if (buf.length > left(p)) buf = buf.subarray(0, Math.max(0, left(p)));
        if (buf.length) {
          await writeAt(fd, buf, p.pos);
          p.pos += buf.length;
          p.fails = 0;
          tell();
        }
        if (left(p) <= 0) {
          ctrl.abort();
          break;
        }
      }
    } catch (err) {
      if (!over && !paused && left(p) > 0) {
        p.fails++;
        log('piece', p.start, 'broke at', p.pos, `(${p.fails}):`, err.message);
      }
    } finally {
      p.running = false;
      p.flowing = false;
      p.ctrl = null;
    }
    if (over || paused) return;
    if (left(p) > 0) {
      if (p.fails >= TRIES) return end('interrupted');
      // (again from where it was, a little later each time)
      p.waiting = true;
      setTimeout(() => {
        p.waiting = false;
        run(p);
      }, Math.min(30000, 500 * 2 ** Math.min(p.fails, 6)));
      return;
    }
    if (pieces.every((x) => left(x) <= 0)) return end('completed');
    fill();
  }
  // as many connections as there should be: the pieces left, the largest split for an idle one
  function fill() {
    if (over || paused) return;
    for (const p of pieces) if (!p.running && left(p) > 0 && !p.waiting) run(p);
    while (pieces.filter((p) => left(p) > 0).length < want) {
      const big = pieces.filter((p) => left(p) >= 4 * MIN_PIECE).sort((a, b) => left(b) - left(a))[0];
      if (!big) break;
      const mid = big.pos + Math.floor(left(big) / 2);
      const np = { start: mid, pos: mid, end: big.end, lane: pieces.length % ways, fails: 0, ctrl: null, running: false, waiting: false };
      big.end = mid - 1;
      pieces.push(np);
      run(np);
    }
  }
  function end(state) {
    if (over) return;
    over = true;
    clearInterval(dog);
    running.delete(o.id);
    for (const p of pieces) p.ctrl?.abort();
    try {
      fs.closeSync(fd);
    } catch {
      /* (closed) */
    }
    if (state === 'completed') {
      const file = free(o.file);
      try {
        fs.renameSync(part, file);
      } catch (err) {
        log('rename', err.message);
        return job.finish('interrupted', { speed: 0, parts: 0 });
      }
      log('done', file);
      return job.finish('completed', { path: file, receivedBytes: total, speed: 0, parts: 0 });
    }
    fs.rm(part, { force: true }, () => {});
    log(state);
    job.finish(state, { speed: 0, parts: 0 });
  }
  fill();
  tell(true);
  return job;
}

// (TyranWeb quitting: what is still being fetched goes, its part file too)
app.on('will-quit', () => {
  for (const { part, end } of running.values()) {
    end('cancelled');
    try {
      fs.rmSync(part, { force: true });
    } catch {
      /* (in use) */
    }
  }
});

module.exports = { wanted, ranged, start };
