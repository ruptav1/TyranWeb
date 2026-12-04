'use strict';
// Chuyển dữ liệu (Settings → Hồ sơ): the browsers on this computer found by their data folders, each
// with its profiles; from one, its bookmarks, history and sign-ins (cookies) brought into a new
// TyranWeb profile named after that browser (main/profiles.js), sealed there with the profile's key
// (history, bookmarks: main/store.js) or in its own site data (cookies, encrypted by Chromium).
//  - Chromium browsers (Chrome, Edge, Brave, Cốc Cốc, Vivaldi, Opera, Yandex...): Bookmarks (JSON),
//    History and Cookies (SQLite). Their cookies are encrypted: the older way (v10) with a key that
//    Windows unwraps for this account (DPAPI, as the browser itself does); the newer one (v20,
//    "app-bound") can be unwrapped by that browser alone, and is left alone: those sites need signing
//    in again.
//  - Firefox and its kin (LibreWolf, Waterfox, Floorp, Zen...): places.sqlite and cookies.sqlite, as
//    they are. Container and partitioned cookies are left out.
// The files are opened read-only and as they are on disk (SQLite's immutable mode); a browser that
// holds them shut must be closed first. Nothing leaves this computer.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { session } = require('electron');
const data = require('./data');
const profiles = require('./profiles');
const { t } = require('./i18n');

const L = (p) => path.join(process.env.LOCALAPPDATA || '', p);
const R = (p) => path.join(process.env.APPDATA || '', p);
const BROWSERS = [
  { key: 'chrome', name: 'Google Chrome', kind: 'chromium', dir: L('Google/Chrome/User Data') },
  { key: 'edge', name: 'Microsoft Edge', kind: 'chromium', dir: L('Microsoft/Edge/User Data') },
  { key: 'brave', name: 'Brave', kind: 'chromium', dir: L('BraveSoftware/Brave-Browser/User Data') },
  { key: 'coccoc', name: 'Cốc Cốc', kind: 'chromium', dir: L('CocCoc/Browser/User Data') },
  { key: 'vivaldi', name: 'Vivaldi', kind: 'chromium', dir: L('Vivaldi/User Data') },
  { key: 'opera', name: 'Opera', kind: 'chromium', dir: R('Opera Software/Opera Stable'), single: true },
  { key: 'operagx', name: 'Opera GX', kind: 'chromium', dir: R('Opera Software/Opera GX Stable'), single: true },
  { key: 'yandex', name: 'Yandex Browser', kind: 'chromium', dir: L('Yandex/YandexBrowser/User Data') },
  { key: 'thorium', name: 'Thorium', kind: 'chromium', dir: L('Thorium/User Data') },
  { key: 'chromium', name: 'Chromium', kind: 'chromium', dir: L('Chromium/User Data') },
  { key: 'firefox', name: 'Firefox', kind: 'firefox', dir: R('Mozilla/Firefox') },
  { key: 'librewolf', name: 'LibreWolf', kind: 'firefox', dir: R('librewolf') },
  { key: 'waterfox', name: 'Waterfox', kind: 'firefox', dir: R('Waterfox') },
  { key: 'floorp', name: 'Floorp', kind: 'firefox', dir: R('Floorp') },
  { key: 'zen', name: 'Zen', kind: 'firefox', dir: R('zen') },
];

