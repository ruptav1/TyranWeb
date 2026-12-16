'use strict';
// Video ở tab mở nền (main/bgmedia.js): in each frame of a page in a tab opened in the background, its
// videos and sounds wait until the tab is first shown, as in Chrome. What the page asks to play is
// played then (its play() answered then); what would start by itself (autoplay) starts then. Runs in
// an isolated world; the waiting is put in the page's own world before its scripts run.
const { ipcRenderer, contextBridge } = require('electron');

// The page's world. Whole by itself (it is run from its source).
function holdMedia() {
  const KEY = Symbol.for('tyranweb.bgmedia');
  if (window[KEY]) return;
  const proto = HTMLMediaElement.prototype;
  const realPlay = proto.play;
  const realPause = proto.pause;
  let holding = true;
  const waiting = []; // { el, resolve, reject }: play() asked meanwhile
  const auto = new Set(); // elements that would start by themselves (their autoplay taken until then)
  const stopped = new Set(); // elements that started anyway, stopped at once

  proto.play = new Proxy(realPlay, {
    apply(target, self, args) {
      if (!holding) return Reflect.apply(target, self, args);
      return new Promise((resolve, reject) => waiting.push({ el: self, resolve, reject }));
    },
  });
  // (paused meanwhile: what it asked is called off, as a real pause() does to a play() under way)
  proto.pause = new Proxy(realPause, {
    apply(target, self, args) {
      if (holding) {
        for (let i = waiting.length - 1; i >= 0; i--) {
          if (waiting[i].el !== self) continue;
          waiting[i].reject(new DOMException('The play() request was interrupted by a call to pause().', 'AbortError'));
          waiting.splice(i, 1);
        }
        auto.delete(self);
        stopped.delete(self);
      }
      return Reflect.apply(target, self, args);
    },
  });

  const take = (el) => {
    if (!holding || !(el instanceof HTMLMediaElement) || !el.autoplay) return;
    auto.add(el);
    el.autoplay = false;
  };
  const scan = (node) => {
    if (node.nodeType !== 1) return;
    take(node);
    if (node.querySelectorAll) for (const el of node.querySelectorAll('video[autoplay], audio[autoplay]')) take(el);
  };
  const mo = new MutationObserver((records) => {
    for (const r of records) {
      if (r.type === 'attributes') take(r.target);
      else for (const n of r.addedNodes) scan(n);
    }
  });
  mo.observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['autoplay'] });
  // (one that starts all the same: stopped at once, started again then)
  const onPlay = (e) => {
    const el = e.target;
    if (!holding || !(el instanceof HTMLMediaElement)) return;
    stopped.add(el);
    Reflect.apply(realPause, el, []);
  };
  window.addEventListener('play', onPlay, true);

  Object.defineProperty(window, KEY, {
    configurable: true,
    value: () => {
      if (!holding) return;
      holding = false;
      mo.disconnect();
      window.removeEventListener('play', onPlay, true);
      const start = (el) => {
        try {
          return Promise.resolve(Reflect.apply(realPlay, el, []));
        } catch (err) {
          return Promise.reject(err);
        }
      };
      for (const el of auto) {
        if (!el.isConnected) continue;
        el.autoplay = true;
        start(el).catch(() => {});
      }
      for (const { el, resolve, reject } of waiting.splice(0)) start(el).then(resolve, reject);
      for (const el of stopped) if (el.isConnected && el.paused) start(el).catch(() => {});
      auto.clear();
      stopped.clear();
    },
  });
}

function letGo() {
  const go = window[Symbol.for('tyranweb.bgmedia')];
  if (typeof go === 'function') go();
}

if (!/^(tyran|chrome-extension|devtools):$/.test(location.protocol)) {
  let hold = false;
  try {
    hold = !!ipcRenderer.sendSync('media:held');
  } catch {
    hold = false;
  }
  if (hold) {
    try {
      contextBridge.executeInMainWorld({ func: holdMedia });
      ipcRenderer.once('media:go', () => {
        try {
          contextBridge.executeInMainWorld({ func: letGo });
        } catch {
          /* (the page is going) */
        }
      });
    } catch {
      /* (no page world: nothing to hold) */
    }
  }
}
