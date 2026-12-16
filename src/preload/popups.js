'use strict';
// In every frame of the tabs: the user's own presses, told to main/popupguard.js, so a tab the page
// opens by itself can be told from one the user asked for: the link's address when one is pressed,
// and what was pressed (aim): 'link' (a link to another page), 'control' (a button, a field, a
// link of the page itself, anything shown as pressable) or 'none' (text, a picture, empty page).
// A link or control the user cannot see (an ad's see-through link laid over the page, so any press
// lands on it) counts as nothing pressed. Only real input counts (event.isTrusted: a page's scripts
// cannot make it); nothing of the page is read but what was pressed.
const { ipcRenderer, contextBridge } = require('electron');

const CONTROLS = 'button, input:not([type=hidden]), select, textarea, label, summary, [role=button], [role=link], [role=menuitem], [role=tab], [role=option], [role=checkbox], [role=switch], [contenteditable=""], [contenteditable=true], [onclick], a[href], area[href]';

// (seen at all: the opacity of it and of the boxes around it)
function opacity(el) {
  let o = 1;
  for (let e = el; e && e.nodeType === 1 && o > 0.05; e = e.parentElement) {
    const v = parseFloat(getComputedStyle(e).opacity);
    if (!Number.isNaN(v)) o *= v;
  }
  return o;
}
const clear = (s) => s.backgroundImage === 'none' && /^(transparent|rgba\([^)]*,\s*0\))$/.test(s.backgroundColor.replace(/\s+/g, ' '));
// a see-through link or control: not seen at all, or a quarter of the view or more with nothing
// in it to see (no words, pictures or colour)
function unseen(el) {
  const r = el.getBoundingClientRect();
  const area = r.width * r.height;
  const view = innerWidth * innerHeight;
  if (!area || !view) return false;
  if (opacity(el) <= 0.05) return true;
  if (area < view / 4 || el.textContent.trim()) return false;
  if (el.querySelector('img, svg, video, canvas, picture, iframe, object, embed, input, button, select, textarea')) return false;
  return [el, ...el.querySelectorAll('*')].slice(0, 60).every((e) => clear(getComputedStyle(e)));
}
function pressed(target) {
  const el = target && target.nodeType === 1 ? target : target?.parentElement;
  if (!el || !el.closest) return { link: '', aim: 'none' };
  const a = el.closest('a[href], area[href]');
  if (a) {
    if (unseen(a)) return { link: '', aim: 'none' };
    let url = '';
    try {
      url = new URL(a.getAttribute('href'), document.baseURI).href;
    } catch {
      /* (no address) */
    }
    // (a link to a place on this page, or a script's: a control)
    const away = /^https?:/i.test(url) && url.split('#')[0] !== location.href.split('#')[0];
    return { link: away ? url : '', aim: away ? 'link' : 'control' };
  }
  const c = el.closest(CONTROLS) || (getComputedStyle(el).cursor === 'pointer' ? el : null);
  return { link: '', aim: c && !unseen(c) ? 'control' : 'none' };
}
function press(e) {
  if (!e.isTrusted) return;
  if (e.type === 'keydown' && e.key !== 'Enter' && e.key !== ' ') return;
  let what = { link: '', aim: 'control' };
  try {
    what = pressed(e.target);
  } catch {
    /* (a press all the same) */
  }
  try {
    ipcRenderer.send('popup:press', what);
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