// ---------------------------------------------------------------- SQLite, read-only, as on disk
function openDb(file) {
  const { DatabaseSync } = require('node:sqlite');
  const uri = 'file:///' + encodeURI(file.replace(/\\/g, '/')).replace(/\?/g, '%3F').replace(/#/g, '%23') + '?immutable=1';
  return new DatabaseSync(uri, { readOnly: true });
}
function withDb(file, fn) {
  if (!file || !fs.existsSync(file)) return null;
  let db;
  try {
    db = openDb(file);
    return fn(db);
  } catch (err) {
    if (/busy|locked|unable to open|access/i.test(err.message)) throw Object.assign(new Error('locked'), { code: 'LOCKED' });
    throw err;
  } finally {
    try {
      db?.close();
    } catch {
      /* closed */
    }
  }
}
const count = (file, sql) => {
  try {
    return withDb(file, (db) => db.prepare(sql).get()?.n ?? 0) ?? 0;
  } catch (err) {
    return err.code === 'LOCKED' ? -1 : 0;
  }
};
const readJson = (f) => {
  try {
    return JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch {
    return null;
  }
};

// ---------------------------------------------------------------- finding them
const firstOf = (...files) => files.find((f) => fs.existsSync(f)) || null;
const cookieFile = (dir) => firstOf(path.join(dir, 'Network', 'Cookies'), path.join(dir, 'Cookies'));

function chromiumProfiles(b) {
  if (b.single) return fs.existsSync(path.join(b.dir, 'Bookmarks')) || fs.existsSync(path.join(b.dir, 'History')) ? [{ id: '.', name: b.name, dir: b.dir, root: b.dir }] : [];
  const state = readJson(path.join(b.dir, 'Local State'));
  const cache = state?.profile?.info_cache || {};
  const dirs = new Set(Object.keys(cache));
  try {
    for (const d of fs.readdirSync(b.dir)) if (/^(Default|Profile \d+)$/.test(d)) dirs.add(d);
  } catch {
    /* none */
  }
  return [...dirs]
    .map((d) => ({ id: d, name: String(cache[d]?.name || d), dir: path.join(b.dir, d), root: b.dir }))
    .filter((p) => fs.existsSync(path.join(p.dir, 'Bookmarks')) || fs.existsSync(path.join(p.dir, 'History')));
}

// profiles.ini: [ProfileN] Name, IsRelative, Path
function firefoxProfiles(b) {
  let ini = '';
  try {
    ini = fs.readFileSync(path.join(b.dir, 'profiles.ini'), 'utf8');
  } catch {
    return [];
  }
  const out = [];
  let cur = null;
  for (const raw of ini.split(/\r?\n/)) {
    const line = raw.trim();
    const sec = /^\[(.+)\]$/.exec(line);
    if (sec) {
      cur = /^Profile\d+$/i.test(sec[1]) ? {} : null;
      if (cur) out.push(cur);
      continue;
    }
    const kv = /^([^=]+)=(.*)$/.exec(line);
    if (cur && kv) cur[kv[1].trim()] = kv[2].trim();
  }
  return out
    .filter((p) => p.Path)
    .map((p) => {
      const dir = p.IsRelative === '0' ? p.Path : path.join(b.dir, p.Path);
      return { id: p.Path, name: p.Name || path.basename(dir), dir: path.normalize(dir), root: b.dir };
    })
    .filter((p) => fs.existsSync(path.join(p.dir, 'places.sqlite')));
}

// how a Chromium profile's cookies are kept: { n, locked (app-bound, v20), busy (held shut) }
function chromiumCookieKind(dir) {
  try {
    return (
      withDb(cookieFile(dir), (db) => {
        const rows = db.prepare('select substr(encrypted_value, 1, 3) as p, count(*) as n from cookies group by p').all();
        let n = 0;
        let locked = 0;
        for (const r of rows) {
          const p = Buffer.from(r.p || '').toString('latin1');
          if (p === 'v20') locked += r.n;
          else n += r.n;
        }
        return { n, locked };
      }) || { n: 0, locked: 0 }
    );
  } catch (err) {
    return { n: 0, locked: 0, busy: err.code === 'LOCKED' };
  }
}

// The browsers found, each with its profiles and what they hold
function detect() {
  const found = [];
  for (const b of BROWSERS) {
    if (!fs.existsSync(b.dir)) continue;
    const list = b.kind === 'chromium' ? chromiumProfiles(b) : firefoxProfiles(b);
    if (!list.length) continue;
    const profilesOut = list.map((p) => {
      if (b.kind === 'chromium') {
        const bm = readJson(path.join(p.dir, 'Bookmarks'));
        const history = count(path.join(p.dir, 'History'), 'select count(*) as n from urls');
        const c = chromiumCookieKind(p.dir);
        return { id: p.id, name: p.name, bookmarks: bm ? countChromiumBookmarks(bm) : 0, history, cookies: c.n, cookiesLocked: c.locked, busy: history < 0 || !!c.busy };
      }
      const places = path.join(p.dir, 'places.sqlite');
      const history = count(places, "select count(*) as n from moz_places where url like 'http%' and visit_count > 0");
      const bookmarks = count(places, "select count(*) as n from moz_bookmarks b join moz_places p on p.id = b.fk where b.type = 1 and p.url like 'http%'");
      const cookies = count(path.join(p.dir, 'cookies.sqlite'), "select count(*) as n from moz_cookies where originAttributes = ''");
      return { id: p.id, name: p.name, bookmarks: Math.max(0, bookmarks), history: Math.max(0, history), cookies: Math.max(0, cookies), cookiesLocked: 0, busy: history < 0 || cookies < 0 };
    });
    found.push({ key: b.key, name: b.name, kind: b.kind, profiles: profilesOut });
  }
  return found;
}

// ---------------------------------------------------------------- bookmarks
function countChromiumBookmarks(bm) {
  let n = 0;
  const walk = (node) => {
    if (!node) return;
    if (node.type === 'url') n++;
    for (const c of node.children || []) walk(c);
  };
  for (const r of Object.values(bm.roots || {})) if (r && typeof r === 'object') walk(r);
  return n;
}

// [{ folder: 'bar' | 'other' | <name path>, title, url, created }] from Chromium's Bookmarks
function chromiumBookmarks(dir) {
  const bm = readJson(path.join(dir, 'Bookmarks'));
  const out = [];
  const time = (v) => {
    const n = Number(v);
    return n > 0 ? Math.round(n / 1000 - 11644473600000) : Date.now();
  };
  const walk = (node, folder) => {
    for (const c of node?.children || []) {
      if (c.type === 'url' && /^https?:/i.test(c.url || '')) out.push({ folder, title: c.name || c.url, url: c.url, created: time(c.date_added) });
      else if (c.type === 'folder') walk(c, (folder === 'bar' || folder === 'other' ? '' : folder + ' / ') + (c.name || t('Thư mục')));
    }
  };
  walk(bm?.roots?.bookmark_bar, 'bar');
  walk(bm?.roots?.other, 'other');
  if (bm?.roots?.synced?.children?.length) walk(bm.roots.synced, t('Dấu trang di động'));
  return out;
}

// ...and from Firefox's places.sqlite (toolbar → the bar, menu and unsorted → others)
function firefoxBookmarks(dir) {
  return (
    withDb(path.join(dir, 'places.sqlite'), (db) => {
      const rows = db.prepare('select b.id, b.type, b.parent, b.title, b.dateAdded as added, b.guid, p.url from moz_bookmarks b left join moz_places p on p.id = b.fk order by b.parent, b.position').all();
      const byId = new Map(rows.map((r) => [r.id, r]));
      const ROOTS = { toolbar_____: 'bar', unfiled_____: 'other', menu________: t('Menu dấu trang'), mobile______: t('Dấu trang di động') };
      const folderOf = (id) => {
        const names = [];
        let r = byId.get(id);
        while (r && !ROOTS[r.guid] && r.guid !== 'root________') {
          names.unshift(r.title || t('Thư mục'));
          r = byId.get(r.parent);
        }
        const root = r && ROOTS[r.guid];
        if (!root) return 'other';
        if (!names.length) return root;
        return (root === 'bar' || root === 'other' ? '' : root + ' / ') + names.join(' / ');
      };
      return rows
        .filter((r) => r.type === 1 && /^https?:/i.test(r.url || ''))
        .map((r) => ({ folder: folderOf(r.parent), title: r.title || r.url, url: r.url, created: r.added ? Math.round(Number(r.added) / 1000) : Date.now() }));
    }) || []
  );
}

// put into a profile's bookmarks: folders made by name, the same address in the same folder once
function addBookmarks(store, list) {
  const d = store.data;
  const byName = new Map(d.folders.map((f) => [f.name, f.id]));
  const seen = new Set(d.items.map((b) => b.folder + '|' + b.url));
  let n = 0;
  for (const b of list) {
    let folder = b.folder;
    if (folder !== 'bar' && folder !== 'other') {
      let id = byName.get(folder);
      if (!id) {
        id = data.uid('f');
        d.folders.push({ id, name: String(folder).slice(0, 120) });
        byName.set(folder, id);
      }
      folder = id;
    }
    if (seen.has(folder + '|' + b.url)) continue;
    seen.add(folder + '|' + b.url);
    d.items.push({ id: data.uid('b'), url: String(b.url).slice(0, 8192), title: String(b.title || b.url).slice(0, 500), folder, created: b.created || Date.now() });
    n++;
  }
  store.flush();
  return n;
}

// ---------------------------------------------------------------- history
function chromiumHistory(dir, limit) {
  return (
    withDb(path.join(dir, 'History'), (db) => {
      const q = db.prepare("select u.url as url, u.title as title, v.visit_time as t from visits v join urls u on u.id = v.url where u.url like 'http%' order by v.visit_time desc limit ?");
      q.setReadBigInts(true); // (Chromium's times: microseconds since 1601, past what a JS number holds exactly)
      return q.all(limit).map((r) => ({ url: r.url, title: r.title, time: Math.round(Number(r.t) / 1000 - 11644473600000) }));
    }) || []
  );
}
function firefoxHistory(dir, limit) {
  return (
    withDb(path.join(dir, 'places.sqlite'), (db) =>
      db
        .prepare("select p.url as url, p.title as title, v.visit_date as t from moz_historyvisits v join moz_places p on p.id = v.place_id where p.url like 'http%' order by v.visit_date desc limit ?")
        .all(limit)
        .map((r) => ({ url: r.url, title: r.title, time: Math.round(Number(r.t) / 1000) }))
    ) || []
  );
}
function addHistory(store, list) {
  const visits = store.data.visits;
  const seen = new Set(visits.map((v) => v.time + '|' + v.url));
  let n = 0;
  for (const v of list) {
    if (!v.url || !(v.time > 0) || seen.has(v.time + '|' + v.url)) continue;
    visits.push({ id: data.uid('h'), url: String(v.url).slice(0, 8192), title: String(v.title || v.url).slice(0, 500), favicon: '', time: v.time });
    n++;
  }
  visits.sort((a, b) => a.time - b.time);
  if (visits.length > data.MAX_VISITS) visits.splice(0, visits.length - data.MAX_VISITS);
  store.flush();
  return n;
}

// ---------------------------------------------------------------- cookies
// Windows unwraps the browser's own cookie key for this account (as the browser does)
function dpapiUnprotect(buf) {
  return new Promise((ok, no) => {
    const ps = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', "Add-Type -AssemblyName System.Security; $b = [Convert]::FromBase64String([Console]::In.ReadToEnd().Trim()); [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Unprotect($b, $null, 'CurrentUser'))"], { windowsHide: true });
    let out = '';
    ps.stdout.on('data', (d) => (out += d));
    ps.on('error', no);
    ps.on('close', (code) => (code === 0 && out.trim() ? ok(Buffer.from(out.trim(), 'base64')) : no(new Error('dpapi'))));
    ps.stdin.end(buf.toString('base64'));
  });
}
async function chromiumKey(root) {
  const enc = readJson(path.join(root, 'Local State'))?.os_crypt?.encrypted_key;
  if (!enc) return null;
  const raw = Buffer.from(enc, 'base64');
  if (raw.subarray(0, 5).toString('latin1') !== 'DPAPI') return null;
  const key = await dpapiUnprotect(raw.subarray(5)).catch(() => null);
  return key && key.length === 32 ? key : null;
}
const SAME_SITE = { '-1': 'unspecified', 0: 'no_restriction', 1: 'lax', 2: 'strict' };
async function chromiumCookies(p) {
  const file = cookieFile(p.dir);
  const key = await chromiumKey(p.root);
  const out = [];
  let locked = 0;
  withDb(file, (db) => {
    const version = Number(db.prepare("select value from meta where key = 'version'").get()?.value) || 0;
    const rows = db.prepare('select * from cookies');
    rows.setReadBigInts(true);
    for (const r of rows.all()) {
      const persistent = r.is_persistent ?? r.has_expires ?? 1;
      if (!persistent || (r.top_frame_site_key && String(r.top_frame_site_key) !== '')) continue;
      let value = r.value || '';
      const ev = r.encrypted_value ? Buffer.from(r.encrypted_value) : Buffer.alloc(0);
      if (ev.length) {
        const kind = ev.subarray(0, 3).toString('latin1');
        if (kind === 'v20') {
          locked++;
          continue;
        }
        if (kind !== 'v10' || !key) continue;
        try {
          const d = crypto.createDecipheriv('aes-256-gcm', key, ev.subarray(3, 15));
          d.setAuthTag(ev.subarray(ev.length - 16));
          let plain = Buffer.concat([d.update(ev.subarray(15, ev.length - 16)), d.final()]);
          if (version >= 24) plain = plain.subarray(32); // (the host's hash first, since Chromium 130)
          value = plain.toString('utf8');
        } catch {
          continue;
        }
      }
      const expires = Math.round(Number(r.expires_utc) / 1e6 - 11644473600);
      out.push({ host: r.host_key, name: r.name, value, path: r.path || '/', secure: !!r.is_secure, httpOnly: !!r.is_httponly, sameSite: SAME_SITE[String(r.samesite)] || 'unspecified', expires });
    }
  });
  return { list: out, locked };
}
const FF_SAME_SITE = { 0: 'no_restriction', 1: 'lax', 2: 'strict' };
function firefoxCookies(p) {
  const list =
    withDb(path.join(p.dir, 'cookies.sqlite'), (db) =>
      db
        .prepare("select host, name, value, path, expiry, isSecure, isHttpOnly, sameSite from moz_cookies where originAttributes = ''")
        .all()
        .map((r) => {
          const e = Number(r.expiry);
          return { host: r.host, name: r.name, value: r.value, path: r.path || '/', secure: !!r.isSecure, httpOnly: !!r.isHttpOnly, sameSite: FF_SAME_SITE[r.sameSite] || 'unspecified', expires: e > 1e11 ? Math.round(e / 1000) : e };
        })
    ) || [];
  return { list, locked: 0 };
}
// into a profile's own site data (Chromium encrypts them there)
async function addCookies(profileId, list) {
  const ses = session.fromPartition(data.partitionOf(profileId));
  const now = Date.now() / 1000;
  let n = 0;
  for (const c of list) {
    if (!c.host || !c.name || !(c.expires > now)) continue;
    const host = c.host.replace(/^\./, '');
    const sameSite = c.sameSite === 'no_restriction' && !c.secure ? 'lax' : c.sameSite;
    try {
      await ses.cookies.set({ url: `${c.secure ? 'https' : 'http'}://${host}${c.path || '/'}`, name: c.name, value: c.value, ...(c.host.startsWith('.') ? { domain: c.host } : {}), path: c.path || '/', secure: c.secure, httpOnly: c.httpOnly, expirationDate: c.expires, sameSite });
      n++;
    } catch {
      /* (one Chromium will not take as it is) */
    }
  }
  await ses.cookies.flushStore();
  return n;
}

// ---------------------------------------------------------------- bringing one over
// what: { bookmarks, history, cookies } -> { profile, bookmarks, history, cookies, cookiesLocked }
async function importFrom(browserKey, profileId, what = {}) {
  const b = BROWSERS.find((x) => x.key === browserKey);
  if (!b || !fs.existsSync(b.dir)) throw new Error(t('Không tìm thấy trình duyệt này'));
  const p = (b.kind === 'chromium' ? chromiumProfiles(b) : firefoxProfiles(b)).find((x) => x.id === profileId);
  if (!p) throw new Error(t('Không tìm thấy hồ sơ này'));
  // (read everything first: a browser holding its files shut makes no empty profile)
  const got = { bookmarks: [], history: [], cookies: { list: [], locked: 0 } };
  try {
    if (what.bookmarks) got.bookmarks = b.kind === 'chromium' ? chromiumBookmarks(p.dir) : firefoxBookmarks(p.dir);
    if (what.history) got.history = b.kind === 'chromium' ? chromiumHistory(p.dir, data.MAX_VISITS) : firefoxHistory(p.dir, data.MAX_VISITS);
    if (what.cookies) got.cookies = b.kind === 'chromium' ? await chromiumCookies(p) : firefoxCookies(p);
  } catch (err) {
    if (err.code === 'LOCKED') throw new Error(t('{0} đang mở và giữ dữ liệu của nó: hãy đóng {0} rồi thử lại', b.name));
    throw err;
  }
  const made = profiles.create({ name: b.name, source: b.key });
  const stores = data.profileStores(made.id);
  const out = { profile: made, bookmarks: 0, history: 0, cookies: 0, cookiesLocked: got.cookies.locked };
  if (got.bookmarks.length) {
    stores.bookmarks.data.items = []; // (the browser's own in place of TyranWeb's first ones)
    out.bookmarks = addBookmarks(stores.bookmarks, got.bookmarks);
  }
  if (got.history.length) out.history = addHistory(stores.history, got.history);
  if (got.cookies.list.length) out.cookies = await addCookies(made.id, got.cookies.list);
  return out;
}

module.exports = { detect, importFrom };
