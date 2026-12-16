// Vượt link rút gọn: the toolbar's button, shown only on a link shortener's page (main/linkskip.js
// says which pages are, and where they lead once found: preload/webview.js). Its popover holds the
// destination: pressed, it is copied; or opened in a new tab or a new window. The tab itself stays.
import { api, h, on, emit } from './util.js';
import { T, active, byWc, createTab } from './tabs.js';
import { openPopover, closePopover, toast } from './menus.js';
import { icon } from 'tyran://shared/icons.js';
import { t } from 'tyran://shared/i18n.js';

// a tab's page as main/linkskip.js told it: { link } on a shortener's page (link: null until found)
function apply(tab, s) {
  const next = s?.page ? { page: s.page, link: s.link || null } : null;
  if (JSON.stringify(next) === JSON.stringify(tab.linkskip || null)) return;
  tab.linkskip = next;
  if (tab.id === T.activeId) emit('linkskip', tab);
}
api.on('linkskip:state', (s) => {
  const tab = byWc(s.wcId);
  if (tab) apply(tab, s);
});
// (a tab whose page TyranWeb may have told of before this window knew it: asked once per address)
export function askState(tab) {
  if (!tab?.wcId || tab.linkskipAsked === tab.url) return;
  tab.linkskipAsked = tab.url;
  api.invoke('linkskip:get', tab.wcId).then((s) => apply(tab, s)).catch(() => {});
}

export function linkskipPopover(anchor) {
  const tab = active();
  if (!tab?.linkskip) return;
  const box = h('button', { class: 'ls-link' });
  const toTab = h('button', { class: 'btn small', html: `${icon('plus', 14)}<span>${t('Mở trong tab mới')}</span>` });
  const toWindow = h('button', { class: 'btn small', html: `${icon('window', 14)}<span>${t('Mở trong cửa sổ mới')}</span>` });
  const link = () => tab.linkskip?.link || '';
  // (the link as it is now: a moment's wait while the page's steps go on)
  const paint = () => {
    const url = link();
    box.disabled = toTab.disabled = toWindow.disabled = !url;
    box.title = url;
    box.innerHTML = url ? `<span class="ls-url"></span>${icon('copy', 15)}` : '<span class="spinner"></span>';
    if (url) box.querySelector('.ls-url').textContent = url;
  };
  box.addEventListener('click', () => {
    if (!link()) return;
    api.invoke('clipboard:write', link());
    box.classList.add('copied');
    toast(t('Đã sao chép liên kết'), { icon: 'copy' });
  });
  toTab.addEventListener('click', () => {
    const url = link();
    if (!url) return;
    closePopover();
    createTab({ url, openerId: tab.id });
  });
  toWindow.addEventListener('click', () => {
    const url = link();
    if (!url) return;
    closePopover();
    api.invoke('win:openUrl', url);
  });
  const body = h(
    'div',
    { class: 'ls-pop' },
    h('div', { class: 'pop-head' }, h('span', { class: 'pop-head-ico', html: icon('link', 18) }), h('b', { text: t('Vượt link rút gọn') })),
    box,
    h('div', { class: 'ls-actions' }, toTab, toWindow)
  );
  paint();
  const pop = openPopover(body, anchor, { align: 'end', focus: false });
  const off = on('linkskip', (x) => (x === tab && pop.node.isConnected ? paint() : null));
  const gone = on('active', () => closePopover());
  const stop = new MutationObserver(() => {
    if (pop.node.isConnected) return;
    off?.();
    gone?.();
    stop.disconnect();
  });
  stop.observe(pop.node.parentNode, { childList: true });
}
