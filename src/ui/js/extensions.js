// Chrome extensions (installed by src/main/extensions.js): the toolbar's Tiện ích button with their
// popups, and "Thêm vào TyranWeb" on a Chrome Web Store page.
import { api, h, on, emit, esc, clamp, debounce } from './util.js';
import { S } from './state.js';
import { T, active, activate, byWc, closeTab, createTab } from './tabs.js';
import { openPopover, closePopover, toast } from './menus.js';
import { icon } from 'tyran://shared/icons.js';
import { t } from 'tyran://shared/i18n.js';

export const EXT = { list: [] };

export async function loadExtensions() {
  EXT.list = await api.invoke('ext:list').catch(() => []);
  if (panel && !EXT.list.some((x) => x.id === panel.dataset.id && x.enabled !== false && x.loaded)) removePanel();
  emit('extensions');
  syncStoreBar();
  reportTabs();
}

// which tabs this window has, for extensions' chrome.tabs (only while some are installed)
function sendTabs() {
  if (!EXT.list.length || S.private) return;
  const tabs = [];
  for (const tab of T.list) {
    if (tab.incognito || !tab.webview) continue;
    try {
      // A newly opened page can already have a webContents before dom-ready.
      const wcId = tab.wcId || tab.webview.getWebContentsId();
      if (wcId) tabs.push({ wcId, active: tab.id === T.activeId, pinned: !!tab.pinned, favicon: tab.favicon || '' });
    } catch {
      /* not attached yet */
    }
  }
  return api.invoke('crx:tabs-state', tabs).catch(() => {});
}
const reportTabs = debounce(sendTabs, 100);
on('tabs:changed', reportTabs);
on('active', () => {
  if (panel && active()?.incognito) {
    api.invoke('crx:panel-toggle', panel.dataset.id, true).catch(() => {});
    removePanel();
  }
  sendTabs();
});
api.on('crx:activate', (wcId) => byWc(wcId) && activate(byWc(wcId).id));
api.on('crx:close', (wcId) => byWc(wcId) && closeTab(byWc(wcId).id, { force: true }));
api.on('extensions:changed', loadExtensions);

