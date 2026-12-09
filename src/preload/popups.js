'use strict';
// In every frame of the tabs: the user's own presses (the link's address when one is pressed), told
// to main/popupguard.js, so a tab the page opens by itself can be told from one the user asked for.
// Only real input counts (event.isTrusted: a page's scripts cannot make it); nothing of the page is
// read but the link pressed.
const { ipcRenderer, contextBridge } = require('electron');

function linkOf(target) {
  const a = target && target.closest ? target.closest('a[href], area[href]') : null;
  if (!a) return '';
  try {
    return new URL(a.getAttribute('href'), document.baseURI).href;
  } catch {
    return '';
  }
}
function press(e) {
  if (!e.isTrusted) return;
  if (e.type === 'keydown' && e.key !== 'Enter' && e.key !== ' ') return;
  try {
    ipcRenderer.send('popup:press', linkOf(e.target));
  } catch {
    /* (the page is going) */
  }
}
for (const type of ['pointerdown', 'click', 'auxclick', 'keydown']) addEventListener(type, press, { capture: true, passive: true });

// ---------------------------------------------------------------- window.open
// The page's world: a tab its window.open opened (TyranWeb opens it itself, so the real window.open
// gives null) gives back a stand-in for that tab's window instead, as a window it opened would be in
// Chrome: closed, close(), focus(), location (main/winopen.js). Null stays null where nothing opened
// (the popup guard kept or dropped it) and with noopener. Whole by itself (it is run from its source).
function standIns(bridge) {
  const open = window.open;
  if (typeof open !== 'function') return;
  // (noopener / noreferrer in the features: null, as the standard says)
  const noOpener = (features) => {
    for (const m of String(features ?? '').toLowerCase().matchAll(/([^\s,=]+)(?:\s*=\s*([^\s,=]*))?/g)) {
      if (m[1] !== 'noopener' && m[1] !== 'noreferrer') continue;
      const v = m[2] ?? '';
      if (v === '' || v === 'yes' || v === 'true' || (parseInt(v, 10) || 0) !== 0) return true;
    }
    return false;
  };
  const crossOrigin = () => new DOMException('Blocked a frame from accessing a cross-origin frame.', 'SecurityError');
  function standFor(token) {
    let gone = false;
    const go = (url) => {
      let to;
      try {
        to = new URL(String(url), document.baseURI).href;
      } catch {
        throw new DOMException(`'${url}' is not a valid URL.`, 'SyntaxError');
      }
      if (!gone) bridge.act(token, 'go', to);
    };
    // (its address only for a page of the same origin; another site's throws, as in browsers)
    const href = () => {
      const u = bridge.url(token);
      if (u == null) throw crossOrigin();
      return u;
    };
    const location = Object.defineProperties(
      {},
      {
        href: { get: href, set: go, enumerable: true },
        assign: { value: go },
        replace: { value: go },
        toString: { value: href },
      }
    );
    const win = {};
    const me = { get: () => win };
    return Object.defineProperties(win, {
      closed: { get: () => gone || (gone = !!bridge.closed(token)), enumerable: true },
      close: {
        value() {
          if (!gone) bridge.act(token, 'close');
          gone = true;
        },
      },
      focus: { value: () => void (gone || bridge.act(token, 'focus')) },
      blur: { value() {} },
      postMessage: { value() {} },
      location: { get: () => location, set: go, enumerable: true },
      opener: { value: null, writable: true },
      length: { value: 0 },
      window: me,
      self: me,
      frames: me,
      top: me,
      parent: me,
    });
  }
  const wrapped = new Proxy(open, {
    apply(target, self, args) {
      try {
        bridge.arm();
      } catch {
        return Reflect.apply(target, self, args);
      }
      let w = null;
      let token = null;
      try {
        w = Reflect.apply(target, self, args);
      } finally {
        try {
          token = bridge.take();
        } catch {
          token = null;
        }
      }
      return w || !token || noOpener(args[2]) ? w : standFor(token);
    },
  });
  try {
    Object.defineProperty(window, 'open', { value: wrapped, writable: true, enumerable: true, configurable: true });
  } catch {
    /* (left as it is) */
  }
}

try {
  contextBridge.executeInMainWorld({
    func: standIns,
    args: [
      {
        arm: () => ipcRenderer.sendSync('winopen:arm'),
        take: () => ipcRenderer.sendSync('winopen:take'),
        closed: (token) => ipcRenderer.sendSync('winopen:closed', token),
        url: (token) => ipcRenderer.sendSync('winopen:url', token),
        act: (token, op, url) => ipcRenderer.send('winopen:do', token, op, url),
      },
    ],
  });
} catch (err) {
  console.warn('[popups]', err && err.message);
}
