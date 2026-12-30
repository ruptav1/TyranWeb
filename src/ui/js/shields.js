// The address bar's shield and VPN buttons (omnibox.js draws them):
//  - the shield: the ad blocker on the page's site. On for every site; turned off here for this
//    site only (its list: privacy.adblockOff), the page reloaded. It names the engine really in use
//    and counts what it blocked on the page; an engine change made in Settings is told when it
//    takes over. Each protection has a switch of its own there, for this site only, over its
//    setting (main/siteshields.js), the page reloaded.
//  - VPN: Đổi vị trí (main/vpn.js, Tor), on or off for TyranWeb's pages, the country they seem to
//    come from, their address there, a new address.
//  - on a search engine's results page: the country its results are for (main/searchregion.js),
//    the page asked for again in the one picked.
import { api, h, emit } from './util.js';
import { S } from './state.js';
import { T, active, byWc, reload, navigate, createTab } from './tabs.js';
import { openPopover, closePopover, toast } from './menus.js';
import { icon } from 'tyran://shared/icons.js';
import { t } from 'tyran://shared/i18n.js';
import { regionName as named, regionOptions } from 'tyran://shared/regions.js';
import { targetLanguage } from 'tyran://shared/search.mjs';
import { langName, searchLanguages } from 'tyran://shared/languages.js';

const ENGINE_NAME = { ghostery: 'Thông thường', brave: 'Brave', 'brave-full': 'Brave đầy đủ' };
const ENGINE_DESC = { ghostery: 'Bộ lọc Ghostery (EasyList, EasyPrivacy…)', brave: 'Danh sách bộ lọc của Brave', 'brave-full': 'Bộ máy chặn quảng cáo của Brave (adblock-rust)' };

// what the shield shows for a tab: blocking here?, how many blocked
// (off for a site: the page is of it or of a subdomain of it, as main/adblock.js has it)
export function shieldState(tab) {
  let host = '';
  try {
    host = new URL(tab?.url || '').hostname;
  } catch {
    /* (no page) */
  }
  const off = (S.settings.privacy.adblockOff || []).some((d) => host === d || host.endsWith('.' + d));
  return { on: !off && siteAds(host), blocked: tab?.blocked || 0 };
}
// the ads blocked on that host: the site's own switch (a subdomain's over its domain's), else Settings
function siteAds(host) {
  let best = '';
  let v = !!S.settings.privacy.adblock;
  for (const [d, o] of Object.entries(S.settings.privacy.siteShields || {})) {
    if (typeof o?.ads === 'boolean' && d.length > best.length && (host === d || host.endsWith('.' + d))) {
      best = d;
      v = o.ads;
    }
  }
  return v;
}

api.on('adblock:count', ({ wcId, count }) => {
  const tab = byWc(wcId);
  if (!tab) return;
  tab.blocked = count;
  if (tab.id === T.activeId) emit('shields');
});
// (the VPN button lights when the pages really go through Tor, not only when it is asked for)
let routed = false;
export const vpnState = () => ({ on: routed, asked: !!S.settings.privacy.vpn });
api.invoke('vpn:routed').then((v) => ((routed = !!v), emit('shields')), () => {});
api.on('vpn:routed', (v) => {
  routed = !!v;
  emit('shields');
});
api.on('adblock:engine', ({ name }) => toast(t('Đã đổi bộ lọc quảng cáo: {0}', t(ENGINE_NAME[name] || name)), { icon: 'shieldCheck' }));

