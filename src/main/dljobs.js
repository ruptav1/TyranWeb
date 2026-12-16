'use strict';
// Downloads TyranWeb makes itself rather than Chromium's own downloader: a stream joined piece by
// piece (Truy tìm video), a post through yt-dlp, a Pixiv animation (Tải từ đường dẫn), a comic chapter
// (Tải truyện tranh). Where their files go and how they are named, and their records in Tải xuống: sent
// to the downloads panel as Electron's own downloads are, kept in its list when done (unless they come
// from a private tab), cancelled from it.
const fs = require('fs');
const path = require('path');
const { app } = require('electron');
const data = require('./data');

const jobs = new Map(); // record id → its cancel
const controls = new Map(); // record id → { pause, resume, rec } (the jobs that can stop and go on)
const live = new Map(); // record id → its record, while it goes (Tải xuống's list, opened meanwhile)
let broadcast = () => {};

function dir() {
  const g = data.settings.data.general;
  return g.downloadDir && fs.existsSync(g.downloadDir) ? g.downloadDir : app.getPath('downloads');
}

const safe = (s) =>
  String(s || 'video')
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/, '')
    .slice(0, 120) || 'video';

// a name not taken yet in its folder (a part file of one being written counts too)
function unique(file) {
  const { dir: d, name, ext } = path.parse(file);
  let out = file;
  for (let i = 1; fs.existsSync(out) || fs.existsSync(out + '.part'); i++) out = path.join(d, `${name} (${i})${ext}`);
  return out;
}

// start({ url, filename, path, mime, totalBytes, private, cancel, pause, resume, id, startTime, extra })
//   → { rec, update(fields), finish(state, fields) }
// (pause / resume: a job that can stop and go on - main/dlfast.js; id, startTime: a download of
// Chromium's handed over to it keeps its row)
function start(o) {
  const rec = {
    id: o.id || data.uid('d'),
    url: o.url,
    filename: o.filename || path.basename(o.path || '') || 'video',
    path: o.path || '',
    mime: o.mime || 'video/mp4',
    totalBytes: o.totalBytes || 0,
    receivedBytes: 0,
    state: 'progressing',
    paused: false,
    canResume: !!o.pause,
    startTime: o.startTime || Date.now(),
    private: !!o.private,
    ...(o.extra || {}), // (a comic chapter's: unit 'pages', its label, pictures done / in all / failed - main/manga.js)
  };
  let told = 0;
  if (o.cancel) jobs.set(rec.id, o.cancel);
  live.set(rec.id, rec);
  if (o.pause) controls.set(rec.id, { pause: o.pause, resume: o.resume, rec });
  broadcast('downloads:update', { ...rec });
  return {
    rec,
    update(fields, now = false) {
      Object.assign(rec, fields);
      if (rec.path) rec.filename = path.basename(rec.path);
      if (now || Date.now() - told > 300) {
        told = Date.now();
        broadcast('downloads:update', { ...rec });
      }
    },
    finish(state, fields = {}) {
      jobs.delete(rec.id);
      controls.delete(rec.id);
      live.delete(rec.id);
      Object.assign(rec, fields, { state, endTime: Date.now() });
      if (rec.path) rec.filename = path.basename(rec.path);
      if (state === 'completed' && !rec.totalBytes) rec.totalBytes = rec.receivedBytes;
      if (!rec.private) {
        data.downloadStore.data.items.unshift({ ...rec });
        data.downloadStore.data.items.splice(500);
        data.downloadStore.save();
      }
      broadcast('downloads:update', { ...rec });
      if (state === 'completed') {
        broadcast('downloads:done', { ...rec });
        require('./filescan').add({ ...rec }); // (marked as from the internet, scanned)
      }
    },
  };
}

function cancel(id) {
  const c = jobs.get(id);
  if (!c) return false;
  c();
  return true;
}

function pause(id) {
  const c = controls.get(id);
  if (!c) return false;
  c.pause();
  return true;
}
function resume(id) {
  const c = controls.get(id);
  if (!c) return false;
  c.resume();
  return true;
}
// the jobs still going: their records (Tải xuống, quitting while downloading: main/dlkeep.js)
const active = () => [...live.values()].map((r) => ({ ...r }));

function init(b) {
  broadcast = b;
}

module.exports = { init, dir, safe, unique, start, cancel, pause, resume, active };
