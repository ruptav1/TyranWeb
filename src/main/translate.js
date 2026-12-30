'use strict';
// Dịch trang, as in Chrome: the page translated where it is, in its own tab. The page's side is in
// src/preload/webview.js: it sends its text a paragraph at a time (the paragraph's text pieces, the
// links and bold words in it apart), and puts what comes back in place of the original, which it
// keeps to put back. Here the paragraphs go to Google Translate (the endpoint Google's own pages
// use, no key; through the tab's own session, so a VPN or Tor tab's text goes that way too, and
// without its cookies) and come back in pieces again.
// A tab stays translated, through the pages it goes to and what they add later, until the original
// is asked for (UI: translate.js).
const { ipcMain, webFrameMain } = require('electron');

const ENDPOINT = 'https://translate.googleapis.com/translate_a/t?client=gtx&format=html&sl=auto&tl=';
const LANG_RE = /^[a-z]{2,3}(-[A-Za-z]{2,4})?$/;
const MAX_PIECES = 120; // a page's batch: paragraphs, and characters in them
const MAX_CHARS = 12000;
const REQUEST_CHARS = 4500; // one request to Google
const PARALLEL = 4; // requests at once, all tabs together

const tabs = new Map(); // webContents id -> { tl, busy, error, langs: Map(lang -> characters), quiet }
const hooked = new WeakSet();

// ---------------------------------------------------------------- paragraphs <-> Google's HTML
const base = (lang) => String(lang || '').toLowerCase().split('-')[0];

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const unesc = (s) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] !== '#') return NAMED[e.toLowerCase()] ?? m;
    const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
  });
// (a line break the page shows, as in a comment, goes as <br> and comes back as one)
const plain = (s) => unesc(s.replace(/ *<br\s*\/?> */gi, '\n').replace(/<[^>]*>/g, ''));
// (no space before a comma, a full stop or a closing bracket, which Google leaves after its tags;
// nor before ; : ! ?, but in French)
const tidy = (s, tl) => {
  s = s.replace(/[^\S\n]+([,.)\]}、。，．])/g, '$1');
  return base(tl) === 'fr' ? s : s.replace(/[^\S\n]+([;:!?])/g, '$1');
};

// a paragraph's pieces as one text for Google: each in a tag of its own, so they come back apart
// (in the order the language puts them)
function toHtml(parts) {
  const html = (p) => esc(p).replace(/\n/g, '<br>');
  if (parts.length === 1) return html(parts[0]);
  return parts.map((p, i) => `<a i=${i}>${html(p)}</a>`).join('');
}

// and back: the pieces in the order the translation has them, one to each piece of the page in
// turn, so a sentence reads in the language's own order (a bold word or a link may then fall on the
// word beside it: the page's elements never move, so its scripts go on working); what falls
// outside the tags joins the piece before it, or before the first tag the first piece
function fromHtml(html, n) {
  if (n === 1) return [plain(html)];
  const out = new Array(n).fill('');
  const re = /<a\s+i\s*=\s*"?\d+"?\s*>([\s\S]*?)<\/a>/gi;
  let last = 0;
  let k = -1;
  let m;
  while ((m = re.exec(html))) {
    const gap = plain(html.slice(last, m.index));
    last = re.lastIndex;
    if (k < 0) out[0] += gap;
    else out[k] += gap;
    k = Math.min(k + 1, n - 1);
    out[k] += plain(m[1]);
  }
  if (k < 0) out[0] = plain(html);
  else out[k] += plain(html.slice(last));
  return out;
}

// ---------------------------------------------------------------- Google
const cache = new Map(); // `${tl}\n${html}` -> [html, lang]; the latest last
const CACHE_MAX = 6000;
function remember(key, value) {
  cache.delete(key);
  cache.set(key, value);
  if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
}

let running = 0;
const waiting = [];
async function slot(fn) {
  if (running >= PARALLEL) await new Promise((r) => waiting.push(r));
  running++;
  try {
    return await fn();
  } finally {
    running--;
    waiting.shift()?.();
  }
}

