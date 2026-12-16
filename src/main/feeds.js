'use strict';
// Tin RSS: the feeds followed, the last items of each and the ones opened, kept in the profile's own
// feeds.json, sealed with its key as its history is (data.js). The UI reads them, fetches the feeds
// through here every half hour and reads them itself (ui/js/feeds.js): fetched through the tabs' own
// session, so Đổi vị trí's Tor takes them too, without its cookies.
const data = require('./data');

const MAX_BYTES = 4 * 1024 * 1024;
const MAX_FEEDS = 300;
const MAX_ITEMS = 60; // (a feed's items kept)
const MAX_READ = 6000;

const str = (v, n) => String(v ?? '').slice(0, n);
const httpUrl = (u) => {
  try {
    const x = new URL(String(u || ''));
    return /^https?:$/.test(x.protocol) ? x.href : '';
  } catch {
    return '';
  }
};

function get() {
  return data.feedStore.data;
}

// the UI's list, items and opened items, checked before they are kept
function set(patch) {
  const d = data.feedStore.data;
  if (Array.isArray(patch?.feeds)) {
    d.feeds = patch.feeds
      .slice(0, MAX_FEEDS)
      .map((f) => ({ id: str(f.id, 40), url: httpUrl(f.url), title: str(f.title, 300), site: httpUrl(f.site), added: Number(f.added) || Date.now(), checked: Number(f.checked) || 0, error: str(f.error, 200) }))
      .filter((f) => f.id && f.url);
    const ids = new Set(d.feeds.map((f) => f.id));
    for (const k of Object.keys(d.items || {})) if (!ids.has(k)) delete d.items[k];
  }
  if (patch?.items && typeof patch.items === 'object') {
    d.items ||= {};
    const ids = new Set(d.feeds.map((f) => f.id));
    for (const [k, list] of Object.entries(patch.items)) {
      if (!ids.has(k) || !Array.isArray(list)) continue;
      d.items[k] = list.slice(0, MAX_ITEMS).map((i) => ({ id: str(i.id, 600), title: str(i.title, 500), link: httpUrl(i.link), date: Number(i.date) || 0, text: str(i.text, 400) }));
    }
  }
  if (Array.isArray(patch?.read)) d.read = patch.read.map((x) => str(x, 600)).slice(-MAX_READ);
  data.feedStore.save();
  return true;
}

// a feed (or a page naming one): { ok, status, type, url, text }
async function fetchFeed(url) {
  url = httpUrl(url);
  if (!url) return { ok: false, status: 0, error: 'url' };
  const ses = require('./sessions').browsing();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 20e3);
  try {
    const res = await ses.fetch(url, {
      signal: ctrl.signal,
      credentials: 'omit',
      cache: 'no-store',
      headers: { Accept: 'application/rss+xml, application/atom+xml, application/feed+json, application/xml;q=0.9, text/xml;q=0.9, text/html;q=0.8, */*;q=0.5' },
    });
    const len = Number(res.headers.get('content-length')) || 0;
    if (len > MAX_BYTES) return { ok: false, status: res.status, error: 'size' };
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > MAX_BYTES) return { ok: false, status: res.status, error: 'size' };
    const type = res.headers.get('content-type') || '';
    // (the text in the charset it says it is in; UTF-8 when it says none)
    const cs = /charset=["']?([\w-]+)/i.exec(type)?.[1] || /^<\?xml[^>]*encoding=["']([\w-]+)/i.exec(buf.subarray(0, 200).toString('latin1'))?.[1] || 'utf-8';
    let text;
    try {
      text = new TextDecoder(cs.toLowerCase()).decode(buf);
    } catch {
      text = buf.toString('utf8');
    }
    return { ok: res.ok, status: res.status, type, url: res.url || url, text };
  } catch (err) {
    return { ok: false, status: 0, error: ctrl.signal.aborted ? 'timeout' : String(err?.message || err).slice(0, 200) };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { get, set, fetchFeed };