export async function shieldPopover(anchor) {
  const tab = active();
  if (!tab) return;
  const [engine, first] = await Promise.all([api.invoke('adblock:engine').catch(() => null), api.invoke('adblock:site', tab.url).catch(() => null)]);
  let site = first;
  const global = !!S.settings.privacy.adblock;
  const using = engine?.using || engine?.asked || S.settings.privacy.adblockEngine;
  const rows = [];
  // (the site's switch turns off all of it there: the ad blocking and Brave's other protections)
  if (site?.site) {
    const sw = h('input', { type: 'checkbox', checked: site.on });
    sw.addEventListener('change', async () => {
      const next = await api.invoke('adblock:site', tab.url, sw.checked);
      toast(t(sw.checked ? 'Đã bật bảo vệ trên {0}' : 'Đã tắt bảo vệ trên {0}', site.site), { icon: sw.checked ? 'shieldCheck' : 'shield' });
      emit('shields');
      reload(tab.id);
      paint(next);
    });
    rows.push(h('label', { class: 'site-row' }, h('span', { text: t('Bảo vệ trên {0}', site.site) }), h('span', { class: 'switch' }, sw, h('span'))));
  }
  if (!global) {
    const sw = h('input', { type: 'checkbox' });
    sw.addEventListener('change', async () => {
      await api.invoke('settings:set', { privacy: { adblock: sw.checked } });
      toast(t('Đã bật chặn quảng cáo — tải lại trang để áp dụng'), { icon: 'shield' });
      paint(await api.invoke('adblock:site', tab.url).catch(() => null));
    });
    rows.push(h('label', { class: 'site-row' }, h('span', { text: t('Chặn quảng cáo đang tắt') }), h('span', { class: 'switch' }, sw, h('span'))));
  }
  // What protects this page, one row each with its switch (for this site only; the page reloaded):
  // on (a tick, the ads' with what was blocked) or off (a dash, dimmed); all but Vượt link dimmed
  // while the site's shield is off altogether
  const parts = {};
  const item = (key, title, sub) => {
    const sw = h('input', { type: 'checkbox' });
    const box = h('span', { class: 'shield-box' });
    const row = h('label', { class: 'shield-item' }, box, h('span', { class: 'shield-text' }, h('b', { text: title }), sub ? h('span', { text: sub }) : null), h('span', { class: 'switch' }, sw, h('span')));
    sw.addEventListener('change', async () => {
      const items = await api.invoke('shields:set', tab.url, key, sw.checked).catch(() => null);
      if (!items) return void (sw.checked = !sw.checked);
      emit('shields');
      reload(tab.id);
      paint({ ...site, items });
    });
    parts[key] = { row, sw, box };
    return row;
  };
  let head = null;
  // (the switches as the site has them now)
  function paint(now) {
    if (now) site = now;
    const siteOn = site?.on !== false;
    for (const [key, { row, sw, box }] of Object.entries(parts)) {
      const on = !!site?.items?.[key]?.on;
      // (Vượt link stays as it is while the site's shield is off: main/siteshields.js)
      const live = siteOn || key === 'linkskip';
      sw.checked = on;
      sw.disabled = !live || !site?.site;
      row.classList.toggle('off', !on);
      row.classList.toggle('muted-all', !live);
      box.innerHTML = on ? (key === 'ads' ? `<b>${tab.blocked || 0}</b>` : icon('check', 14)) : '—';
    }
    const on = siteOn && !!site?.items?.ads?.on;
    if (head) {
      head.className = `pop-head-ico ${on ? 'ok' : 'bad'}`;
      head.innerHTML = icon(on ? 'shieldCheck' : 'shield', 18);
    }
  }
  let secure = false;
  try {
    secure = new URL(tab.url).protocol === 'https:';
  } catch {
    /* (no page) */
  }
  const list = h(
    'div',
    { class: 'shield-list' },
    item('ads', t('Quảng cáo và trình theo dõi đã chặn'), ''),
    item('https', t('Kết nối an toàn (HTTPS)'), secure ? '' : t('Trang này không dùng HTTPS')),
    item('fingerprint', t('Chống lấy dấu vân tay'), t('Canvas, WebGL, âm thanh và số nhân CPU bị làm nhiễu')),
    item('cookies', t('Chặn cookie bên thứ ba'), ''),
    item('params', t('Bỏ tham số theo dõi trong link'), t('fbclid, gclid… và trang chuyển hướng theo dõi')),
    item('notices', t('Ẩn bảng hỏi cookie'), ''),
    item('popups', t('Chặn tab tự nhảy'), ''),
    item('linkskip', t('Vượt link rút gọn'), '')
  );
  const settingsBtn = h('button', { class: 'btn small', text: t('Cài đặt Shields') });
  settingsBtn.addEventListener('click', () => {
    closePopover();
    createTab({ url: 'tyran://settings/#privacy' });
  });
  const body = h(
    'div',
    { class: 'site-pop shield-pop' },
    h('div', { class: 'pop-head' }, (head = h('span', { class: 'pop-head-ico' })), h('div', {}, h('b', { text: t('Chặn quảng cáo & theo dõi') }), h('div', { class: 'muted small', text: t(ENGINE_DESC[using] || ENGINE_DESC.ghostery) }))),
    ...rows,
    list,
    h('div', { class: 'shield-foot' }, h('span', { text: t('Trang hiển thị lỗi? Tắt Shields cho riêng trang này.') }), settingsBtn)
  );
  paint();
  openPopover(body, anchor, { align: 'end', focus: false });
}

