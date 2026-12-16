'use strict';
// Chặn trang lừa đảo (privacy.safeBrowsing): a page on a list of phishing or malware sites is not
// opened; the tab's error page says which list has it, and can open it anyway (that host, this run).
// A frame from one of them is stopped without a word. The lists, fetched by TyranWeb itself:
//  - phishing-filter (gitlab.com/malware-filter/phishing-filter, its lists CC BY-SA 4.0, from
//    OpenPhish, IPThreat and PhishTank): sites, and addresses on shared sites (bit.ly/..., forms on
//    docs.google.com...), of phishing pages;
//  - urlhaus-filter's online domains (gitlab.com/malware-filter/urlhaus-filter, CC0, from URLhaus):
//    sites spreading malware now.
// They are kept in the data folder and fetched again when 12 hours old (as often as they are made),
// in the background; until the first ones are there, nothing is stopped.
const fs = require('fs');
const path = require('path');
const { net } = require('electron');
const data = require('./data');
const { step } = require('./webrequest');

const LISTS = [
  {
    kind: 'phishing',
    file: 'phishing-filter.txt',
    urls: ['https://malware-filter.gitlab.io/malware-filter/phishing-filter.txt', 'https://curbengh.github.io/phishing-filter/phishing-filter.txt'],
  },
  {
    kind: 'malware',
    file: 'urlhaus-domains.txt',
    urls: ['https://malware-filter.gitlab.io/malware-filter/urlhaus-filter-domains-online.txt', 'https://curbengh.github.io/urlhaus-filter/urlhaus-filter-domains-online.txt'],
  },
];
const DIR = path.join(data.dir, 'safebrowse');
const MAX_AGE = 12 * 3600e3;
const MAX_SIZE = 16 * 1024 * 1024;

let hosts = new Map(); // host -> kind (the host and the hosts under it)
let paths = new Map(); // host -> [[address start (path + query, lower case), kind]]
let ready = false;
const allowed = new Set(); // hosts opened anyway (this run)
const blocked = new Map(); // addresses stopped lately -> kind (for the tab's error page)

const isIp = (h) => /^[\d.]+$/.test(h) || h.includes(':');
// (what may follow an address start: its end or a separator, as ^ in the lists means)
const isSep = (c) => !/[a-z0-9_\-.%]/.test(c);

function parse(text, kind, into) {
  for (let line of text.split('\n')) {
    line = line.trim();
    if (!line || line[0] === '!' || line[0] === '#' || line[0] === '[') continue;
    if (line.startsWith('||')) {
      const m = /^\|\|([^/^$|*]+)(\/[^^$*]*)?\^?(\$[^/]*)?$/.exec(line);
      if (!m) continue;
      const host = m[1].toLowerCase();
      const p = (m[2] || '').replace(/&amp;/g, '&').toLowerCase();
      if (!p || p === '/') into.hosts.set(host, kind);
      else {
        if (!into.paths.has(host)) into.paths.set(host, []);
        into.paths.get(host).push([p, kind]);
      }
    } else if (/^[a-z0-9.\-_:[\]]+$/i.test(line)) into.hosts.set(line.toLowerCase().replace(/^\[|\]$/g, ''), kind);
  }
}

function load() {
  const into = { hosts: new Map(), paths: new Map() };
  let any = false;
  for (const l of LISTS) {
    try {
      parse(fs.readFileSync(path.join(DIR, l.file), 'utf8'), l.kind, into);
      any = true;
    } catch {
      /* not fetched yet */
    }
  }
  hosts = into.hosts;
  paths = into.paths;
  ready = any;
}

// the kind of list an address is on ('phishing' | 'malware'), or null
function verdict(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host || allowed.has(host)) return null;
  const rest = (u.pathname + u.search).toLowerCase();
  let d = host;
  for (;;) {
    const k = hosts.get(d);
    if (k) return k;
    for (const [p, kind] of paths.get(d) || []) if (rest.startsWith(p) && (rest.length === p.length || isSep(rest[p.length]))) return kind;
    const i = d.indexOf('.');
    if (i < 0 || isIp(host)) return null;
    d = d.slice(i + 1);
  }
}

function check(d, cb) {
  if (!ready || (d.resourceType !== 'mainFrame' && d.resourceType !== 'subFrame')) return cb({});
  const kind = verdict(d.url);
  if (!kind) return cb({});
  if (d.resourceType === 'mainFrame') {
    blocked.set(d.url, kind);
    if (blocked.size > 50) blocked.delete(blocked.keys().next().value);
    // (a page stopped here fails without a word to the tab, no did-fail-load: the tab is told)
    try {
      const wc = d.webContents;
      const host = wc?.hostWebContents;
      if (host && !host.isDestroyed()) host.send('safe:blocked', { wcId: wc.id, url: d.url, kind });
    } catch {
      /* the tab is gone */
    }
  }
  cb({ cancel: true });
}

// ---------------------------------------------------------------- fetching the lists
async function fetchList(l) {
  for (const url of l.urls) {
    try {
      const res = await net.fetch(url, { cache: 'no-store' });
      if (!res.ok) continue;
      const text = await res.text();
      // (a list, not an error page: its header, and many lines)
      if (text.length > MAX_SIZE || !/^[!#] ?Title:/m.test(text.slice(0, 600)) || text.split('\n').length < 100) continue;
      fs.mkdirSync(DIR, { recursive: true });
      const f = path.join(DIR, l.file);
      fs.writeFileSync(f + '.tmp', text);
      fs.renameSync(f + '.tmp', f);
      return true;
    } catch {
      /* the next mirror */
    }
  }
  return false;
}
const ageOf = (l) => {
  try {
    return Date.now() - fs.statSync(path.join(DIR, l.file)).mtimeMs;
  } catch {
    return Infinity;
  }
};
let refreshing = null;
function refresh(force = false) {
  if (refreshing) return refreshing;
  refreshing = (async () => {
    let changed = false;
    for (const l of LISTS) if (force || ageOf(l) > MAX_AGE) changed = (await fetchList(l)) || changed;
    if (changed || !ready) load();
  })().finally(() => (refreshing = null));
  return refreshing;
}

let timer = null;
let started = false;
function start() {
  if (started) return;
  started = true;
  load();
  setTimeout(() => refresh().catch(() => {}), ready ? 30e3 : 3e3);
  timer = setInterval(() => refresh().catch(() => {}), 3 * 3600e3);
  timer.unref?.();
}

// the step a session takes now (at its setup, and when the settings change)
function apply(ses, privacy) {
  const on = privacy.safeBrowsing !== false;
  if (on) start();
  step(ses, 'onBeforeRequest', 'safe', on ? check : null);
}

// For the tab's error page: the kind of list a page stopped is on ('' none).
function stoppedKind(url) {
  return blocked.get(url) || (ready ? verdict(url) : null) || '';
}
// that page's host, opened anyway from now on (this run)
function allow(url) {
  try {
    const host = new URL(url).hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (!host) return false;
    allowed.add(host);
    blocked.delete(url);
    return true;
  } catch {
    return false;
  }
}

module.exports = { apply, verdict, stoppedKind, allow, refresh, _parse: parse };
