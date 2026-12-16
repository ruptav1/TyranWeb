// Chế độ đọc: the address bar's book (shown once the page is found to have an article: main/reader.js)
// and F9. In reader view the book opens the look of the page (background, size, font, width: kept in
// settings.reader, changed in the open reader pages at once) and the way back to the page.
import { api, h, emit } from './util.js';
import { S } from './state.js';
import { T, active, byWc, goBack, navigate } from './tabs.js';
import { openPopover, closePopover, toast } from './menus.js';
import { icon } from 'tyran://shared/icons.js';
import { t } from 'tyran://shared/i18n.js';

// a page found to have an article, or not (main/reader.js)
api.on('reader:able', ({ wcId, url, able }) => {
  const tab = byWc(wcId);
  if (!tab || tab.reader || tab.url !== url || !!tab.readerAble === able) return;
  tab.readerAble = able;
  if (tab.id === T.activeId) emit('reader', tab);
});
// (a tab this window was given: asked once per address)
export function askReader(tab) {
  if (!tab?.wcId || !tab.ready || tab.reader || tab.readerAsked === tab.url) return;
  tab.readerAsked = tab.url;
  api.invoke('reader:able', tab.wcId).then((s) => {
    if (s && s.url === tab.url && !!tab.readerAble !== s.able) {
      tab.readerAble = s.able;
      if (tab.id === T.activeId) emit('reader', tab);
    }
  }, () => {});
}

export async function toggleReader(tab = active()) {
  if (!tab?.wcId || !tab.ready) return;
  if (tab.reader) return leaveReader(tab);
  if (!/^https?:/i.test(tab.url)) return;
  tab.readerBusy = true;
  emit('reader', tab);
  const ok = await api.invoke('reader:open', tab.wcId).catch(() => false);
  tab.readerBusy = false;
  emit('reader', tab);
  if (!ok) toast(t('Không tìm thấy bài viết trên trang này'), { icon: 'info' });
}

export function leaveReader(tab = active()) {
  if (!tab?.reader) return;
  closePopover();
  if (tab.canBack) goBack(tab.id);
  else navigate(tab.id, tab.url);
}

const THEMES = [
  ['auto', t('Theo giao diện'), 'linear-gradient(135deg, #fdfbfa 50%, #1b181c 50%)'],
  ['light', t('Sáng'), '#fdfbfa'],
  ['pink', t('Hồng'), '#fff1f6'],
  ['sepia', t('Giấy cũ'), '#f5ecd9'],
  ['dark', t('Tối'), '#1b181c'],
];
const look = () => ({ theme: 'auto', font: 'serif', size: 19, width: 'medium', ...(S.settings.reader || {}) });
const setLook = (patch) => {
  S.settings.reader = { ...look(), ...patch };
  api.invoke('settings:set', { reader: S.settings.reader });
};

export function readerPopover(anchor) {
  const tab = active();
  if (!tab) return;
  if (!tab.reader) return void toggleReader(tab);
  const swatches = h('div', { class: 'rd-swatches' });
  for (const [id, name, bg] of THEMES) {
    const b = h('button', { class: 'rd-swatch', title: name, style: { background: bg }, 'aria-label': name });
    b.dataset.id = id;
    b.addEventListener('click', () => (setLook({ theme: id }), paint()));
    swatches.append(b);
  }
  const size = h('span', { class: 'rd-size' });
  const step = (d) => {
    setLook({ size: Math.min(30, Math.max(13, look().size + d)) });
    paint();
  };
  const seg = (key, opts) => {
    const box = h('div', { class: 'rd-seg' });
    for (const [v, label] of opts) {
      const b = h('button', { text: label });
      b.dataset.v = v;
      b.addEventListener('click', () => (setLook({ [key]: v }), paint()));
      box.append(b);
    }
    box.dataset.key = key;
    return box;
  };
  const fonts = seg('font', [['serif', t('Có chân')], ['sans', t('Không chân')]]);
  const widths = seg('width', [['narrow', t('Hẹp')], ['medium', t('Vừa')], ['wide', t('Rộng')]]);
  const body = h(
    'div',
    { class: 'site-pop rd-pop' },
    h('div', { class: 'pop-head' }, h('span', { class: 'pop-head-ico', html: icon('reader', 18) }), h('b', { text: t('Chế độ đọc') })),
    h('div', { class: 'rd-row' }, h('span', { text: t('Nền') }), swatches),
    h(
      'div',
      { class: 'rd-row' },
      h('span', { text: t('Cỡ chữ') }),
      h('div', { class: 'rd-steps' }, h('button', { class: 'icon-btn', title: t('Nhỏ hơn'), html: icon('minus', 15), onclick: () => step(-1) }), size, h('button', { class: 'icon-btn', title: t('Lớn hơn'), html: icon('plus', 15), onclick: () => step(1) }))
    ),
    h('div', { class: 'rd-row' }, h('span', { text: t('Phông chữ') }), fonts),
    h('div', { class: 'rd-row' }, h('span', { text: t('Độ rộng') }), widths),
    h('div', { class: 'pop-foot' }, h('button', { class: 'btn small', html: t('{0} Thoát chế độ đọc', icon('back', 14)), onclick: () => leaveReader(tab) }))
  );
  const paint = () => {
    const l = look();
    for (const b of swatches.children) b.classList.toggle('on', b.dataset.id === l.theme);
    size.textContent = String(l.size);
    for (const s of [fonts, widths]) for (const b of s.children) b.classList.toggle('on', b.dataset.v === l[s.dataset.key]);
  };
  paint();
  openPopover(body, anchor, { align: 'end' });
}
