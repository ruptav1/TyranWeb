// Dịch trang, as in Chrome (main/translate.js; the page's side in preload/webview.js): a tab
// translated where it is. The address bar's button shows when the page says it is in another
// language than the one pages are translated to, and while it is translated; its popover has the
// page's language and that one (the original back, or the translation again), and every language
// Google translates to, found by typing its name (in the interface's language or English) or code.
import { api, h, on, emit } from './util.js';
import { S } from './state.js';
import { active, byWc } from './tabs.js';
import { openPopover } from './menus.js';
import { icon } from 'tyran://shared/icons.js';
import { t, LANG } from 'tyran://shared/i18n.js';

import { CODES } from 'tyran://shared/search.mjs';
import { NAMED_AS, EN, title } from 'tyran://shared/languages.js';
export { langName } from 'tyran://shared/languages.js';

const base = (code) => {
  const b = String(code || '').toLowerCase().split('-')[0];
  return { iw: 'he', jw: 'jv', tl: 'fil', nb: 'no' }[b] || b;
};

// the language pages are translated to: the one picked last, or the interface's own
export const target = () => S.settings.general.translateTo || (LANG === 'pt-BR' ? 'pt' : LANG);

const page = (tab) => /^(https?|file):/i.test(tab?.url || '');
// whether the address bar offers it: the page says it is in another language, or it is translated
export const offered = (tab) => page(tab) && !/^file:/i.test(tab.url) && (!!tab.translate || (!!tab.pageLang && base(tab.pageLang) !== base(target())));

// the page translated (and the popover shown, as Chrome's bubble is)
export async function translatePage(tab, tl = target(), { pop = true } = {}) {
  if (!tab?.wcId || !page(tab)) return;
  tab.translate = { on: true, tl, sl: tab.translate?.sl || '', busy: true, error: false };
  emit('translate', tab);
  if (pop) emit('translate:pop', tab);
  apply(await api.invoke('translate:start', tab.wcId, tl).catch(() => null));
}

// its original back (the tab no longer translates the pages it goes to)
export async function showOriginal(tab) {
  if (!tab?.wcId) return;
  tab.translate = { ...(tab.translate || {}), on: false, busy: false, error: false };
  emit('translate', tab);
  await api.invoke('translate:stop', tab.wcId).catch(() => {});
}

// ⋯ → Dịch…, its shortcut, the page's menu: the page translated, or its popover once it is
export function translateActive(tab = active()) {
  if (!page(tab)) return;
  if (tab.translate?.on) emit('translate:pop', tab);
  else translatePage(tab);
}

function apply(s) {
  const tab = s && byWc(s.wcId);
  if (!tab) return;
  if (s.on) tab.translate = { on: true, tl: s.tl, sl: s.sl || tab.translate?.sl || '', busy: !!s.busy, error: !!s.error };
  else if (tab.translate) tab.translate = { ...tab.translate, on: false, busy: false, error: false };
  emit('translate', tab);
}
api.on('translate:state', apply);

const fold = (s) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd');

export function translatePopover(anchor, tab = active()) {
  if (!page(tab)) return;
  const tr = () => tab.translate || {};
  const spin = h('span', { class: 'spinner' });
  const status = h('span');
  const from = h('button', { class: 'tr-side' });
  const to = h('button', { class: 'tr-side' });
  const search = h('input', { type: 'search', class: 'input tr-search', placeholder: t('Chọn ngôn ngữ cần dịch sang'), spellcheck: 'false' });
  const list = h('div', { class: 'tr-list', role: 'listbox' });
  const collator = new Intl.Collator(LANG);
  const langs = CODES.map((code) => ({ code, name: title(code) })).sort((a, b) => collator.compare(a.name, b.name));
  for (const l of langs) {
    l.key = fold(`${l.name} ${EN?.of(NAMED_AS[l.code] || l.code) || ''} ${l.code}`);
    l.btn = h('button', { class: 'tr-lang', role: 'option' }, h('span', { text: l.name }), h('span', { class: 'tr-check', html: icon('check', 14) }));
    l.btn.addEventListener('click', () => pick(l.code));
    list.append(l.btn);
  }
  const body = h(
    'div',
    { class: 'site-pop tr-pop' },
    h('div', { class: 'pop-head' }, h('span', { class: 'pop-head-ico', html: icon('translate', 18) }), h('div', { class: 'tr-head' }, h('b', { text: t('Google Dịch') }), h('div', { class: 'tr-status' }, spin, status))),
    h('div', { class: 'tr-sides' }, from, to),
    search,
    list
  );

  // the language it goes to now: while translated, that one; after, the one it went to
  const goal = () => (tr().on ? tr().tl : tr().tl || target());
  const paint = () => {
    const s = tr();
    const pageLang = s.sl || (tab.pageLang && base(tab.pageLang) !== base(goal()) ? base(tab.pageLang) : '');
    from.textContent = pageLang ? title(pageLang) : t('Ngôn ngữ được phát hiện');
    to.textContent = title(goal());
    from.classList.toggle('on', !s.on);
    to.classList.toggle('on', !!s.on);
    spin.hidden = !(s.on && s.busy && !s.error);
    status.textContent = s.on && s.error ? t('Không dịch được trang này') : s.on && s.busy ? t('Đang dịch…') : '';
    body.classList.toggle('bad', !!(s.on && s.error));
    for (const l of langs) l.btn.classList.toggle('on', l.code === goal());
  };
  const pick = async (code) => {
    search.value = '';
    filter();
    translatePage(tab, code, { pop: false });
    paint();
    await api.invoke('settings:set', { general: { translateTo: code } }).catch(() => {});
  };
  const filter = () => {
    const q = fold(search.value.trim());
    for (const l of langs) l.btn.hidden = !!q && !l.key.includes(q);
  };
  from.addEventListener('click', () => tr().on && showOriginal(tab));
  to.addEventListener('click', () => (!tr().on || tr().error) && translatePage(tab, goal(), { pop: false }));
  search.addEventListener('input', filter);
  search.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    const first = langs.find((l) => !l.btn.hidden);
    if (first) pick(first.code);
  });

  paint();
  openPopover(body, anchor, { align: 'end', focus: false });
  requestAnimationFrame(() => {
    const cur = list.querySelector('.tr-lang.on');
    if (cur) list.scrollTop = cur.offsetTop - (list.clientHeight - cur.offsetHeight) / 2;
  });
  const off = on('translate', (x) => {
    if (!body.isConnected) return off();
    if (x === tab) paint();
  });
}