// ---- VPN: Đổi vị trí (main/vpn.js, Tor)
// a country's name in the user's language ('' any)
const regionName = (cc) => (cc ? named(cc) : t('Bất kỳ'));
// what Tor is doing, in words: fetching it, connecting, connected (and from where), its error
export function vpnStatus(s) {
  if (!s) return '';
  if (s.downloading) return t('Đang tải Tor… {0}%', Math.round(s.downloading * 100));
  if (s.error && !s.running) return t('Không chạy được Tor: {0}', s.error);
  if (!s.on) return t('Đang tắt');
  if (!s.ready) return t('Đang kết nối Tor… {0}%', s.bootstrap || 0);
  if (!s.exit) return t('Đã kết nối');
  if (!s.exit.ip) return t('Đã kết nối, chưa lấy được địa chỉ');
  return `IP ${s.exit.ip}${s.exit.country ? ' · ' + regionName(s.exit.country) : ''}`;
}

export async function vpnPopover(anchor) {
  const status = h('div', { class: 'muted small', text: '…' });
  const sw = h('input', { type: 'checkbox', checked: !!S.settings.privacy.vpn });
  const pick = h('select', { class: 'select small' });
  // every site through it, or only the ones chosen; and this tab's site in or out
  const mode = h('select', { class: 'select small' }, h('option', { value: 'all', text: t('Mọi trang') }), h('option', { value: 'only', text: t('Chỉ trang đã chọn') }));
  mode.value = S.settings.privacy.vpnMode === 'only' ? 'only' : 'all';
  const tab = active();
  let site = '';
  try {
    site = /^https?:/.test(tab?.url || '') ? new URL(tab.url).hostname.replace(/^www\./, '') : '';
  } catch {
    /* (no page) */
  }
  const siteSw = h('input', { type: 'checkbox' });
  const siteRow = h('label', { class: 'site-row' }, h('span', { text: t('Đổi vị trí cho {0}', site) }), h('span', { class: 'switch' }, siteSw, h('span')));
  const listKey = () => (mode.value === 'only' ? 'vpnOnly' : 'vpnSkip');
  const paintSite = () => {
    const list = S.settings.privacy[listKey()] || [];
    const listed = list.includes(site);
    siteSw.checked = mode.value === 'only' ? listed : !listed;
    siteRow.hidden = !site;
  };
  paintSite();
  const renew = h('button', { class: 'btn small', html: `${icon('reload', 14)}<span>${t('Đổi IP')}</span>` });
  renew.hidden = true;
  const body = h(
    'div',
    { class: 'site-pop vpn-pop' },
    h('div', { class: 'pop-head' }, h('span', { class: 'pop-head-ico vpn-ico', html: icon('globe', 18) }), h('div', {}, h('b', { text: t('Đổi vị trí · Tor') }), status)),
    h('label', { class: 'site-row' }, h('span', { text: t('Đổi vị trí của TyranWeb') }), h('span', { class: 'switch' }, sw, h('span'))),
    h('div', { class: 'site-row' }, h('span', { text: t('Quốc gia') }), pick),
    h('div', { class: 'site-row' }, h('span', { text: t('Áp dụng cho') }), mode),
    siteRow,
    h('div', { class: 'vpn-extra' }, renew)
  );
  const pop = openPopover(body, anchor, { align: 'end', focus: false });
  const draw = (s) => {
    if (!body.isConnected) return off();
    status.textContent = vpnStatus(s);
    if (s && !pick.options.length) {
      for (const cc of ['', ...s.countries]) pick.append(h('option', { value: cc, text: regionName(cc) }));
      pick.value = S.settings.privacy.vpnCountry || '';
    }
    renew.hidden = !s?.ready;
    pop.reposition();
  };
  const off = api.on('vpn:changed', draw);
  api.invoke('vpn:state').then(draw, () => draw(null));
  sw.addEventListener('change', async () => {
    await api.invoke('settings:set', { privacy: { vpn: sw.checked } });
    toast(t(sw.checked ? 'Đã bật đổi vị trí' : 'Đã tắt đổi vị trí'), { icon: 'globe' });
    emit('shields');
  });
  pick.addEventListener('change', () => api.invoke('settings:set', { privacy: { vpnCountry: pick.value } }));
  mode.addEventListener('change', async () => {
    await api.invoke('settings:set', { privacy: { vpnMode: mode.value } });
    paintSite();
    if (tab) reload(tab.id);
  });
  siteSw.addEventListener('change', async () => {
    const key = listKey();
    const list = (S.settings.privacy[key] || []).filter((d) => d !== site);
    const listed = mode.value === 'only' ? siteSw.checked : !siteSw.checked;
    await api.invoke('settings:set', { privacy: { [key]: listed ? [...list, site] : list } });
    if (tab) reload(tab.id);
  });
  renew.addEventListener('click', async () => {
    renew.disabled = true;
    status.textContent = '…';
    try {
      draw(await api.invoke('vpn:action', 'renew'));
    } catch {
      toast(t('Không đổi được IP'), { icon: 'info' });
    }
    renew.disabled = false;
  });
}