// some texts in one request: [[html, lang]] in their order
async function request(ses, tl, texts, interactive = false) {
  const body = texts.map((q) => 'q=' + encodeURIComponent(q)).join('&');
  for (let attempt = 0; ; attempt++) {
    try {
      const send = () =>
        ses.fetch(ENDPOINT + encodeURIComponent(tl), {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
          body,
          credentials: 'omit',
          signal: AbortSignal.timeout(interactive ? 3500 : 20000),
          ...(interactive ? { cache: 'no-store', redirect: 'error' } : {}),
        });
      // A submitted search must not wait behind an entire page's translation.
      const res = await (interactive ? send() : slot(send));
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const json = await res.json();
      // one text: ["html"] or [["html", "lang"]]; more: [["html", "lang"], ...]
      const rows = (Array.isArray(json) ? json : [json]).map((r) => (Array.isArray(r) ? [String(r[0] ?? ''), String(r[1] || '')] : [String(r ?? ''), '']));
      if (rows.length !== texts.length) throw new Error('Unexpected answer');
      return rows;
    } catch (err) {
      if (interactive || attempt >= 1) throw err;
      await new Promise((r) => setTimeout(r, 900));
    }
  }
}

// Submitted keywords only. Never use the page cache shared between tabs.
async function keywords(ses, tl, parts) {
  const rows = await request(ses, tl, parts.map(esc), true);
  return rows.map(([html, source], i) => {
    if (source === tl || (tl === 'zh-CN' && source === 'zh')) return parts[i];
    const text = plain(html).trim();
    if (!text || text.length > REQUEST_CHARS || /[\r\n]/.test(text)) throw Error('Invalid translation');
    // More natural pet terms in Chinese media searches. Leave names like 熊猫 intact.
    if (tl === 'zh-CN') return text.replace(/^猫(?=视频|照片|图片|直播)/u, '猫咪').replace(/^狗(?=视频|照片|图片|直播)/u, '狗狗');
    return text;
  });
}

async function translateHtml(ses, tl, htmls) {
  const out = new Array(htmls.length);
  const todo = [];
  htmls.forEach((html, i) => {
    const hit = cache.get(tl + '\n' + html);
    if (hit) {
      remember(tl + '\n' + html, hit);
      out[i] = hit;
    } else todo.push(i);
  });
  // (the rest in requests of a few thousand characters)
  const groups = [];
  let cur = [];
  let size = 0;
  for (const i of todo) {
    if (cur.length && size + htmls[i].length > REQUEST_CHARS) {
      groups.push(cur);
      cur = [];
      size = 0;
    }
    cur.push(i);
    size += htmls[i].length;
  }
  if (cur.length) groups.push(cur);
  await Promise.all(
    groups.map(async (g) => {
      const rows = await request(
        ses,
        tl,
        g.map((i) => htmls[i])
      );
      g.forEach((i, k) => {
        out[i] = rows[k];
        remember(tl + '\n' + htmls[i], rows[k]);
      });
    })
  );
  return out;
}

// ---------------------------------------------------------------- tabs

function stateOf(wc) {
  const s = tabs.get(wc.id);
  if (!s) return { wcId: wc.id, on: false };
  // the page's language: the one most of its text was in, apart from the one it goes to
  let sl = '';
  let most = 0;
  for (const [lang, n] of s.langs) if (base(lang) !== base(s.tl) && n > most) [sl, most] = [lang, n];
  return { wcId: wc.id, on: true, tl: s.tl, sl, busy: s.busy > 0 || s.quiet, error: s.error };
}

// (the window's tab, a little after the change: a page sends many batches)
const timers = new Map();
function notify(wc) {
  if (timers.has(wc.id)) return;
  timers.set(
    wc.id,
    setTimeout(() => {
      timers.delete(wc.id);
      if (!wc.isDestroyed()) wc.hostWebContents?.send('translate:state', stateOf(wc));
    }, 120)
  );
}

