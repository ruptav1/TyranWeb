'use strict';
// Chế độ đọc (F9, the address bar's book): a page's article alone, in TyranWeb's own layout, in the
// same tab. Mozilla's Readability (github.com/mozilla/readability, Apache-2.0: Firefox's Reader View)
// finds it, in a script world of its own in the page (the page's scripts never see it) on a copy of
// the page, which is then cleaned: only the article's text, pictures, tables and video players, no
// scripts, styles, forms or frames of other sites. It is shown as a page of its own with no scripts at
// all (a data: address, its Content-Security-Policy allowing pictures and videos only), so a Back
// leads to the page again. Its address carries the page's (reader=...), which the address bar,
// bookmarks and history keep in its place (ui/js/tabs.js).
// Whether a page has an article (Readability's isProbablyReaderable) is asked once it has loaded: the
// address bar shows the book only then. The look (settings.reader: background, size, font, width) is
// changed in the open pages at once, by the same script world.
const fs = require('fs');
const { webContents } = require('electron');
const data = require('./data');
const { t } = require('./i18n');

const WORLD = 1093; // (the reader's script world in tabs)
const src = (f) => fs.readFileSync(require.resolve(`@mozilla/readability/${f}`), 'utf8');
let READERABLE = null;
let READABILITY = null;
const lib = () => {
  if (!READABILITY) {
    READERABLE = src('Readability-readerable.js');
    READABILITY = src('Readability.js');
  }
};

// (a reader page's address: the page's own after reader=, encoded)
const PREFIX = 'data:text/html;charset=utf-8;reader=';
const RE = /^data:text\/html;charset=utf-8;reader=([^;,]*);base64,/;
const pageOf = (url) => {
  const m = RE.exec(url || '');
  if (!m) return '';
  try {
    return decodeURIComponent(m[1]);
  } catch {
    return '';
  }
};

// ---------------------------------------------------------------- in the page
const probeCode = () => `(() => { try { ${READERABLE}\n; return isProbablyReaderable(document, { minContentLength: 140, minScore: 20 }); } catch { return false; } })()`;

// the article, cleaned: what a page without scripts may show
const CLEAN = `
  const DROP = new Set(['SCRIPT', 'STYLE', 'LINK', 'META', 'BASE', 'FORM', 'INPUT', 'BUTTON', 'SELECT', 'OPTION', 'TEXTAREA', 'OBJECT', 'EMBED', 'APPLET', 'FRAME', 'FRAMESET', 'NOSCRIPT', 'TEMPLATE', 'SLOT', 'DIALOG', 'PORTAL', 'CANVAS', 'TITLE']);
  const KEEP = new Set(['href', 'src', 'srcset', 'sizes', 'alt', 'title', 'width', 'height', 'colspan', 'rowspan', 'headers', 'scope', 'datetime', 'cite', 'lang', 'dir', 'start', 'reversed', 'type', 'controls', 'poster', 'allowfullscreen', 'allow', 'open', 'span', 'abbr', 'value']);
  const PLAYERS = /^https:\\/\\/((www\\.)?youtube(-nocookie)?\\.com|player\\.vimeo\\.com|www\\.dailymotion\\.com|player\\.bilibili\\.com|www\\.tiktok\\.com|platform\\.twitter\\.com)\\//i;
  const LINK_OK = /^(https?:|mailto:|#)/i;
  const PIC_OK = /^(https?:|data:image\\/(png|jpe?g|gif|webp|avif|bmp);)/i;
  const box = document.implementation.createHTMLDocument('');
  box.body.innerHTML = html;
  for (const el of [...box.body.querySelectorAll('*')]) {
    if (!el.isConnected) continue;
    if (DROP.has(el.tagName) || (el.tagName === 'IFRAME' && !PLAYERS.test(el.getAttribute('src') || ''))) {
      el.remove();
      continue;
    }
    for (const at of [...el.attributes]) {
      const n = at.name.toLowerCase();
      const v = at.value.trim();
      if (!KEEP.has(n)) el.removeAttribute(at.name);
      else if ((n === 'href' || n === 'cite') && !LINK_OK.test(v)) el.removeAttribute(at.name);
      else if ((n === 'src' || n === 'poster') && !(el.tagName === 'IFRAME' ? PLAYERS.test(v) : PIC_OK.test(v))) el.removeAttribute(at.name);
      else if (n === 'srcset' && /(javascript|vbscript|data):/i.test(v)) el.removeAttribute(at.name);
    }
    if (el.tagName === 'IFRAME') el.setAttribute('allow', 'fullscreen; encrypted-media; picture-in-picture');
    if (el.tagName === 'IMG') el.setAttribute('loading', 'lazy');
  }
  return box.body.innerHTML;
`;
const extractCode = () => `(() => {
  ${READABILITY}
  ;
  const a = new Readability(document.cloneNode(true), { charThreshold: 300 }).parse();
  if (!a || !a.content || (a.length || 0) < 200) return null;
  const clean = (html) => { ${CLEAN} };
  return {
    title: String(a.title || document.title || ''), byline: String(a.byline || ''), site: String(a.siteName || ''),
    lang: String(a.lang || document.documentElement.lang || ''), dir: String(a.dir || ''), published: String(a.publishedTime || ''),
    length: a.length || 0, html: clean(a.content),
  };
})()`;