const STORE_PAGE = /^https:\/\/(chromewebstore\.google\.com\/detail\/|chrome\.google\.com\/webstore\/detail\/)/;
export const storeIdOf = (url) => (STORE_PAGE.test(url || '') ? (/\/([a-p]{32})(?=[/?#]|$)/.exec(url) || [])[1] || null : null);
const STORE_HOME = 'https://chromewebstore.google.com/';

const iconImg = (x, size = 18) => (x.icon ? `<img class="ext-icon" src="${esc(x.icon)}" width="${size}" height="${size}" alt="">` : icon('puzzle', size));

// ---------------------------------------------------------------- the toolbar button
export function extensionsPopover(anchor) {
  if (S.private || active()?.incognito) return toast(t('Tiện ích chỉ hoạt động trong tab thường.'), { icon: 'info' });
  const on = EXT.list.filter((x) => x.enabled !== false && x.loaded);
  const row = (x) => {
    const action = h('button', { class: 'ext-row', html: iconImg(x), onclick: () => openExtension(x, anchor) }, h('span', { text: x.name }));
    if (!x.sidePanel) return action;
    action.style.flex = '1';
    action.style.minWidth = '0';
    const side = h('button', { class: 'icon-btn', title: t('Mở bảng bên'), 'aria-label': t('Mở bảng bên'), html: icon('sidebarRight', 16), onclick: () => openExtension(x, anchor, true) });
    return h('div', { style: { display: 'flex', alignItems: 'center' } }, action, side);
  };
  const box = h(
    'div',
    { class: 'ext-pop' },
    h('div', { class: 'ext-pop-head' }, h('b', { text: t('Tiện ích') })),
    ...(on.length ? on.map(row) : [h('p', { class: 'ext-empty', text: t('Chưa có tiện ích nào đang bật.') })]),
    h(
      'div',
      { class: 'ext-pop-foot' },
      h('button', { class: 'btn small ghost', html: `${icon('sliders', 14)}<span>${t('Quản lý')}</span>`, onclick: () => (closePopover(), createTab({ url: 'tyran://settings/#extensions' })) }),
      h('button', { class: 'btn small ghost', html: `${icon('external', 14)}<span>Chrome Web Store</span>`, onclick: () => (closePopover(), createTab({ url: STORE_HOME })) })
    )
  );
  openPopover(box, anchor, { align: 'end', className: 'ext-popover' });
}

// A side panel belongs to the window, outside the popover's click-capturing
// scrim. The tab stays usable and the same webview survives tab switches.
let panel = null;
const warned = new Set();
function removePanel() {
  panel?.remove();
  panel = null;
}
api.on('crx:panel', (info) => {
  removePanel();
  if (!info || S.private || active()?.incognito) return;
  const x = EXT.list.find((e) => e.id === info.id && e.loaded && e.enabled !== false);
  if (!x || !info.url.startsWith('chrome-extension://' + x.id + '/')) return;
  closePopover();
  const close = () => {
    if (panel !== box) return;
    removePanel();
    api.invoke('crx:panel-toggle', x.id, true).catch(() => {});
  };
  const box = h('aside', { id: 'ext-panel', class: 'chrome', dataset: { id: x.id }, 'aria-label': x.name });
  panel = box;
  const head = h('div', { class: 'ext-panel-head', html: iconImg(x) },
    h('b', { text: x.name }),
    h('button', { class: 'icon-btn', title: t('Tải lại'), 'aria-label': t('Tải lại'), html: icon('reload', 15), onclick: () => load() }),
    h('button', { class: 'icon-btn', title: t('Đóng'), 'aria-label': t('Đóng'), html: icon('x', 16), onclick: close }));
  const load = () => {
    const wv = h('webview', { class: 'ext-panel-view', name: 'panel', partition: S.partition || 'persist:tyran', webpreferences: 'tyranPanel=yes', allowpopups: true, src: info.url });
    const fail = () => {
      if (!wv.isConnected) return;
      wv.replaceWith(h('div', { class: 'ext-panel-error', role: 'alert', text: t('Không mở được bảng bên của {0}.', x.name) }));
    };
    wv.addEventListener('did-fail-load', (e) => e.isMainFrame && e.errorCode !== -3 && fail());
    wv.addEventListener('render-process-gone', fail);
    wv.addEventListener('close', close);
    wv.addEventListener('ipc-message', (e) => e.channel === 'tyran:shortcut' && emit('command', { id: e.args[0] }));
    box.replaceChildren(head, wv);
  };
  load();
  document.querySelector('#main').append(box);
  if (info.missing?.length && !warned.has(x.id)) {
    warned.add(x.id);
    toast(t('Một số tính năng của {0} cần API Chrome chưa được hỗ trợ: {1}.', x.name, info.missing.join(', ')), { icon: 'info', timeout: 6500 });
  }
});

// Prefer the extension's panel over options. A regular popup stays available
// when both pages exist and the action isn't set to toggle the panel.
async function openExtension(x, anchor, preferPanel = false) {
  if (S.private || active()?.incognito) return;
  await sendTabs();
  if (active()?.incognito) return;
  const p = await api.invoke('ext:pages', x.id).catch(() => null);
  if (active()?.incognito) return;
  if (p?.usePanel || (preferPanel && p?.panel)) {
    closePopover();
    await api.invoke('crx:panel-toggle', x.id, false).catch(() => toast(t('Không mở được bảng bên của {0}.', x.name), { icon: 'warn' }));
  } else if (p?.action) closePopover();
  else if (preferPanel) toast(t('Không mở được bảng bên của {0}.', x.name), { icon: 'warn' });
  else if (p?.popup) {
    const wv = document.createElement('webview');
    wv.setAttribute('partition', S.partition || 'persist:tyran');
    wv.setAttribute('src', p.popup);
    // (its links and window.open become tabs: main.js lets it open its own pages; without this the
    // webview drops them, as Authenticator's Import pages were)
    wv.setAttribute('allowpopups', '');
    wv.className = 'ext-popup';
    // (on a plain, solid card: the popup's own frosted panes cannot blur through a frosted card)
    const pop = openPopover(h('div', { class: 'ext-popup-wrap' }, wv), anchor, { align: 'end', className: 'ext-popover ext-popup-pop', focus: false });
    // as big as the popup's page wants (Chrome's limits: 800 × 600): its preferred size, told by main
    // as it changes (a page built late, as PreMiD's, grows after it loaded); measured once at first
    const size = (w, hgt) => {
      wv.style.width = clamp(w, 200, Math.min(800, innerWidth - 40)) + 'px';
      wv.style.height = clamp(hgt, 80, Math.min(600, innerHeight - 110)) + 'px';
      pop.reposition();
    };
    let told = false;
    // (a tab it opens takes the focus, so it closes, as Chrome's popups do)
    const offTab = api.on('tab:open', ({ openerWcId }) => {
      if (!wv.isConnected) return offTab();
      let mine = false;
      try {
        mine = openerWcId === wv.getWebContentsId();
      } catch {
        /* not attached */
      }
      if (mine) closePopover();
    });
    const off = api.on('ext:popup-size', (id, s) => {
      if (!wv.isConnected) return off();
      let mine = false;
      try {
        mine = id === wv.getWebContentsId();
      } catch {
        /* not attached yet */
      }
      if (!mine || !s?.width || !s?.height) return;
      told = true;
      size(s.width, s.height);
    });
    const fit = async () => {
      if (told) return;
      const [w, hgt] = await wv.executeJavaScript('[document.documentElement.scrollWidth, document.documentElement.scrollHeight]').catch(() => [360, 480]);
      if (!told) size(w, hgt);
    };
    wv.addEventListener('dom-ready', () => {
      fit();
      setTimeout(fit, 400);
    });
    wv.addEventListener('ipc-message', (e) => e.channel === 'tyran:shortcut' && emit('command', { id: e.args[0] }));
  } else if (p?.options) {
    closePopover();
    createTab({ url: p.options });
  } else toast(t('{0} không có bảng điều khiển', x.name), { icon: 'info' });
}

// ---------------------------------------------------------------- on the Chrome Web Store
let bar = null;
let barFor = '';

export function syncStoreBar() {
  const tab = active();
  const id = tab && !tab.incognito ? storeIdOf(tab.url) : null;
  if (!id) {
    bar?.remove();
    bar = null;
    barFor = '';
    return;
  }
  const have = EXT.list.find((x) => x.storeId === id);
  const key = `${id}|${have?.version || ''}`;
  if (bar && barFor === key && bar.isConnected) return;
  barFor = key;
  bar?.remove();
  bar = h('div', { id: 'ext-store-bar' }, h('span', { class: 'ext-store-ico', html: icon('puzzle', 18) }));
  if (have) {
    bar.append(
      h('span', { class: 'ext-store-text', html: `<b>${esc(have.name)}</b> ${t('đã có trong TyranWeb')}` }),
      h('button', { class: 'btn small', text: t('Cài lại / cập nhật'), onclick: () => install(id) }),
      h('button', { class: 'btn small ghost', text: t('Quản lý'), onclick: () => createTab({ url: 'tyran://settings/#extensions' }) })
    );
  } else {
    bar.append(h('button', { class: 'btn small primary', html: `${icon('plus', 14)}<span>${t('Thêm vào TyranWeb')}</span>`, onclick: () => install(id) }));
  }
  document.querySelector('#content')?.append(bar);
}

// download, show what it is and what it may do, and only then add it
export async function install(raw) {
  const busy = toast(t('Đang tải tiện ích…'), { icon: 'download', timeout: 30000 });
  let info;
  try {
    info = await api.invoke('ext:prepare', raw);
  } catch (err) {
    busy?.remove?.();
    return toast(String(err.message || err).replace(/^.*Error: /, ''), { icon: 'warn', timeout: 5000 });
  }
  busy?.remove?.();
  const card = h(
    'div',
    { class: 'ext-confirm' },
    h('div', { class: 'ext-confirm-head', html: `${iconImg(info, 36)}<div><b>${esc(info.name)}</b><span>${t('Phiên bản')} ${esc(info.version || '?')}${info.update ? t(' · đã cài, sẽ được thay') : ''}</span></div>` }),
    h('p', { text: info.permissions.length ? t('Tiện ích này sẽ có thể:') : t('Tiện ích này không xin quyền đặc biệt nào.') }),
    info.permissions.length ? h('ul', {}, ...info.permissions.map((p) => h('li', { text: p }))) : null,
    h(
      'div',
      { class: 'ext-confirm-actions' },
      h('button', { class: 'btn', text: t('Huỷ'), onclick: () => (api.invoke('ext:cancel', info.token), closePopover()) }),
      h('button', {
        class: 'btn primary',
        text: info.update ? t('Cập nhật') : t('Thêm tiện ích'),
        onclick: async (e) => {
          e.currentTarget.disabled = true;
          try {
            const x = await api.invoke('ext:confirm', info.token);
            closePopover();
            toast(t('Đã thêm {0}', x.name), { icon: 'check', timeout: 4500 });
            loadExtensions();
          } catch (err) {
            closePopover();
            toast(t('Không nạp được tiện ích: ') + String(err.message || err).replace(/^.*Error: /, ''), { icon: 'warn', timeout: 6000 });
          }
        },
      })
    )
  );
  const r = document.querySelector('#ext-store-bar')?.getBoundingClientRect() || { left: innerWidth / 2 - 200, bottom: 120, width: 400 };
  openPopover(card, { x: Math.max(8, r.left + r.width / 2 - 200), y: r.bottom + 6 }, { className: 'ext-confirm-pop', onClose: () => api.invoke('ext:cancel', info.token) });
}

on('active', syncStoreBar);
on('tab:update', syncStoreBar);
on('tabs:changed', syncStoreBar);