const pageFrame = (f) => {
  try {
    return f && /^(https?|file):/i.test(f.url);
  } catch {
    return false;
  }
};
function tell(frame, tl) {
  try {
    if (pageFrame(frame)) frame.send('tyran:translate', tl);
  } catch {
    /* gone */
  }
}
function tellAll(wc, tl) {
  for (const f of wc.mainFrame?.framesInSubtree || []) tell(f, tl);
}

// (once for each tab: the pages it goes to, and frames that load later, are translated too)
function hook(wc) {
  if (hooked.has(wc)) return;
  hooked.add(wc);
  wc.on('dom-ready', () => {
    const s = tabs.get(wc.id);
    if (!s) return;
    s.langs.clear();
    s.error = false;
    expectWork(wc, s);
    tell(wc.mainFrame, s.tl);
  });
  wc.on('did-frame-finish-load', (e, isMain, pid, rid) => {
    const s = tabs.get(wc.id);
    if (s && !isMain) tell(webFrameMain.fromId(pid, rid), s.tl);
  });
  wc.once('destroyed', () => tabs.delete(wc.id));
}

// (the button turns while the page is read; a page with nothing to send stops it soon)
function expectWork(wc, s) {
  clearTimeout(s.quietTimer);
  s.quiet = true;
  s.quietTimer = setTimeout(() => {
    s.quiet = false;
    notify(wc);
  }, 2500);
  notify(wc);
}

function start(wc, tl) {
  if (!wc || wc.isDestroyed() || !LANG_RE.test(String(tl || ''))) return stateOf(wc);
  const prev = tabs.get(wc.id);
  if (prev) clearTimeout(prev.quietTimer);
  const s = { tl, busy: 0, error: false, langs: new Map(), quiet: false, quietTimer: 0 };
  tabs.set(wc.id, s);
  hook(wc);
  expectWork(wc, s);
  // (again from the start, when it was translated already: what failed goes again)
  if (prev) tellAll(wc, null);
  tellAll(wc, tl);
  return stateOf(wc);
}

function stop(wc) {
  if (!wc || wc.isDestroyed()) return { on: false };
  const s = tabs.get(wc.id);
  if (s) clearTimeout(s.quietTimer);
  tabs.delete(wc.id);
  tellAll(wc, null);
  notify(wc);
  return stateOf(wc);
}

// a frame's batch: [[piece, ...], ...] -> [[translated piece, ...], ...] (null: not now)
async function batch(e, tl, paragraphs) {
  const wc = e.sender;
  const s = tabs.get(wc.id);
  if (!s || s.tl !== tl || !Array.isArray(paragraphs) || !paragraphs.length || paragraphs.length > MAX_PIECES) return null;
  let chars = 0;
  for (const p of paragraphs) {
    if (!Array.isArray(p) || !p.length || p.length > 200 || p.some((x) => typeof x !== 'string')) return null;
    for (const x of p) chars += x.length;
  }
  if (chars > MAX_CHARS) return null;
  s.busy++;
  s.quiet = false;
  clearTimeout(s.quietTimer);
  notify(wc);
  try {
    const rows = await translateHtml(wc.session, tl, paragraphs.map(toHtml));
    rows.forEach(([, lang], i) => {
      if (lang) s.langs.set(lang, (s.langs.get(lang) || 0) + paragraphs[i].reduce((n, x) => n + x.length, 0));
    });
    s.error = false;
    return rows.map(([html], i) => fromHtml(html, paragraphs[i].length).map((x) => tidy(x, tl)));
  } catch (err) {
    console.warn('[translate]', err.message);
    s.error = true;
    return null;
  } finally {
    s.busy--;
    if (!wc.isDestroyed()) notify(wc);
  }
}

function register(guestOf) {
  ipcMain.handle('tr:batch', (e, tl, paragraphs) => batch(e, String(tl || ''), paragraphs));
  return {
    start: (e, wcId, tl) => start(guestOf(e, wcId), String(tl || '')),
    stop: (e, wcId) => stop(guestOf(e, wcId)),
    state: (e, wcId) => stateOf(guestOf(e, wcId)),
  };
}

module.exports = { register, keywords, _test: { toHtml, fromHtml, unesc } };
