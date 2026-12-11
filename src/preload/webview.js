'use strict';
// Preload for every tab (<webview>). Runs in an isolated world; web pages never see it.
//  * all pages: browser shortcuts the page did not handle; the mouse's side buttons (back / forward)
//  * tyran:// pages only: the `window.tyran` bridge used by internal pages
const { contextBridge, ipcRenderer, webUtils } = require('electron');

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
    const EVENTS = new Set(['settings:changed', 'shortcuts:changed', 'bookmarks:changed', 'history:changed', 'downloads:update', 'downloads:done', 'downloads:changed', 'ba:preview', 'wallpapers:changed', 'extensions:changed', 'nikke:progress', 'nikke:changed', 'nikke:cards', 'azur:progress', 'azur:changed', 'azur:cards', 'sekai:progress', 'sekai:changed', 'sekai:cards', 'data:progress', 'adblock:braveProgress', 'update:state', 'livewalls:progress', 'winhistory:changed', 'scanhistory:changed', 'vpn:changed', 'privhistory:changed', 'privhistory:locked', 'popups:changed', 'profiles:changed']);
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
