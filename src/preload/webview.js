'use strict';
// Preload for every tab (<webview>). Runs in an isolated world; web pages never see it.
//  * all pages: browser shortcuts the page did not handle; the mouse's side buttons (back / forward)
//  * tyran:// pages only: the `window.tyran` bridge used by internal pages
const { contextBridge, ipcRenderer, webUtils } = require('electron');

// MEGA tests for these pickers before starting a large download. Electron exposes them even
// though our sessions deny direct fileSystem access, so a picked file cannot be written. Let
// MEGA use its own sandboxed storage and hand the finished file to Chromium as a normal download.
if (window === window.top && (location.origin === 'https://mega.nz' || location.origin === 'https://mega.app')) {
  try {
    contextBridge.executeInMainWorld({
      func: () => {
        Reflect.deleteProperty(window, 'showSaveFilePicker');
        Reflect.deleteProperty(window, 'showDirectoryPicker');
      },
    });
  } catch (err) {
    console.warn('[downloads] MEGA', err.message);
  }
}

// The mouse's side buttons (back and forward: buttons 4 and 5) on a page, in any of its frames: the tab
// goes back or forward, as in Chrome, unless the page took the press for itself (preventDefault).
// (Windows' app command for them, main/windows.js, seldom reaches the window over a page.)
window.addEventListener('mouseup', (e) => {
  if (!e.isTrusted || (e.button !== 3 && e.button !== 4)) return;
  const dir = e.button === 3 ? 'back' : 'forward';
  setTimeout(() => !e.defaultPrevented && ipcRenderer.sendToHost('tyran:sidenav', dir), 0);
});

// ---------------------------------------------------------------- Dịch trang
// The page translated where it is, as in Chrome (main/translate.js), in each of its frames: its text,
// a paragraph at a time, to the translator and back in place of the original, which is kept to put
// back. Only paragraphs near the screen go, more as the page scrolls, and what the page adds or
// changes later (comments, a feed, a title) follows. Code, what can be typed in, and what the page
// marks translate="no" or notranslate stay as they are. Only the text of the page's own text nodes
// changes, never its elements, so the page's scripts go on working.
if (/^(https?|file):$/.test(location.protocol)) {
  // text in these goes on with the paragraph around it; any other element starts a paragraph of its own
  const INLINE = new Set(['a', 'abbr', 'b', 'bdi', 'bdo', 'big', 'br', 'cite', 'data', 'del', 'dfn', 'em', 'font', 'i', 'img', 'ins', 'label', 'mark', 'nobr', 'q', 'rp', 'rt', 'ruby', 's', 'small', 'span', 'strike', 'strong', 'sub', 'sup', 'time', 'tt', 'u', 'wbr']);
  const SKIP = new Set(['script', 'style', 'noscript', 'template', 'textarea', 'input', 'select', 'option', 'code', 'pre', 'kbd', 'samp', 'var', 'svg', 'math', 'canvas', 'video', 'audio', 'iframe', 'object', 'embed', 'head']);
  const LETTER = /\p{L}/u;
  const PARA_CHARS = 1500; // a paragraph's characters in one piece (a longer one goes in several)
  const NODE_CHARS = 4000; // a longer text node stays as it is
  const BATCH_CHARS = 6000; // one batch to the main process, and batches at once
  const BATCH_PARAS = 100;
  const PARALLEL = 3;
  const OPTS = { childList: true, subtree: true, characterData: true };

  let tl = null; // the language it goes to; null: the original
  let done = new WeakMap(); // text node -> { src, out }: its original, and what it shows translated
  let later = new WeakMap(); // element -> its paragraphs, sent once it comes near the screen
  let watched = new WeakSet(); // shadow roots looked into
  const touched = new Set(); // text nodes translated, to put back
  let queue = [];
  let inflight = 0;
  let io = null;
  let mo = null;
  const dirty = new Set();
  let dirtyTimer = 0;

  const skip = (el) => SKIP.has(el.localName) || el.getAttribute('translate') === 'no' || el.classList?.contains('notranslate') || el.isContentEditable;
  const skipUp = (node) => {
    for (let p = node; p; p = p.parentNode || p.host) if (p.nodeType === 1 && skip(p)) return true;
    return false;
  };

  function watch(root) {
    if (watched.has(root)) return;
    watched.add(root);
    mo?.observe(root, OPTS);
  }

  // the paragraphs under an element that are not sent yet: { el, nodes, recs, size }
  function gather(root) {
    const out = [];
    let cur = null;
    // (a piece after a space, a number or a line break left out: the translator gets a space there)
    let gap = false;
    const end = () => {
      if (cur) out.push(cur);
      cur = null;
      gap = false;
    };
    const visit = (parent, block) => {
      for (let n = parent.firstChild; n; n = n.nextSibling) {
        if (n.nodeType === 3) {
          const v = n.nodeValue;
          if (done.has(n) || v.length > NODE_CHARS || !LETTER.test(v)) {
            if (cur && v) gap = true;
            continue;
          }
          const rec = { src: v, out: null };
          done.set(n, rec);
          cur ||= { el: block, nodes: [], recs: [], gaps: [], size: 0 };
          cur.nodes.push(n);
          cur.recs.push(rec);
          cur.gaps.push(gap);
          gap = false;
          cur.size += v.length;
          if (cur.size > PARA_CHARS || cur.nodes.length >= 150) end();
        } else if (n.nodeType === 1) {
          if (n.localName === 'br' || n.localName === 'img') gap = !!cur;
          if (skip(n)) {
            gap = !!cur;
            continue;
          }
          if (n.shadowRoot) {
            end();
            watch(n.shadowRoot);
            visit(n.shadowRoot, n);
            end();
          }
          if (INLINE.has(n.localName) && !n.shadowRoot) visit(n, block);
          else {
            end();
            visit(n, n);
            end();
          }
        }
      }
    };
    visit(root, root.nodeType === 11 ? root.host : root);
    end();
    return out;
  }

  // paragraphs wait until their element comes near the screen (the title goes at once)
  function place(paras) {
    for (const p of paras) {
      if (p.el.localName === 'title') {
        queue.unshift(p);
        continue;
      }
      const list = later.get(p.el);
      if (list) list.push(p);
      else {
        later.set(p.el, [p]);
        io.observe(p.el);
      }
    }
  }

  // (what is on the screen goes first, what is only near it after)
  function seen(entries) {
    const shown = [];
    for (const en of entries) {
      if (!en.isIntersecting) continue;
      io.unobserve(en.target);
      const list = later.get(en.target);
      later.delete(en.target);
      if (!list) continue;
      const r = en.boundingClientRect;
      if (r.bottom > 0 && r.top < innerHeight) shown.push(...list);
      else queue.push(...list);
    }
    queue.unshift(...shown);
    pump();
  }

  // a paragraph the page changed while it waited goes again, as it is now
  function fresh(p) {
    if (p.recs.every((r, i) => done.get(p.nodes[i]) === r && p.nodes[i].nodeValue === r.src)) return p.nodes.some((n) => n.isConnected);
    p.nodes.forEach((n, i) => {
      if (done.get(n) === p.recs[i]) done.delete(n);
      if (n.isConnected) dirty.add(n.parentNode);
    });
    soon();
    return false;
  }

  function pump() {
    while (tl && inflight < PARALLEL && queue.length) {
      const batch = [];
      let size = 0;
      while (queue.length && batch.length < BATCH_PARAS) {
        if (batch.length && size + queue[0].size > BATCH_CHARS) break;
        const p = queue.shift();
        if (!fresh(p)) continue;
        batch.push(p);
        size += p.size;
      }
      if (batch.length) send(batch);
    }
  }

  // a piece's text as it goes: its spaces as one, but the line breaks the page shows (a comment's)
  function prep(n, src) {
    if (/\S[^\S\n]*\n\s*\S/.test(src) && n.parentElement && /^(pre|break-spaces)/.test(getComputedStyle(n.parentElement).whiteSpace)) {
      return src.replace(/[^\S\n]+/g, ' ').replace(/ *\n\s*/g, '\n');
    }
    return src.replace(/\s+/g, ' ');
  }

  function send(batch) {
    const want = tl;
    inflight++;
    const texts = batch.map((p) => p.recs.map((r, i) => (p.gaps[i] && !/^\s/.test(r.src) ? ' ' : '') + prep(p.nodes[i], r.src)));
    ipcRenderer
      .invoke('tr:batch', want, texts)
      .then((res) => {
        if (want === tl && Array.isArray(res)) batch.forEach((p, k) => put(p, res[k]));
      }, () => {})
      .finally(() => {
        inflight--;
        pump();
      });
  }

  // the translation in place of each piece, with the spaces around it it had (or, from a language
  // written without spaces, those the translation put there: Japanese into English)
  const SPACELESS = /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\u0e00-\u0eff\u1000-\u109f\u1780-\u17ff]/;
  function put(p, outs) {
    if (!Array.isArray(outs)) return;
    const vals = p.nodes.map((n, i) => {
      const r = p.recs[i];
      const s = outs[i];
      if (typeof s !== 'string' || done.get(n) !== r || n.nodeValue !== r.src) return null;
      const core = s.trim();
      const loose = !!core && SPACELESS.test(r.src);
      const lead = r.src.match(/^\s*/)[0] || (loose && /^\s/.test(s) && !p.gaps[i] ? ' ' : '');
      const trail = r.src.match(/\s*$/)[0] || (loose && /\s$/.test(s) ? ' ' : '');
      return core ? lead + core + trail : lead || trail ? ' ' : '';
    });
    // (no space left before a comma or a full stop that a piece now starts with: "anh đào, hay")
    const closing = tl?.startsWith('fr') ? /^\s*[,.)\]}、。，．]/ : /^\s*[,.;:!?)\]}、。，．！？：；]/;
    let prev = -1;
    vals.forEach((v, i) => {
      if (v === null) return;
      if (prev >= 0 && closing.test(v)) {
        vals[prev] = vals[prev].replace(/\s+$/, '');
        vals[i] = v.replace(/^\s+/, '');
      }
      if (vals[i].trim()) prev = i;
    });
    p.nodes.forEach((n, i) => {
      if (vals[i] === null) return;
      const r = p.recs[i];
      r.out = vals[i];
      if (r.out === r.src) return;
      n.nodeValue = r.out;
      touched.add(n);
    });
  }

  function changed(list) {
    for (const m of list) {
      if (m.type === 'characterData') {
        const n = m.target;
        const r = done.get(n);
        if (r && (n.nodeValue === r.out || (r.out === null && n.nodeValue === r.src))) continue;
        if (r) {
          done.delete(n);
          touched.delete(n);
        }
        if (n.parentNode) dirty.add(n.parentNode);
      } else for (const a of m.addedNodes) dirty.add(a.nodeType === 3 ? a.parentNode : a);
    }
    soon();
  }

  function soon() {
    if (dirty.size && !dirtyTimer) dirtyTimer = setTimeout(rescan, 300);
  }

  function rescan() {
    dirtyTimer = 0;
    if (!tl) return;
    const roots = [];
    for (let el of dirty) {
      if (!el?.isConnected) continue;
      // (from the paragraph it is in)
      while (el.nodeType === 1 && INLINE.has(el.localName) && el.parentNode?.nodeType === 1) el = el.parentNode;
      if (el.localName !== 'title' && skipUp(el)) continue;
      roots.push(el);
    }
    dirty.clear();
    for (const el of roots) {
      if (roots.some((o) => o !== el && o.contains?.(el))) continue;
      try {
        place(gather(el));
      } catch (err) {
        console.warn('[tyran-tr] rescan', err);
      }
    }
    if (touched.size > 3000) for (const n of touched) if (!n.isConnected) touched.delete(n);
    pump();
  }

  function begin(lang) {
    if (lang === tl) return;
    if (tl) restore();
    tl = lang;
    const go = () => {
      if (tl !== lang || !document.body || mo) return;
      io = new IntersectionObserver(seen, { rootMargin: '100% 50% 150% 50%' });
      mo = new MutationObserver(changed);
      mo.observe(document.body, OPTS);
      try {
        if (!skipUp(document.body)) place(gather(document.body));
      } catch (err) {
        console.warn('[tyran-tr] start', err);
      }
      const title = window === window.top && document.querySelector('head > title');
      if (title && document.documentElement.getAttribute('translate') !== 'no') {
        mo.observe(title, OPTS);
        place(gather(title));
      }
      pump();
    };
    if (document.body) go();
    else document.addEventListener('DOMContentLoaded', go, { once: true });
  }

  function restore() {
    tl = null;
    io?.disconnect();
    mo?.disconnect();
    io = mo = null;
    clearTimeout(dirtyTimer);
    dirtyTimer = 0;
    dirty.clear();
    queue = [];
    for (const n of touched) {
      const r = done.get(n);
      if (r?.out != null && n.nodeValue === r.out) n.nodeValue = r.src;
    }
    touched.clear();
    done = new WeakMap();
    later = new WeakMap();
    watched = new WeakSet();
  }

  ipcRenderer.on('tyran:translate', (_e, lang) => (lang ? begin(String(lang)) : restore()));

  // the language the page says it is in: the address bar offers to translate it (UI: translate.js)
  if (window === window.top && location.protocol !== 'file:') {
    const say = () => ipcRenderer.sendToHost('tyran:pagelang', String(document.documentElement?.lang || '').slice(0, 35));
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', say, { once: true });
    else say();
  }
}

