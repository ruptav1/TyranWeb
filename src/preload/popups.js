'use strict';
// In every frame of the tabs: the user's own presses (the link's address when one is pressed), told
// to main/popupguard.js, so a tab the page opens by itself can be told from one the user asked for.
// Only real input counts (event.isTrusted: a page's scripts cannot make it); nothing of the page is
// read but the link pressed.
const { ipcRenderer } = require('electron');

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