// ---------------------------------------------------------------- the reader page
const esc = (s) => String(s || '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const THEMES = ['auto', 'light', 'pink', 'sepia', 'dark'];
const FONTS = ['serif', 'sans'];
const WIDTHS = { narrow: 600, medium: 720, wide: 900 };
function look() {
  const r = data.settings.data.reader || {};
  return {
    theme: THEMES.includes(r.theme) ? r.theme : 'auto',
    font: FONTS.includes(r.font) ? r.font : 'serif',
    size: Math.min(30, Math.max(13, Number(r.size) || 19)),
    width: WIDTHS[r.width] ? r.width : 'medium',
  };
}
const CSS = `
:root{color-scheme:light dark;--size:19px;--width:720px}
*{box-sizing:border-box}
html{background:var(--bg);color:var(--ink)}
body{margin:0;background:var(--bg);color:var(--ink);font:var(--size)/1.7 var(--face);-webkit-font-smoothing:antialiased;
  --bg:#fdfbfa;--ink:#221c20;--soft:#6e6369;--line:#e9e1e4;--link:#c2185b;--code:#f3eef0}
body[data-font=serif]{--face:Georgia,"Times New Roman","Noto Serif",serif}
body[data-font=sans]{--face:"Segoe UI Variable Text","Segoe UI",system-ui,sans-serif}
body[data-theme=pink]{--bg:#fff1f6;--ink:#3a2230;--soft:#8a6577;--line:#f5d3e1;--link:#c2185b;--code:#fde3ee}
body[data-theme=sepia]{--bg:#f5ecd9;--ink:#4f3d2c;--soft:#86705a;--line:#e5d6bb;--link:#9a4b18;--code:#ece0c8}
body[data-theme=dark]{--bg:#1b181c;--ink:#e9e3e6;--soft:#a39aa0;--line:#38313a;--link:#ff8ab4;--code:#2a252b}
@media (prefers-color-scheme:dark){body[data-theme=auto]{--bg:#1b181c;--ink:#e9e3e6;--soft:#a39aa0;--line:#38313a;--link:#ff8ab4;--code:#2a252b}}
main{max-width:var(--width);margin:0 auto;padding:56px 28px 120px}
header{margin-bottom:2em;padding-bottom:1.2em;border-bottom:1px solid var(--line)}
.site{margin:0 0 .6em;font:600 .78em/1.3 "Segoe UI",system-ui,sans-serif;letter-spacing:.04em;text-transform:uppercase}
.site a{color:var(--link);text-decoration:none}
h1{margin:0 0 .5em;font-size:1.75em;line-height:1.25;font-weight:700}
.meta{margin:0;color:var(--soft);font:.82em/1.5 "Segoe UI",system-ui,sans-serif}
article{overflow-wrap:break-word}
article :is(h1,h2,h3,h4,h5,h6){line-height:1.3;margin:1.6em 0 .6em}
article h1{font-size:1.45em}article h2{font-size:1.3em}article h3{font-size:1.15em}article :is(h4,h5,h6){font-size:1em}
article p{margin:0 0 1.1em}
article a{color:var(--link)}
article img,article video,article svg,article picture{display:block;max-width:100%;height:auto;margin:1.2em auto;border-radius:6px}
article iframe{display:block;width:100%;aspect-ratio:16/9;height:auto;margin:1.2em 0;border:0;border-radius:6px}
article figure{margin:1.4em 0}article figcaption{color:var(--soft);font-size:.82em;text-align:center}
article blockquote{margin:1.2em 0;padding:.2em 0 .2em 1.1em;border-left:3px solid var(--link);color:var(--soft)}
article :is(pre,code){font-family:Consolas,"Cascadia Mono",monospace;font-size:.86em;background:var(--code);border-radius:5px}
article code{padding:.1em .35em}article pre{padding:1em;overflow:auto;line-height:1.5}article pre code{padding:0;background:none}
article table{width:100%;border-collapse:collapse;margin:1.2em 0;font-size:.9em;display:block;overflow-x:auto}
article :is(th,td){padding:.45em .6em;border:1px solid var(--line);text-align:left;vertical-align:top}
article hr{border:0;border-top:1px solid var(--line);margin:2em 0}
article :is(ul,ol){padding-left:1.4em;margin:0 0 1.1em}article li{margin:.25em 0}
::selection{background:color-mix(in srgb,var(--link) 30%,transparent)}
`;
function page(a, url, l) {
  const host = (() => {
    try {
      return new URL(url).hostname.replace(/^www\./, '');
    } catch {
      return '';
    }
  })();
  const words = Math.max(1, Math.round((a.length || 0) / 5.5));
  const minutes = Math.max(1, Math.round(words / 220));
  let when = '';
  const d = a.published ? new Date(a.published) : null;
  if (d && !isNaN(d)) when = d.toLocaleDateString(data.settings.data.general.language || 'vi', { year: 'numeric', month: 'long', day: 'numeric' });
  const meta = [a.byline, when, t('{0} phút đọc', minutes)].filter(Boolean).map(esc).join(' · ');
  const csp = "default-src 'none'; img-src http: https: data:; media-src http: https:; frame-src https:; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'";
  const lang = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(a.lang) ? a.lang : '';
  const dir = a.dir === 'rtl' ? 'rtl' : 'ltr';
  return `<!DOCTYPE html><html${lang ? ` lang="${esc(lang)}"` : ''} dir="${dir}"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><meta name="referrer" content="no-referrer"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(a.title || host)}</title><style>${CSS}</style></head><body data-theme="${l.theme}" data-font="${l.font}" style="--size:${l.size}px;--width:${WIDTHS[l.width]}px"><main><header><p class="site"><a href="${esc(url)}">${esc(a.site || host)}</a></p><h1>${esc(a.title || host)}</h1><p class="meta">${meta}</p></header><article>${a.html}</article></main></body></html>`;
}

// ---------------------------------------------------------------- the tabs
const able = new Map(); // webContents id -> { url, able } (the address bar's book)
const hooked = new WeakSet();

const tell = (wc, msg, payload) => {
  const host = wc.hostWebContents;
  if (host && !host.isDestroyed()) host.send(msg, { wcId: wc.id, ...payload });
};

async function probe(wc) {
  if (wc.isDestroyed()) return;
  const url = wc.getURL();
  if (!/^https?:/i.test(url)) {
    able.delete(wc.id);
    return;
  }
  lib();
  let ok = false;
  try {
    ok = !!(await wc.executeJavaScriptInIsolatedWorld(WORLD, [{ code: probeCode() }]));
  } catch {
    /* gone, or another page meanwhile */
  }
  if (wc.isDestroyed() || wc.getURL() !== url) return;
  able.set(wc.id, { url, able: ok });
  tell(wc, 'reader:able', { url, able: ok });
}

function watch(wc) {
  if (hooked.has(wc)) return;
  hooked.add(wc);
  let later = null;
  const soon = (ms) => {
    clearTimeout(later);
    later = setTimeout(() => probe(wc), ms);
  };
  wc.on('did-finish-load', () => soon(300));
  wc.on('did-navigate-in-page', (e, url, isMainFrame) => isMainFrame && soon(1500));
  wc.on('did-start-navigation', (e) => {
    if (e.isMainFrame && !e.isSameDocument) {
      clearTimeout(later);
      able.delete(wc.id);
    }
  });
  wc.once('destroyed', () => {
    clearTimeout(later);
    able.delete(wc.id);
  });
}

// the page's article in reader view: false when it has none
async function open(wc) {
  const url = wc.getURL();
  if (!/^https?:/i.test(url)) return false;
  lib();
  let a = null;
  try {
    a = await wc.executeJavaScriptInIsolatedWorld(WORLD, [{ code: extractCode() }]);
  } catch {
    return false;
  }
  if (!a || wc.isDestroyed() || wc.getURL() !== url) return false;
  let html = page(a, url, look());
  // (an address is at most 2 MB: pictures written into the page itself go first)
  const size = () => Buffer.byteLength(html) * 1.34 + url.length * 3;
  if (size() > 1.9e6) html = html.replace(/\s(src|srcset)="data:image\/[^"]*"/gi, '');
  if (size() > 1.9e6) return false;
  await wc.loadURL(`${PREFIX}${encodeURIComponent(url)};base64,${Buffer.from(html).toString('base64')}`).catch(() => {});
  return true;
}

// the look changed: the reader pages open take it at once
function restyle() {
  const l = look();
  const code = `(() => { const b = document.body; if (!b) return; b.dataset.theme = ${JSON.stringify(l.theme)}; b.dataset.font = ${JSON.stringify(l.font)}; b.style.setProperty('--size', '${l.size}px'); b.style.setProperty('--width', '${WIDTHS[l.width]}px'); })()`;
  for (const wc of webContents.getAllWebContents()) {
    if (wc.isDestroyed() || !RE.test(wc.getURL())) continue;
    wc.executeJavaScriptInIsolatedWorld(WORLD, [{ code }]).catch(() => {});
  }
}

const ableOf = (wcId) => able.get(wcId) || null;

module.exports = { watch, open, restyle, ableOf, pageOf, PREFIX };