// Some sites change the title of an already loaded page (an unread count, a new song or another
// route). Tell the tab even if no page-title-updated arrives. Watch only the top page's head,
// coalescing bursts and sending the address with the title so a late message cannot rename a redirect.
if (window === window.top && /^https?:$/.test(location.protocol)) {
  const watchTitle = () => {
    if (!document.head) return;
    let last = document.title;
    let timer;
    const tell = () => {
      timer = null;
      last = document.title;
      ipcRenderer.sendToHost('tyran:title', location.href, last.slice(0, 500));
    };
    new MutationObserver(() => {
      if (!timer && document.title !== last) timer = setTimeout(tell, 100);
    }).observe(document.head, { childList: true, characterData: true, subtree: true });
    window.addEventListener('pageshow', (e) => {
      if (e.persisted) tell();
    });
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', watchTitle, { once: true });
  else watchTitle();
}

// ---------------------------------------------------------------- Tin RSS
// The feeds a page names (<link rel="alternate"> of RSS, Atom or JSON Feed): the address bar offers to
// follow them (UI: feeds.js). Told once its head is read, and again if a page changes them later.
if (window === window.top && /^https?:$/.test(location.protocol)) {
  const TYPES = /^application\/(rss|atom|feed|rdf)\+(xml|json)$|^application\/(rss|atom)$|^text\/xml$/i;
  let told = '';
  const tellFeeds = () => {
    const list = [];
    for (const l of document.querySelectorAll('link[rel~="alternate" i][href]')) {
      if (!TYPES.test((l.getAttribute('type') || '').trim())) continue;
      try {
        const url = new URL(l.getAttribute('href'), document.baseURI).href;
        if (/^https?:/.test(url) && !list.some((f) => f.url === url)) list.push({ url, title: String(l.getAttribute('title') || '').slice(0, 200) });
      } catch {
        /* not an address */
      }
      if (list.length >= 12) break;
    }
    const key = JSON.stringify(list);
    if (key === told) return;
    told = key;
    ipcRenderer.sendToHost('tyran:feeds', list);
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', tellFeeds, { once: true });
  else tellFeeds();
  window.addEventListener('load', () => setTimeout(tellFeeds, 1500), { once: true });
}

// ---------------------------------------------------------------- Vượt link rút gọn
// Link shorteners and download pages that hold the visitor with ads and a countdown: where they lead
// is found (Settings → Quyền riêng tư → Vượt link rút gọn, and the shield's row for a site:
// main/siteshields.js 'linkskip', main/linkskip.js) and shown under the toolbar's Vượt link button
// (ui/js/linkskip.js), to copy or open; the tab itself is not taken there:
//  1. an address that holds where it leads (a parameter, base64, hex...): read at once;
//  2. a known site: its rule reads the destination off the page, or makes the countdown run out at
//     once and presses "Get link" / "Continue" as soon as it can be pressed, page after page, until
//     the destination comes (main/linkskip.js holds the tab back from it);
//  3. any other site made with a shortener kit (AdLinkFly, WP Safelink), known by the kit's marks:
//     its button pressed once it holds the link.
// A captcha is never answered, gone round or hidden: while one on the page waits for the user,
// nothing is done there; once the user has solved it, the steps go on. Shorteners that check their
// visitors hard (Linkvertise, Work.ink, Lootlabs, the key systems) and those that give the visitor a
// task (search Google for a code: YeuMoney, Link4m...) are left alone altogether (NEVER).
//
// The site rules and the address patterns are ported from FastForward
// (https://github.com/FastForwardTeam/FastForward, The Unlicense: public domain; src/bypasses/*.js and
// src/js/rules.json at a9b1894387e5b14892bc6c4deab1dd4edd46c0d2), rewritten for this place: no crowd
// server and no fastforward.team relay; left out are the rules that answer or go round a captcha
// (ouo.io's captcha form sent elsewhere, spaste's picture quiz), that tell a server a task was done
// (Boostellar, Complete2Unlock, CheatSquad), Work.ink's, Linkvertise's and Lootlabs', and a few that
// are not about shorteners (Oracle's sign-in, 4shared, a faucet).
if (window === window.top && /^https?:$/.test(location.protocol)) {
  const HOST = location.hostname.toLowerCase().replace(/^www\./, '');
  const under = (host, d) => host === d || host.endsWith('.' + d);
  const NEVER = [
    // checked hard: anti-bot, their own captchas, tasks checked by their servers
    'linkvertise.com', 'linkvertise.net', 'linkvertise.download', 'link-to.net', 'up-to-down.net', 'direct-link.net', 'link-center.net', 'link-hub.net', 'link-target.net', 'file-link.net',
    'work.ink', 'workink.click', 'workink.net', 'workink.me',
    'lootlabs.gg', 'lootlinks.co', 'loot-links.com', 'loot-link.com', 'linksloot.net', 'lootdest.com', 'lootdest.info', 'lootdest.org', 'lootlink.org', 'links-loot.com', 'admaven.com',
    'bstlar.com', 'luarmor.net', 'platoboost.com', 'platoboost.net', 'platoboost.app', 'pandadevelopment.net', 'keyrblx.com',
    // a task for the visitor (find a code through Google)
    'yeumoney.com', 'link4m.com', 'link4m.co', 'link4sub.com', 'traffic123.net', 'layma.net',
  ];

  if (!NEVER.some((d) => under(HOST, d))) {
    // ---- asked only where there is something to do: on for this site? (Settings, the shield)
    let allowed = null;
    const allowedHere = () => {
      if (allowed === null) {
        try {
          allowed = !!ipcRenderer.sendSync('linkskip:on', location.href);
        } catch {
          allowed = false;
        }
      }
      return allowed;
    };

    // ---- the page's own world (its variables, its functions, its timers)
    const inPage = (func, ...args) => {
      try {
        return contextBridge.executeInMainWorld({ func, args });
      } catch (err) {
        console.warn('[tyran-link]', err?.message);
        return undefined;
      }
    };
    // the page's countdowns run out at once: its timers of 100 ms and more go fifty times as fast
    function quickTimers() {
      const MARK = Symbol.for('tyranweb.linkskip.timers');
      if (window[MARK]) return;
      Object.defineProperty(window, MARK, { value: true });
      const natives = new WeakMap();
      const stand = (orig, apply) => {
        const fake = new Proxy(orig, { apply });
        natives.set(fake, orig);
        return fake;
      };
      const quick = (t, self, args) => {
        if (typeof args[1] === 'number' && args[1] >= 100) args[1] = Math.max(1, Math.round(args[1] / 50));
        return Reflect.apply(t, self, args);
      };
      window.setInterval = stand(window.setInterval, quick);
      window.setTimeout = stand(window.setTimeout, quick);
      // (what toString shows of them is the browser's own)
      Function.prototype.toString = stand(Function.prototype.toString, (t, self, args) => Reflect.apply(t, natives.get(self) || self, args));
    }

    // ---- reading
    const text = (s) => (typeof s === 'string' ? s.trim() : '');
    function b64(s) {
      s = text(s).replace(/\s/g, '').replace(/-/g, '+').replace(/_/g, '/').replace(/=+$/, '');
      if (!s || /[^A-Za-z0-9+/]/.test(s)) return null;
      try {
        const bin = atob(s + '='.repeat((4 - (s.length % 4)) % 4));
        return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
      } catch {
        return null;
      }
    }
    const hex = (s) => (/^([0-9a-f]{2})+$/i.test(text(s)) ? text(s).replace(/../g, (x) => String.fromCharCode(parseInt(x, 16))) : null);
    const uri = (s) => {
      try {
        return decodeURIComponent(text(s));
      } catch {
        return null;
      }
    };
    const param = (name) => new URLSearchParams(location.search).get(name);
    const LAN = /^(localhost|0\.0\.0\.0|127(\.\d+){3}|10(\.\d+){3}|192\.168(\.\d+){2}|172\.(1[6-9]|2\d|3[01])(\.\d+){2}|\[::1\])$/;
    // a web address to go to from here (not this page again; a page on the computer's own network
    // only from one there too)
    function webUrl(s) {
      let u;
      try {
        u = new URL(text(s));
      } catch {
        return null;
      }
      if (!/^https?:$/.test(u.protocol) || !u.hostname || u.href.split('#')[0] === location.href.split('#')[0]) return null;
      if (LAN.test(u.hostname) && !LAN.test(location.hostname)) return null;
      if (!LAN.test(u.hostname) && !u.hostname.includes('.')) return null;
      return u;
    }

    // ---- going
    let gone = false;
    // The destination is not gone to: it is told to TyranWeb (main/linkskip.js), which shows it under
    // the toolbar's Vượt link button, to copy or open from there. The tab goes on by itself only along
    // the shortener's own steps: a page of its own site (not a file) or another shortener's page.
    const FILE_LINK = /\.(zip|rar|7z|tar|gz|bz2|xz|apk|xapk|exe|msi|dmg|iso|img|bin|jar|pdf|epub|mp4|mkv|avi|mp3|flac|torrent)$|\/(download|dl)(\/|\.php|$)|api_download/i;
    function step(u) {
      if (NEVER.some((d) => under(u.hostname.toLowerCase().replace(/^www\./, ''), d))) return false;
      if (FILE_LINK.test(u.pathname)) return false;
      return u.hostname.toLowerCase().replace(/^www\./, '') === HOST || ruleFor(u).length > 0;
    }
    let held = null;
    function found(to) {
      if (held) return true;
      held = to;
      gone = true; // (nothing more pressed on this page)
      try {
        ipcRenderer.send('linkskip:found', location.href, to);
      } catch {
        /* (TyranWeb gone) */
      }
      return true;
    }
    const reveal = (to) => {
      const u = !gone && webUrl(to);
      return !!u && found(unwrap(u.href));
    };
    // to `to`, in place of this page (Back then skips it), if it is a step on the way; else `to` (or,
    // for an address that holds another, the last of them) is the destination, held. Not where this tab
    // just came from (main/linkskip.js keeps it from going round in circles)
    function go(to) {
      const u = !gone && webUrl(to);
      if (!u) return false;
      const end = unwrap(u.href);
      if (end !== u.href || !step(u)) return found(end);
      let ok = false;
      try {
        ok = ipcRenderer.sendSync('linkskip:go', location.href, u.href);
      } catch {
        ok = false;
      }
      if (!ok) return false;
      gone = true;
      inPage(() => {
        window.onbeforeunload = null;
      });
      location.replace(u.href);
      return true;
    }

    // ---- the page: what is shown, captchas
    const shown = (el) => {
      if (!el?.isConnected) return false;
      const r = el.getBoundingClientRect();
      const css = getComputedStyle(el);
      return r.width > 1 && r.height > 1 && css.visibility !== 'hidden' && css.display !== 'none' && +css.opacity !== 0;
    };
    const CAPTCHA = ['iframe[src*="/recaptcha/"]', 'iframe[src*="hcaptcha.com"]', 'iframe[src*="challenges.cloudflare.com"]', '.g-recaptcha', '.h-captcha', '.cf-turnstile', '#cf-turnstile', '[data-sitekey]', 'iframe[title*="captcha" i]'].join(',');
    const ANSWERS = '[name="g-recaptcha-response"], [name="h-captcha-response"], [name="cf-turnstile-response"]';
    // a captcha the site draws itself (a picture of letters, a sum): only the user sends that one
    const OWN = 'input[name*="captcha" i]:not([type="hidden"]), img[src*="captcha" i], img[id*="captcha" i]';
    // a captcha on the page waits for the user: one shown (not reCAPTCHA's invisible one, which asks
    // only when the page's own button calls it) and not yet answered; Cloudflare's Turnstile, which
    // often answers itself unseen, until it has
    const TURNSTILE = '.cf-turnstile, #cf-turnstile, iframe[src*="challenges.cloudflare.com"]';
    function captchaWaiting() {
      if ([...document.querySelectorAll(OWN)].some(shown)) return true;
      // (Turnstile's answer field still empty, wherever its box is drawn)
      const turn = [...document.querySelectorAll('[name="cf-turnstile-response"]')];
      if (turn.length && !turn.some((a) => text(a.value))) return true;
      // (a widget's box still empty counts too, once it has its place on the page: it is being drawn)
      const placed = (el) => el.matches('[data-sitekey], .g-recaptcha, .h-captcha') && !el.firstElementChild && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
      const boxes = [...document.querySelectorAll(CAPTCHA)].filter((el) => !el.closest('.grecaptcha-badge') && !el.querySelector('.grecaptcha-badge') && el.getAttribute('data-size') !== 'invisible' && !/[?&]size=invisible/.test(el.getAttribute('src') || '') && (shown(el) || placed(el) || el.matches(TURNSTILE)));
      if (!boxes.length) return false;
      return ![...document.querySelectorAll(ANSWERS)].some((a) => text(a.value));
    }

    // what `find` gives once it gives something: asked again as the page changes and every half
    // second; null after `ms`
    function wait(find, ms = 180000) {
      const look = typeof find === 'string' ? () => document.querySelector(find) : find;
      return new Promise((resolve) => {
        let done = false;
        let obs = null;
        let soon = 0;
        const timers = [];
        const end = (v) => {
          if (done) return;
          done = true;
          obs?.disconnect();
          timers.forEach(clearInterval);
          clearTimeout(soon);
          resolve(v);
        };
        const check = () => {
          soon = 0;
          let v = null;
          try {
            v = look();
          } catch {
            v = null;
          }
          if (v) end(v);
        };
        check();
        if (done) return;
        obs = new MutationObserver(() => (soon ||= setTimeout(check, 120)));
        obs.observe(document.documentElement || document, { childList: true, subtree: true, attributes: true });
        timers.push(setInterval(check, 500), setTimeout(() => end(null), ms));
      });
    }
    // presses for the user on this page: not again when the page comes back after them (the site
    // said no: it is the user's then; main/linkskip.js counts the pages that pressed)
    let pressing = null;
    const pressOk = () => {
      if (pressing === null) {
        try {
          pressing = !!ipcRenderer.sendSync('linkskip:press', location.href);
        } catch {
          pressing = false;
        }
      }
      return pressing;
    };
    // the page loaded and a moment after (for its captcha to be drawn: the widgets come late)
    let settled = null;
    const settle = () =>
      (settled ||= new Promise((resolve) => {
        const after = () => setTimeout(resolve, 1500);
        if (document.readyState === 'complete') after();
        else addEventListener('load', after, { once: true });
        setTimeout(resolve, 15000);
      }));
    // once no captcha waits for the user (at once when there is none)
    const clear = async () => {
      await settle();
      if (!captchaWaiting()) return true;
      const ok = await wait(() => !captchaWaiting(), 30 * 60000);
      await new Promise((r) => setTimeout(r, 500));
      return ok;
    };

    // ---- what a rule is given: for the page's start (before its scripts run) or once it is read
    const kit = (ready) => ({
      // (from a page that is read: after the user has solved its captcha, if one waits)
      go: ready ? async (to) => (await clear()) && go(to) : go,
      // (the destination itself, wherever it is: held, never gone to)
      found: ready ? async (to) => (await clear()) && reveal(to) : reveal,
      q: (sel) => document.querySelector(sel),
      qa: (sel) => [...document.querySelectorAll(sel)],
      wait,
      clear,
      // (the user has answered a captcha on the page: reCAPTCHA's, hCaptcha's or Turnstile's answer field
      // filled)
      answered: () => [...document.querySelectorAll(ANSWERS)].some((a) => text(a.value)),
      inPage,
      param,
      b64,
      fast: () => inPage(quickTimers),
      // (once it can be pressed: the page unlocks it when its countdown or its captcha is done)
      async click(el) {
        if (!el || !(await clear())) return;
        if (!(await wait(() => !el.isConnected || !(el.disabled || el.classList.contains('disabled') || el.getAttribute('aria-disabled') === 'true')))) return;
        if (!gone && el.isConnected && !captchaWaiting() && pressOk()) el.click();
      },
      // (sent as it is, without the page's own button: so never while a captcha's answer field on the
      // page is empty, an invisible one's too, which only the page's button would have filled)
      async submit(form) {
        if (!form || !(await clear())) return;
        const answered = () => {
          const fields = [...document.querySelectorAll(ANSWERS)];
          return !fields.length || fields.some((a) => text(a.value));
        };
        if (!(await wait(answered, 30 * 60000))) return;
        if (!gone && form.isConnected && pressOk()) HTMLFormElement.prototype.submit.call(form);
      },
      // a page of the same site, as text
      page: (url, opts) =>
        fetch(url, { credentials: 'include', ...opts })
          .then((r) => r.text())
          .catch(() => ''),
      scripts: () => [...document.querySelectorAll('script:not([src])')].map((s) => s.textContent),
    });
    // (a value set on the page's window, told here as it is set; the page reads it back as it was)
    function watchVar(name, tell) {
      let real;
      try {
        Object.defineProperty(window, name, {
          configurable: true,
          get: () => real,
          set: (v) => {
            real = v;
            try {
              tell(v && typeof v === 'object' ? String(v.href || '') : String(v));
            } catch {
              /* (the tab went on) */
            }
          },
        });
      } catch {
        /* (the page made it unchangeable) */
      }
    }
    const rot13 = (s) => s.replace(/[a-z]/gi, (c) => String.fromCharCode(((c.toLowerCase().charCodeAt(0) - 97 + 13) % 26) + (c < 'a' ? 65 : 97)));

    // ---- 1. the destination in the address (FastForward's rules.json): [pattern, where it is, how
    // it is written]. Where: 'tail' (what the pattern's last * stands for), 'query', 'hash', a
    // parameter's name, or '*' (any parameter). How: 'raw', 'b64', 'hex', 'rb64' (base64 reversed).
    const ADDRESS = [
      ['*://*.bursadrakor.com/protect-link/*', 'tail', 'b64'],
      ['*://*.getfile.mobi/get/files/*', 'tail', 'b64'],
      ['*://hikarinoakari.com/out/?*', 'tail', 'b64'],
      ['*://*.itscybertech.com/*', 'tail', 'b64'],
      ['*://*.gslink.co/e/*/s/*', 'tail', 'uri'],
      ['*://*.linkspy.cc/r/*', 'tail', 'b64'],
      ['*://*.linkspy.cc/tr/*', 'tail', 'b64'],
      ['*://*.k2nblog.com/dl/*', 'tail', 'b64'],
      ['*://*.filekita.me/page/dl/*', 'tail', 'b64'],
      ['*://*.shrink-service.it/u/*/*', 'tail', 'b64'],
      ['*://*.leechall.com/ads/*', 'tail', 'hex'],
      ['*://*.anonym.to/?*', 'query', 'raw'],
      ['*://*.anonymz.com/?*', 'query', 'raw'],
      ['*://*.hidereferrer.com/?*', 'query', 'raw'],
      ['*://*.hikarinoakariost.info/out/?*', 'query', 'b64'],
      ['*://*.p3dm.ru/download-en.html?*', 'query', 'b64'],
      ['*://*.acorme.com/*', 'hash', 'b64'],
      ['*://*/st?api=*&url=*', 'url', 'raw'],
      ['*://*/st/?api=*&url=*', 'url', 'raw'],
      ['*://*/full?api=*&url=*', 'url', 'raw'],
      ['*://*/full/?api=*&url=*', 'url', 'raw'],
      ['*://*/api/*/full-pages?api_key=*&url=*', 'url', 'raw'],
      ['*://*/safeme/?*', 'url', 'raw'],
      ['*://*/url/go.php?url=*', 'url', 'raw'],
      ['*://*.leechall.com/redirect.php?url=*', 'url', 'raw'],
      ['*://*.news-gg.com/l/?*', 'url', 'raw'],
      ['*://*.mobile01.com/redirect.php?*', 'url', 'raw'],
      ['*://*.nurhamka.com/*?url=*', 'url', 'raw'],
      ['*://*.linepc.site/*?url=*', 'url', 'raw'],
      ['*://*.adobedownload.org/redirect/?url=*', 'url', 'raw'],
      ['*://*.sopasti.com/anime.php?*', 'url', 'raw'],
      ['*://*.zxro.com/u/*?url=*', 'url', 'raw'],
      ['*://*.macdownload.org/redirect/?url=*', 'url', 'raw'],
      ['*://*.forek.info/*?url=*', 'url', 'raw'],
      ['*://*.creditcable.info/*/*?*', 'url', 'raw'],
      ['*://*.adfoc.us/serve/sitelinks/?*', 'url', 'raw'],
      ['*://*.made-by.org/redirection/?url=*', 'url', 'raw'],
      ['*://*.itsbx.com/redirect/?url=*', 'url', 'raw'],
      ['*://*.forocoches.com/link.php?url=*', 'url', 'raw'],
      ['*://*.pixiv.net/jump.php?url=*', 'url', 'raw'],
      ['*://*.pixiv.net/jump.php?*', 'query', 'uri'],
      ['*://hdblurayindir.com/git.php?url=*', 'url', 'raw'],
      ['*://gate.sc/?url=*', 'url', 'raw'],
      ['*://freetutsdownload.net/redirect-to/?url=*', 'url', 'raw'],
      ['*://mcpedl.com/leaving/?url=*', 'url', 'raw'],
      ['*://go.redirectingat.com/?id=*&url=*', 'url', 'raw'],
      ['*://*.steamcommunity.com/linkfilter/?url=*', 'url', 'raw'],
      ['*://*.steamcommunity.com/linkfilter/?u=*', 'u', 'raw'],
      ['*://*.youtube.com/redirect?*', 'q', 'raw'],
      ['*://*.folderenius.com/*/*?*', 'aurl', 'raw'],
      ['*://*.unlockapk.com/dl/mirror.php?*', 'URL', 'raw'],
      ['*://*.kharismanews.com/?rel=*', 'rel', 'b64'],
      ['*://out.x-forex.site/?rel=*', 'rel', 'b64'],
      ['*://*.spaste.com/r/*link=*', 'link', 'raw'],
      ['*://*.leechpremium.link/cheat/?link=*', 'link', 'b64'],
      ['*://*.bdzone.xyz/cheat.php?link=*', 'link', 'b64'],
      ['*://*.extramovies.casa/download.php?name=*&link=*', 'link', 'b64'],
      ['*://*.gilakerja.com/*/?link=*', 'link', 'b64'],
      ['*://sekolahgan.my.id/?link=*', 'link', 'b64'],
      ['*://*.safelinkgratis.info/*?link=*', 'link', 'b64'],
      ['*://*.infosia.xyz/?kesehatan=*', 'kesehatan', 'b64'],
      ['*://*.pafpaf.info/?*=*', '*', 'b64'],
      ['*://*.binerfile.info/?*=*', '*', 'b64'],
      ['*://kurosafety.menantisenja.com/?*=*', '*', 'b64'],
      ['*://hightech.web.id/*?*=*', '*', 'b64'],
      ['*://*/api?r=*', 'r', 'b64'],
      ['*://*/api/?r=*', 'r', 'b64'],
      ['*://*.ouo.today/?*', 'cr', 'b64'],
      ['*://*.adsafelink.net/generate?a=*', 'a', 'b64'],
      ['*://*/p/*.html?url=aHR0c*', 'url', 'b64'],
      ['*://*.blogspot.com/*/*/*?url=*', 'url', 'b64'],
      ['*://*/descargar/index.php?url=*', 'url', 'b64'],
      ['*://*/gotothedl.html?url=*', 'url', 'b64'],
      ['*://*.mispuani.xyz/*?url=*', 'url', 'b64'],
      ['*://*.safelinku.icu/*?url=*', 'url', 'b64'],
      ['*://*.ad4msan.win/safe?url=*', 'url', 'b64'],
      ['*://*.infotekno.net/vga?url=*', 'url', 'b64'],
      ['*://*.sehuruf.com/linkku/?url=*', 'url', 'b64'],
      ['*://*.novicearea.com/*/?url=*', 'url', 'b64'],
      ['*://*.dikatekno.com/go/?url=*', 'url', 'b64'],
      ['*://*.blackmod.net/dl/?url=*', 'url', 'b64'],
      ['*://*.hulblog.com/*/?url=*', 'url', 'b64'],
      ['*://*.omglyrics.com/*/?url=*', 'url', 'b64'],
      ['*://*.nyantaidulu.com/linknya/?url=*', 'url', 'b64'],
      ['*://*.pixelshost.com/?url=*', 'url', 'b64'],
      ['*://*/p/*.html?id=*', 'id', 'b64'],
      ['*://*.newsdecorate.com/?id=*', 'id', 'b64'],
      ['*://safelink.hargawebsite.com/?get=*', 'get', 'b64'],
      ['*://safelink.hargawebsite.com/*/?get=*', 'get', 'b64'],
      ['*://*.rikucan.com/?u=*', 'u', 'b64'],
      ['*://*.noriskdomain.com/*/analyze?*', 'u', 'b64'],
      ['*://*/api/index.php?go=*', 'go', 'b64'],
      ['*://*.telolet.in/?go=*', 'go', 'b64'],
      ['*://*.lompat.in/?go=*', 'go', 'b64'],
      ['*://*.grandmovie21.com/?go=*', 'go', 'b64'],
      ['*://*.postku.org/?go=*', 'go', 'b64'],
      ['*://*.masreyhan.com/*?site=*', 'site', 'b64'],
      ['*://*.pasardownload.com/*?site=*', 'site', 'b64'],
      ['*://*.vius.info/*?site=*', 'site', 'b64'],
      ['*://*.cariskuy.com/*?site=*', 'site', 'b64'],
      ['*://*.losstor.com/ini/?site=*', 'site', 'b64'],
      ['*://*.giga74.com/*?site=*', 'site', 'b64'],
      ['*://*.hfiz.site/?site=*', 'site', 'b64'],
      ['*://*.cemiw.net/*?site=*', 'site', 'b64'],
      ['*://*.remiyu.me/*?reff=*', 'reff', 'b64'],
      ['*://*.ceksite.id/*?reff=*', 'reff', 'b64'],
      ['*://*.postku.org/*?reff=*', 'reff', 'b64'],
      ['*://*.ouo.io/*?s=*', 's', 'raw'],
      ['*://*.ouo.press/*?s=*', 's', 'raw'],
      ['*://*.cpmlink.net/s/*?s=*', 's', 'raw'],
      ['*://*.shon.xyz/s/*?s=*', 's', 'raw'],
      ['*://*.nimebatch.net/download/?dl=*', 'dl', 'b64'],
      ['*://*.newhealthblog.com/?health=*', 'health', 'b64'],
      ['*://*/instagram/campanha.php?*', 'id', 'rb64'],
      ['*://*.mundodocinema.ga/redirecionamento_final?*', 'token', 'b64'],
      ['*://*.maranhesduve.club/?*', 'href', 'raw'],
      ['*://*.sparbuttantowa.pro/*?*', 'href', 'raw'],
      ['*://*.duit.cc/*?*', 'short', 'raw'],
      ['*://*.ecleneue.com/pushredirect/?*', 'dest', 'raw'],
      ['*://*.zflas.com/*?go=*', 'go', 'hex'],
      ['*://*.365myoffice.com/?go=*', 'go', 'hex'],
      ['*://*.shiroyasha.me/?go=*', 'go', 'hex'],
      ['*://*.copydev.com/?go=*', 'go', 'hex'],
      ['*://*.beermoneyforum.com/redirect?*', 'to', 'b64'],
      ['*://*.instant-hack.to/redirect*?to=*', 'to', 'b64'],
      ['*://*.magersari.web.id/?*', 'data', 'b64'],
      ['*://zodiark.xyz/?data=*', 'data', 'b64'],
      ['*://rahwana.xyz/?data=*', 'data', 'b64'],
      ['*://caraterbaik.my.id/?data=*', 'data', 'b64'],
      ['*://*.wisatamu.my.id/?data=*', 'data', 'b64'],
      // (from FastForward's site rules: blitly, daominhha, vk, syosetu, mydramalist)
      ['*://*.blitly.io/*?*', 'url', 'raw'],
      ['*://*.daominhha.com/download*?*', 'url', 'daominhha'],
      ['*://*.vk.com/away.php?*', 'to', 'raw'],
      ['*://*.syosetu.org/?*', 'url', 'raw'],
      ['*://*.mydramalist.com/redirect?*', 'q', 'raw'],
    ];
    // (the pattern as a regular expression: its last * caught)
    function patternRe(glob) {
      const [, host, rest] = /^\*:\/\/([^/]*)(.*)$/.exec(glob);
      const esc = (s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
      const hostRe = host === '*' ? '[^/]+' : host.startsWith('*.') ? `(?:[^/]+\\.)?${esc(host.slice(2))}` : esc(host);
      const stars = rest.split('*');
      const restRe = stars.map(esc).map((p, i) => (i === 0 ? p : (i === stars.length - 1 ? '(.*)' : '.*') + p)).join('');
      return new RegExp(`^https?://${hostRe}${restRe}$`, 'i');
    }
    const DECODE = {
      raw: (s) => s,
      uri,
      b64,
      hex,
      rb64: (s) => b64(text(s).split('').reverse().join('')),
      daominhha: (s) => b64(text(s).split('').reverse().join('').replace(/-/g, '+').replace(/\./g, '/').replace(/,/g, '=')),
    };
    // (of the address `u`: this page's unless told)
    function fromRule([glob, where, how], u = location) {
      // (its site first: a pattern is made only for this one)
      const host = glob.slice(4, glob.indexOf('/', 4));
      const uHost = u.hostname.toLowerCase().replace(/^www\./, '');
      if (host === '*' ? !u.search : !under(uHost, host.replace(/^\*\./, '').replace(/^www\./, ''))) return null;
      const plain = u.href.split('#')[0];
      const m = patternRe(glob).exec(plain);
      if (!m) return null;
      const q = new URLSearchParams(u.search);
      const values = where === 'tail' ? [m[m.length - 1] || ''] : where === 'query' ? [u.search.slice(1)] : where === 'hash' ? [u.hash.slice(1)] : where === '*' ? [...q.values()] : [q.get(where)];
      for (const v of values) {
        const u = v && webUrl(DECODE[how](v.replace(/\/+$/, '')) || '');
        if (u) return u.href;
      }
      return null;
    }
    // Any other address with a whole web address in base64 in one of its parameters (aHR0c… is
    // "http"), on a page that only leads on: taken, unless the parameter is where a sign-in or a
    // payment goes back to, the page is such a step, or the address is a file a player would show
    const SKIP_PARAM = /^(return|ret|next|continue|callback|cb|redirect_uri|back|origin|referr?er|source|state|service)/i;
    const SKIP_PAGE = /(log-?in|sign-?(in|on|up)|auth|oauth|sso|account|callback|checkout|payment|\bpay\b|cart|order|player|embed|stream|video|watch)/i;
    const FILE = /\.(m3u8|mpd|mp4|webm|mkv|mp3|m4a|ts|vtt|srt|ass|jpe?g|png|gif|webp|avif|svg|json|js|css|woff2?)$/i;
    const siteOf = (h) => h.split('.').slice(-2).join('.');
    function fromAnyParam(at = location) {
      if (SKIP_PAGE.test(at.pathname)) return null;
      for (const [name, v] of new URLSearchParams(at.search)) {
        if (SKIP_PARAM.test(name) || !/^aHR0c/.test(v || '')) continue;
        const u = webUrl(b64(v) || '');
        if (u && siteOf(u.hostname) !== siteOf(at.hostname.toLowerCase().replace(/^www\./, '')) && !FILE.test(u.pathname)) return u.href;
      }
      return null;
    }
    // where the address `u` leads, as its address tells (null: it does not)
    function addressDest(u) {
      for (const r of ADDRESS) {
        const d = fromRule(r, u);
        if (d) return d;
      }
      return fromAnyParam(u);
    }
    // an address that holds another, read again and again (a shortener's link to another's)
    function unwrap(href) {
      let cur = href;
      for (let i = 0; i < 6; i++) {
        let next = null;
        try {
          next = addressDest(new URL(cur));
        } catch {
          next = null;
        }
        if (!next || next === cur) break;
        cur = next;
      }
      return cur;
    }

    // ---- 2. known sites (FastForward's src/bypasses, rewritten): `on` is where (a site and its
    // subdomains, 'site/path…' for addresses beginning so, or a regular expression for the address);
    // `start` runs before the page's scripts, `ready` once the page is read
    const RULES = [
      { on: ['1link.club'], start: (k) => k.fast(), async ready(k) {
        const next = k.q('#go_next');
        if (!(next && webUrl(next.href) && (await k.go(next.href)))) k.wait('#download[href]').then((a) => a && k.go(a.href));
      } },
      { on: ['1shortlink.com'], ready: (k) => k.wait('#redirect-link[href]').then((a) => a && k.go(a.href)) },
      // (its "get link" opens the destination with window.open, base64 and rot13 after 30 characters)
      { on: ['acortalink.me'], async ready(k) {
        const got = await k.wait(() => k.inPage(() => {
          if (typeof window.GetLink !== 'function') return null;
          let link = null;
          const open = window.open;
          window.open = (u) => ((link = String(u)), null);
          try {
            window.GetLink();
          } catch {
            /* (not ready yet) */
          }
          window.open = open;
          return link;
        }), 20000);
        if (got) k.go(rot13(b64(got.slice(30)) || ''));
      } },
      // (Adtival's kit: the link asked of its Livewire component, as the page does once its countdown ends)
      { on: [/^https?:\/\/([^/]+\.)?(movienear\.me|lewat\.club|tautan\.pro|(droidtamvan|gubukbisnis|onlinecorp)\.me|(liveshootv|modebaca|haipedia|sekilastekno|miuiku|vebma)\.com|shrink\.world|link\.mymastah\.xyz|(sportif|cararoot)\.id|healthinsider\.online|adtival\.network)\//], async ready(k) {
        const ask = () => k.inPage(async () => {
          const el = window.livewire?.components?.components?.()[0];
          if (!el) return null;
          const r = await fetch(location.origin + '/livewire/message/pages.show', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Livewire': 'true', 'X-CSRF-TOKEN': window.livewire_token },
            body: JSON.stringify({ fingerprint: el.fingerprint, serverMemo: el.serverMemo, updates: [{ type: 'fireEvent', payload: { id: 'whathappen', event: 'getData', params: [] } }] }),
          });
          const json = await r.json();
          return String(json?.effects?.emits?.[0]?.params?.[0] || '');
        });
        if (/(modebaca|sekilastekno)\.com/.test(HOST)) {
          const form = k.q("form[method='post']");
          if (form) {
            const token = k.inPage(() => String(window.livewire_token || ''));
            form.append(Object.assign(document.createElement('input'), { type: 'hidden', name: '_token', value: token || '' }));
            return k.submit(form);
          }
          if (k.q('button[x-text]')) return k.go(await ask());
          return;
        }
        if (k.q("div[class='max-w-5xl mx-auto']")) return k.go(await ask());
        if (k.q("button[id='copyVideoURL']")) k.go(b64(k.param('shortid')));
      } },
      // (Adshrink: where it leads is in the page from the start, but the page asks for its security
      // check first: told only once the user has done it, its answer there)
      { on: ['adshnk.com', 'adshrink.it'], async ready(k) {
        const to = await k.wait(() => k.inPage(() => {
          const d = window._sharedData?.[0]?.destination || (window.___reactjsD && window[window.___reactjsD.o]?.dest) || '';
          if (!d) return null;
          try {
            return new DOMParser().parseFromString(String(d), 'text/html').documentElement.textContent || String(d);
          } catch {
            return String(d);
          }
        }), 60000);
        if (to && (await k.wait(k.answered, 30 * 60000))) k.go(to);
      } },
      { on: ['akoam.to'], start: (k) => k.inPage(() => Object.defineProperty(window, 'timer', { value: 0, writable: false })), ready: (k) => k.wait('.download_button[href]').then((a) => a && k.go(a.href)) },
      { on: ['akwam.org', 'akw.to'], start: (k) => k.fast(), ready: (k) => k.wait('a.download_button[href]').then((a) => a && k.go(a.href)) },
      { on: ['an1.com'], start: (k) => k.fast(), ready: (k) => k.wait('#waiting > a').then((a) => k.click(a)) },
      { on: ['anonym.ninja'], ready: (k) => /^\/download\/[^/]+$/.test(location.pathname) && k.go(`https://anonym.ninja/download/file/request/${location.pathname.split('/').pop()}`) },
      { on: ['apkhubs.com'], ready: (k) => k.q('a#downloadbtn[href]') && k.go(k.q('a#downloadbtn').href) },
      { on: ['blogtechh.com', 'oko.sh'], ready: (k) => k.wait('button#getlink').then((b) => k.click(b)) },
      { on: ['bluemediafiles.com', 'bluemediafile.sbs', 'bluemediafile.site'], ready(k) {
        if (!/\/url-generator(-\d+)?\.php\?url=/.test(location.href)) return;
        k.inPage(() => {
          if (typeof window.Time_Start === 'number') window.Time_Start -= 5000;
          window.i = 0;
        });
        k.wait('input#nut[src]').then((i) => i && k.submit(i.form || i.parentNode));
      } },
      // (the destination, base64, in an attribute of the page as it comes from the server)
      { on: ['boost.ink'], async ready(k) {
        const find = (html) => /bufpsvdhmjybvgfncqfa="([^"]+)"/.exec(html)?.[1];
        const v = find(document.documentElement.outerHTML) || find(await k.page(location.href));
        if (v) k.go(b64(v));
      } },
      { on: ['brpaper.com'], ready: (k) => location.pathname.includes('/downloads') && k.go(location.href.replace('/downloads', '/downloader')) },
      { on: ['cb.run', 'cb.click'], ready: (k) => k.q('a.btn[href]') && k.go(k.q('a.btn[href]').href) },
      { on: ['dlink2.net', 'dlink2.com', 'clictune.com', 'dlink4.com'], ready(k) {
        k.inPage(() => {
          window.seconde = 0;
          if (typeof window.Compteur === 'function') window.Compteur();
        });
        k.wait('#compteur2 a[href]').then((a) => a && k.go(new URL(a.href).searchParams.get('url')));
      } },
      // (its first page: the user's captcha, then its form; the /go/ page: the link once it has one)
      { on: ['cpmlink.net'], ready(k) {
        if (location.pathname.startsWith('/go/')) return k.wait(() => webUrl(k.q('a#btn-main')?.href) && k.q('a#btn-main')).then((a) => a && k.go(a.href));
        const form = k.q('form#skip');
        if (form) k.clear().then((ok) => ok && location.pathname !== '/' && k.submit(form));
      } },
      { on: ['earnme.club', 'usanewstoday.club'], ready: (k) => k.wait('#tp-snp2').then((b) => k.click(b)) },
      { on: ['enlacito.com'], ready: (k) => k.go(k.inPage(() => String(window.DYykkzwP || ''))) },
      { on: ['filedm.com'], ready: (k) => k.wait('a#d1button[href]').then((a) => a && a.href.includes('_') && k.go('http://cdn.directdl.xyz/getfile?id=' + a.href.split('_')[1])) },
      { on: ['filehorse.com'], ready(k) {
        const a = k.q('a#download_url[href]');
        if (!a) return;
        k.inPage(() => typeof window.timerx === 'number' && clearTimeout(window.timerx));
        k.go(a.href);
      } },
      { on: ['forex1pro.com'], ready: (k) => location.pathname.length > 1 && k.go(`https://fx4vip.com${location.pathname}`) },
      // (WP Safelink: its link's onclick gives where it goes)
      { on: ['fssquad.com'], ready: (k) => k.q('div#wpsafe-link a') && k.go(k.inPage(() => String(document.querySelector('div#wpsafe-link a')?.onclick?.() || ''))) },
      { on: ['gixen.com/home_1.php'], ready(k) {
        const sid = /sessionid=(\d+)/.exec(document.cookie)?.[1];
        if (!sid) return;
        const f = Object.assign(document.createElement('form'), { method: 'POST', action: 'home_2.php?sessionid=' + sid });
        f.append(Object.assign(document.createElement('input'), { type: 'hidden', name: 'gixenlinkcontinue', value: '1' }));
        document.documentElement.append(f);
        k.submit(f);
      } },
      { on: ['idnation.net'], ready: (k) => k.q('#linko[href]') && k.go(k.q('#linko').href) },
      { on: ['indishare.org', 'solvetube.site', 'longfiles.com', 'filepuma.com', 'lkc21.net', 'portableapps.com/downloading', 'sfirmware.com', 'emulator.games', 'getwallpapers.com', /^https:\/\/(www\.)?curseforge\.com\/.+\/download\//, 'online-fix.me/ext/'], start: (k) => k.fast() },
      { on: ['online-fix.me/ext/'], ready: (k) => k.wait('#res > center > button.btn[onclick]').then((b) => k.click(b)) },
      // (each step of the chain is in the page's stepDat; the last is the destination)
      { on: ['letsboost.net'], async ready(k) {
        const raw = await k.wait(() => k.scripts().map((s) => /stepDat\s*=\s*'(.*?)';/.exec(s)?.[1]).find(Boolean), 20000);
        try {
          const steps = JSON.parse(raw);
          k.go(steps[steps.length - 1]?.url);
        } catch {
          /* (not what it was) */
        }
      } },
      { on: ['liblink.pl'], ready: (k) => k.q('body > div > h1 > span') && k.go(k.q('body > div > h1 > span').textContent) },
      { on: ['linksht.com'], async ready(k) {
        const id = location.pathname.split('/').pop();
        if (!id) return;
        const to = await k.page('/Links/Getlink', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'X-Requested-With': 'XMLHttpRequest' }, body: 'id=' + encodeURIComponent(id) });
        k.go(to);
      } },
      { on: ['linkspy.cc'], ready: (k) => k.q('.skipButton[href]') && k.go(k.q('.skipButton').getAttribute('href')) },
      // (lnk.parts: the /go/ page has the button; lnk2.cc: its /go/ page comes after the captcha)
      { on: ['lnk.parts', 'icerik.site'], ready(k) {
        if (!location.pathname.startsWith('/go/')) return k.go(`${location.origin}/go${location.pathname}${location.search}`);
        k.wait('#get_link_btn').then((b) => k.click(b));
      } },
      { on: ['lnk2.cc'], ready(k) {
        // (the first page: its button once the user has solved the captcha)
        if (!location.pathname.startsWith('/go/')) return k.q('#getLink') && k.click(k.q('#getLink'));
        const b = k.q('#getLink');
        if (b) return k.clear().then(() => (b.removeAttribute('disabled'), k.click(b)));
        if (k.q('form')) k.submit(k.q('form'));
      } },
      { on: ['mobi2c.com', 'newforex.online', 'healthy4pepole.com', 'world-trips.net', 'forex-gold.net', 'healdad.com', 'world2our.com', 'gamalk-sehetk.com', 'mobitaak.com', 'forexit.online', 'shopforex.online', 'bluetechno.net'], ready(k) {
        k.wait('.submitBtn').then((b) => k.click(b));
        k.wait('#go_d').then((b) => k.click(b));
      } },
      { on: ['onepieceex.net'], ready: (k) => k.q('noscript') && k.go(k.q('noscript').textContent) },
      // ouo.io: the first page's captcha is the user's; once it is solved, its form goes as the page
      // sends it; the page after it ("go" / "fbc") has only a form to send
      { on: ['ouo.io', 'ouo.press'], ready(k) {
        const step = location.pathname.split('/')[1];
        if (!step) return;
        if (/^(go|fbc)$/.test(step)) return k.q('form') && k.submit(k.q('form'));
        const form = k.q('form#form-captcha');
        if (form) k.clear().then(() => !captchaWaiting() && k.click(form.querySelector('button[type="submit"], input[type="submit"], button:not([type])') || form.querySelector('button')));
      } },
      { on: ['oxy.cloud'], ready: (k) => k.q('button#download[disabled]') && k.wait('button#download:not([disabled])').then((b) => k.click(b)) },
      { on: ['dl.pcgamestorrents.org'], start(k) {
        k.fast();
        k.inPage(() => {
          let real;
          Object.defineProperty(window, 'Time_Start', { configurable: true, get: () => real - 5000, set: (v) => (real = v) });
        });
      }, ready: (k) => k.wait('input#nut[src]').then((i) => i && k.submit(i.form || i.parentNode)) },
      { on: ['ps4linux.com'], ready: (k) => k.q('#skipaft > a:nth-child(1)') && k.go(k.q('#skipaft > a:nth-child(1)').href) },
      { on: ['rekonise.com'], async ready(k) {
        if (location.pathname.length < 2) return;
        const data = await fetch(`https://api.rekonise.com/social-unlocks${location.pathname}`)
          .then((r) => r.json())
          .catch(() => null);
        k.go(data?.url);
      } },
      { on: ['ryn.cc'], start: (k) => k.fast(), ready: (k) => k.wait('#link > a[href]').then((a) => a && k.go(a.href)) },
      { on: ['sfile.mobi', 'sfile.xyz', 'apkmos.com'], start: (k) => k.inPage(watchVar, 'downloadButton', (v) => k.go(v)) },
      { on: ['links.shortenbuddy.com'], ready: (k) => k.go(location.href.replace('//links.', '//')) },
      { on: ['shortmoz.link'], start: (k) => k.fast(), ready: (k) => k.wait("a.btn.redirect[href^='http']").then((a) => a && k.go(a.href)) },
      { on: ['softpedia.com'], ready(k) {
        const c = k.q("meta[http-equiv='refresh'][content]")?.content.replace('; url=', ';url=') || '';
        if (c.includes(';url=')) k.go(c.split(';url=')[1]);
      } },
      { on: ['srt.am'], ready(k) {
        if (!k.q('.skip-container')) return;
        const f = Object.assign(document.createElement('form'), { method: 'POST' });
        f.append(Object.assign(document.createElement('input'), { type: 'hidden', name: '_image', value: 'Continue' }));
        document.documentElement.append(f);
        k.submit(f);
      } },
      // (TyranWeb's own: Sub4Unlock writes the destination into its page, as `file`; its steps
      // are neither done nor marked done)
      { on: ['sub4unlock.com'], ready: (k) => location.pathname.startsWith('/LP/LP.php') && k.go(k.inPage(() => (typeof window.file === 'string' ? window.file : ''))) },
      { on: ['tii.la'], ready: (k) => k.wait(() => webUrl(k.q('a.btn.btn-success.btn-lg.get-link')?.href) && k.q('a.btn.btn-success.btn-lg.get-link')).then((a) => a && k.go(a.href)) },
      { on: ['tik.lat'], start: (k) => k.fast(), ready: (k) => k.wait('.skip > .wait > .skip > .btn > a[href]').then((a) => a && k.go(a.href)) },
      { on: ['tl.gd'], ready: (k) => location.pathname.length > 1 && k.go('https://www.twitlonger.com/show' + location.pathname) },
      { on: ['uploadking.net'], ready: (k) => k.q("form[name='F1']") && k.submit(k.q("form[name='F1']")) },
      { on: ['uploadrar.com', 'uploadrar.net', 'uptomega.me'], async ready(k) {
        for (const sel of ['.mngez-free-download', '#direct_link > a:nth-child(1)', '#downloadbtn.downloadbtn']) if (k.q(sel)) await k.click(k.q(sel));
      } },
      { on: ['ux9.de'], ready: (k) => k.go(k.inPage(() => String(window.ux_secure?.fullUrl || ''))) },
      { on: ['ytsubme.com'], ready: (k) => k.q('a#link[href]') && k.go(k.q('a#link').href) },
      // (TyranWeb's own: AdFoc.us puts the destination in its "Skip" link, shown after the countdown)
      { on: ['adfoc.us'], ready: (k) => /^\/\d+\/?$/.test(location.pathname) && k.wait(() => [...document.querySelectorAll('a.skip[href]')].find((a) => webUrl(a.href) && !under(new URL(a.href).hostname, 'adfoc.us')), 30000).then((a) => a && k.go(a.href)) },
      // (download pages: the link once the counter is gone)
      { on: ['androidtop.net'], ready(k) {
        k.q('.counterhide')?.setAttribute('style', 'opacity: 0; visibility: hidden; height: 0px;');
        k.q('.download-result')?.setAttribute('style', 'opacity: 1; visibility: visible;');
      } },
      { on: ['favpng.com'], ready: (k) => k.go(k.scripts().map((s) => /https:\/\/download\.favpng\.com\/api_download\.php\?[^"']+/.exec(s)?.[0]).find(Boolean)) },
      { on: ['5play.ru', '5play.org'], ready: (k) => k.q('.download-btn-group a[href]') && k.go(k.q('.download-btn-group a[href]').href) },
      { on: ['crackedappsstore.com'], ready(k) {
        const items = k.qa('#list-downloadlinks li a[href]');
        if (items.length) k.go(items[items.length > 1 ? 1 : 0].href);
      } },
    ];
    // (the rules for the page at `u`: this one unless told)
    const ruleFor = (u = location) => {
      const host = u.hostname.toLowerCase().replace(/^www\./, '');
      const here = host + u.pathname;
      const href = u.href;
      return RULES.filter((r) => r.on.some((w) => (w instanceof RegExp ? w.test(href) : w.includes('/') ? here.startsWith(w.replace(/^www\./, '')) : under(host, w))));
    };

    // ---- 3. pages made with a shortener kit, by its marks
    async function kitPage(k) {
      // AdLinkFly's last page: its button gets the link once the countdown ends
      if (k.q('form#go-link')) {
        const a = await k.wait(() => {
          const el = k.q('a.get-link, .get-link a, a#get-link');
          return el && !el.classList.contains('disabled') && webUrl(el.href) ? el : null;
        });
        return a && k.found(a.href);
      }
      // AdLinkFly's first page: the form with "Continue" (and the captcha, if it has one)
      const view = k.q('form#link-view');
      if (view) {
        // (a moment for its captcha to be drawn first)
        await new Promise((r) => setTimeout(r, 2000));
        const b = view.querySelector('button[type="submit"], input[type="submit"], button:not([type])');
        return b && k.click(b);
      }
      // WP Safelink: its "generate" button once the countdown ends, then its link
      if (k.q('#wpsafe-generate, #wpsafe-link, #wpsafe-wait1, #wpsafe-wait2')) {
        const gen = await k.wait(() => [...document.querySelectorAll('#wpsafe-generate a, #wpsafe-generate button, #wpsafe-link a')].find(shown), 120000);
        if (!gen) return;
        if (gen.closest('#wpsafe-link')) return webUrl(gen.href) ? k.found(gen.href) : k.click(gen);
        await k.click(gen);
        const link = await k.wait(() => [...document.querySelectorAll('#wpsafe-link a')].find(shown), 120000);
        if (link) webUrl(link.href) ? k.found(link.href) : k.click(link);
      }
    }
    const isKitPage = () => !!document.querySelector('form#go-link, form#link-view, #wpsafe-generate, #wpsafe-link, #wpsafe-wait1');

    // ---- start
    const onRead = (fn) => {
      const run = () => {
        try {
          Promise.resolve(fn()).catch((err) => console.warn('[tyran-link]', err?.message));
        } catch (err) {
          console.warn('[tyran-link]', err?.message);
        }
      };
      if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', run, { once: true });
      else run();
    };
    let dest = null;
    for (const r of ADDRESS) if ((dest = fromRule(r))) break;
    dest ||= fromAnyParam();
    const rules = ruleFor();
    if (dest && allowedHere()) {
      found(unwrap(dest));
    } else if (rules.length) {
      if (allowedHere()) {
        for (const r of rules) {
          try {
            r.start?.(kit(false));
          } catch (err) {
            console.warn('[tyran-link]', err?.message);
          }
        }
        for (const r of rules) if (r.ready) onRead(() => r.ready(kit(true)));
      }
    } else {
      const look = () => !gone && isKitPage() && allowedHere() && kitPage(kit(true));
      let looked = false;
      onRead(() => {
        if (isKitPage()) return ((looked = true), look());
        // (a kit page drawn by its scripts a moment later)
        window.addEventListener('load', () => !looked && isKitPage() && ((looked = true), look()), { once: true });
      });
    }
  }
}

// (the top frame only, as before: the preloads run in every frame now, for src/preload/privacy.js)
if (window === window.top) {
  // A file dropped on a page that does not take it (no upload box there: the page did not call
  // preventDefault on the drop) opens in this tab, any others in new tabs, as in Chrome; one the page
  // takes stays the page's. (A file from File Explorer, or a download dragged out of a list.)
  const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
  window.addEventListener('dragover', (e) => {
    if (!e.isTrusted || e.defaultPrevented || !hasFiles(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  });
  window.addEventListener('drop', (e) => {
    if (!e.isTrusted || !hasFiles(e)) return;
    const paths = [...e.dataTransfer.files].map((f) => {
      try {
        return webUtils.getPathForFile(f);
      } catch {
        return '';
      }
    });
    if (!paths.some(Boolean)) return;
    // (the page's own handlers first: those on the window come after this one)
    setTimeout(() => !e.defaultPrevented && ipcRenderer.invoke('guest:openFiles', paths.filter(Boolean)).catch(() => {}), 0);
  });

  const CODE_KEYS = {
    Equal: '=', Minus: '-', Comma: ',', Period: '.', Slash: '/', Backslash: '\\', Semicolon: ';', Quote: "'",
    BracketLeft: '[', BracketRight: ']', Backquote: '`', Space: 'Space', Tab: 'Tab', Enter: 'Enter',
    Escape: 'Esc', Backspace: 'Backspace', Delete: 'Delete', Insert: 'Insert', Home: 'Home', End: 'End',
    PageUp: 'PageUp', PageDown: 'PageDown', ArrowLeft: 'Left', ArrowRight: 'Right', ArrowUp: 'Up', ArrowDown: 'Down',
    NumpadAdd: 'NumpadAdd', NumpadSubtract: 'NumpadSubtract', Numpad0: 'Numpad0',
  };

  function toAccelerator(e) {
    const code = e.code || '';
    let key = null;
    if (/^Key[A-Z]$/.test(code)) key = code.slice(3);
    else if (/^Digit[0-9]$/.test(code)) key = code.slice(5);
    else if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) key = code;
    else if (CODE_KEYS[code]) key = CODE_KEYS[code];
    if (!key) return null;
    const mods = [];
    if (e.ctrlKey) mods.push('Ctrl');
    if (e.altKey) mods.push('Alt');
    if (e.shiftKey) mods.push('Shift');
    if (e.metaKey) mods.push('Meta');
    return [...mods, key].join('+');
  }

  let soft = new Map();
  ipcRenderer
    .invoke('guest:shortcuts')
    .then((map) => (soft = new Map(Object.entries(map || {}))))
    .catch(() => {});

  window.addEventListener(
    'keydown',
    (e) => {
      if (!e.isTrusted || (!e.ctrlKey && !e.altKey && !/^F\d+$/.test(e.code))) return;
      const acc = toAccelerator(e);
      const id = acc && soft.get(acc);
      if (!id) return;
      // Let the page react first; only act when it did not claim the key.
      setTimeout(() => {
        if (!e.defaultPrevented) ipcRenderer.sendToHost('tyran:shortcut', id);
      }, 0);
    },
    false
  );

  if (location.protocol === 'tyran:') {
    const EVENTS = new Set(['settings:changed', 'shortcuts:changed', 'bookmarks:changed', 'history:changed', 'downloads:update', 'downloads:done', 'downloads:changed', 'ba:preview', 'wallpapers:changed', 'extensions:changed', 'nikke:progress', 'nikke:changed', 'nikke:cards', 'azur:progress', 'azur:changed', 'azur:cards', 'sekai:progress', 'sekai:changed', 'sekai:cards', 'data:progress', 'adblock:braveProgress', 'update:state', 'livewalls:progress', 'winhistory:changed', 'scanhistory:changed', 'vpn:changed', 'privhistory:changed', 'privhistory:locked', 'popups:changed', 'profiles:changed', 'calendar:changed']);
    contextBridge.exposeInMainWorld('tyran', {
      invoke: (channel, ...args) => ipcRenderer.invoke(channel, ...args),
      on(channel, cb) {
        if (!EVENTS.has(channel)) throw new Error('Unknown event ' + channel);
        const fn = (_e, ...args) => cb(...args);
        ipcRenderer.on(channel, fn);
        return () => ipcRenderer.removeListener(channel, fn);
      },
      // Ask the browser shell to do something (open a tab, run a command...).
      host: (type, payload) => ipcRenderer.sendToHost('tyran:host', { type, payload }),
      // where a file dropped on the page is on the disk (fonts dropped in Settings)
      pathOf: (file) => webUtils.getPathForFile(file),
    });
  }

  // ---------------------------------------------------------------- mouse cursor
  // The cursor chosen in Settings → Giao diện (a copy of src/shared/cursor.js, which the window uses):
  // on TyranWeb's own pages always, on websites unless turned off there. Websites get an .ani's first
  // frame only.
  const FALLBACK = { arrow: 'default', hand: 'pointer', text: 'text' };

  function cursorKit(doc, animate) {
    let style = null;
    let timers = {};
    let on = false;
    // a page's own hand / arrow, found as the pointer comes over it
    doc.addEventListener(
      'mouseover',
      (e) => {
        const el = e.target;
        if (!on || !el || el.nodeType !== 1 || el.hasAttribute('data-tyran-cur')) return;
        const c = getComputedStyle(el).cursor;
        if (c === 'pointer') el.setAttribute('data-tyran-cur', 'hand');
        else if (c === 'default') el.setAttribute('data-tyran-cur', 'arrow');
      },
      true
    );
    return (cfg) => {
      for (const t of Object.values(timers)) clearTimeout(t);
      timers = {};
      for (const k of Object.keys(FALLBACK)) doc.documentElement?.style.removeProperty('--tyran-' + k);
      on = !!cfg;
      if (!cfg) {
        style?.remove();
        style = null;
        for (const el of doc.querySelectorAll('[data-tyran-cur]')) el.removeAttribute('data-tyran-cur');
        return;
      }
      style ||= Object.assign(doc.createElement('style'), { id: 'tyran-cursor' });
      const slot = (k) => cfg[k]?.css || FALLBACK[k];
      style.textContent =
        `:root{--tyran-arrow:${slot('arrow')};--tyran-hand:${slot('hand')};--tyran-text:${slot('text')};cursor:var(--tyran-arrow)!important}` +
        '[data-tyran-cur=arrow]{cursor:var(--tyran-arrow)!important}[data-tyran-cur=hand]{cursor:var(--tyran-hand)!important}' +
        ':where(input:not([type=button],[type=submit],[type=reset],[type=checkbox],[type=radio],[type=range],[type=color],[type=file],[type=image]),textarea,[contenteditable]:not([contenteditable=false])){cursor:var(--tyran-text)}';
      const put = () => (doc.head || doc.documentElement)?.append(style);
      if (doc.documentElement) put();
      else doc.addEventListener('DOMContentLoaded', put, { once: true });
      if (!animate) return;
      for (const k of Object.keys(FALLBACK)) {
        const frames = cfg[k]?.frames;
        if (!frames?.length) continue;
        let i = 0;
        const next = () => {
          doc.documentElement?.style.setProperty('--tyran-' + k, frames[i].css);
          const ms = frames[i].ms;
          i = (i + 1) % frames.length;
          timers[k] = setTimeout(next, ms);
        };
        next();
      }
    };
  }

  {
    const internal = location.protocol === 'tyran:';
    const apply = cursorKit(document, internal);
    const use = (cfg) => apply(cfg && (internal || cfg.pages) ? cfg : null);
    ipcRenderer.invoke('guest:cursor').then(use, () => {});
    ipcRenderer.on('cursor:changed', (_e, cfg) => use(cfg));
  }
}