// ---- Kết quả tìm kiếm ở (main/searchregion.js), from the chip on a results page
api.on('search:untranslated', (id) => {
  if (active()?.wcId === id) toast(t('Không dịch được từ khóa. Đang tìm bằng từ khóa gốc.'), { icon: 'warn' });
});

export function regionPopover(anchor) {
  const tab = active();
  const g = S.settings.general;
  const status = h('div', { class: 'muted small' });
  const option = ([value, text]) => h('option', { value, text });
  const pick = h('select', { class: 'select small', 'aria-label': t('Quốc gia') }, ...[['', t('Mặc định')], ...regionOptions()].map(option));
  pick.value = g.searchRegion || '';
  const target = h('select', { class: 'select small', 'aria-label': t('Ngôn ngữ') });
  const translate = h('input', { type: 'checkbox', checked: g.searchTranslate });
  const strict = h('input', { type: 'checkbox', checked: g.searchStrict });
  const toggle = (label, input) => h('label', { class: 'site-row' }, h('span', { text: label }), h('span', { class: 'switch' }, input, h('span')));
  const language = h('label', { class: 'site-row' }, h('span', { text: t('Ngôn ngữ') }), target);
  const body = h(
    'div',
    { class: 'site-pop region-pop' },
    h('div', { class: 'pop-head' }, h('span', { class: 'pop-head-ico region-ico', html: icon('mapPin', 18) }), h('div', {}, h('b', { text: t('Kết quả tìm kiếm ở') }), status)),
    h('label', { class: 'site-row' }, h('span', { text: t('Quốc gia') }), pick),
    toggle(t('Dịch từ khóa bằng Google Dịch'), translate), language,
    toggle(t('Chỉ hiện trang trong vùng'), strict),
    h('div', { class: 'muted small', text: t('Lọc theo tên miền quốc gia và các trang nội địa đã biết. Có thể bỏ sót một số trang.') })
  );
  function paint() {
    const cc = pick.value;
    const config = S.settings.general;
    translate.disabled = strict.disabled = !cc;
    language.hidden = !cc || !translate.checked;
    target.replaceChildren(...searchLanguages(cc).map(option));
    target.value = config.searchLanguages?.[cc] || '';
    status.textContent = !cc ? t('Mặc định') : translate.checked ? t('Dịch sang {0}', langName(targetLanguage(cc, config.searchLanguages))) : t('Tìm bằng từ khóa gốc');
  }
  paint();
  const pop = openPopover(body, anchor, { align: 'end', focus: false });
  let change = 0;
  async function apply(patch) {
    const id = ++change;
    await api.invoke('settings:set', { general: patch });
    if (id !== change) return;
    paint();
    pop.reposition();
    if (!tab?.url) return;
    const before = tab.url;
    const url = await api.invoke('search:regionUrl', before, tab.wcId);
    if (id === change && tab.url === before) navigate(tab.id, url);
  }
  pick.onchange = () => apply({ searchRegion: pick.value });
  translate.onchange = () => apply({ searchTranslate: translate.checked });
  strict.onchange = () => apply({ searchStrict: strict.checked });
  target.onchange = () => apply({ searchLanguages: { [pick.value]: target.value } });
}
