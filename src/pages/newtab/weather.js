// Thời tiết on the new tab page (Settings → Trang tab mới → Thời tiết, off until switched on): the
// place picked, today's temperature and the next days (main/weather.js, Open-Meteo). Each day's
// sky behind the card: clear, a starry night, clouds, rain, a storm, snow, fog; a day pressed below
// glides the highlight to it, the words change in place and the sky fades into the day's.
import { api, esc } from 'tyran://shared/page.js';
import { t } from 'tyran://shared/i18n.js';

const DAYS_SHOWN = 5;
const REFRESH = 30 * 60 * 1000;

// a WMO weather code (as Open-Meteo gives it): its sky and its words
function kindOf(code, day = true) {
  if (code <= 1) return day ? 'clear' : 'night';
  if (code === 2) return day ? 'partly' : 'night';
  if (code === 3) return 'cloudy';
  if (code === 45 || code === 48) return 'fog';
  if (code >= 95) return 'storm';
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return 'snow';
  if ((code >= 51 && code <= 67) || (code >= 80 && code <= 82)) return 'rain';
  return 'cloudy';
}
function words(code, day = true) {
  if (code === 0) return day ? t('Nắng') : t('Trời quang');
  if (code === 1) return t('Ít mây');
  if (code === 2) return t('Có mây');
  if (code === 3) return t('Nhiều mây');
  if (code === 45 || code === 48) return t('Sương mù');
  if (code >= 51 && code <= 57) return t('Mưa phùn');
  if (code === 65 || code === 67 || code === 82) return t('Mưa to');
  if (code >= 80 && code <= 82) return t('Mưa rào');
  if (code >= 61 && code <= 67) return t('Mưa');
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return t('Tuyết');
  if (code >= 95) return t('Dông');
  return t('Nhiều mây');
}

// ---- icons (24 × 24): coloured for the big one, plain (currentColor) for the days
const CLOUD = 'M7 18.5h9.5a4 4 0 0 0 .6-7.95A5.5 5.5 0 0 0 6.5 9.6 4.5 4.5 0 0 0 7 18.5Z';
const SUN_RAYS = [0, 45, 90, 135, 180, 225, 270, 315].map((a) => `<line x1="12" y1="2.6" x2="12" y2="4.6" transform="rotate(${a} 12 12)"/>`).join('');
function svgIcon(kind, color) {
  const c = (k, plain) => (color ? k : plain);
  const sun = (cx = 12, cy = 12, r = 4.2) => `<g stroke="${c('#ffd34d', 'currentColor')}" fill="${c('#ffd34d', 'none')}"><circle cx="${cx}" cy="${cy}" r="${r}"/><g fill="none" transform="translate(${cx - 12} ${cy - 12})">${SUN_RAYS}</g></g>`;
  const cloud = (fill) => `<path d="${CLOUD}" stroke="${c('rgba(255,255,255,0.95)', 'currentColor')}" fill="${c(fill, 'none')}"/>`;
  const drops = (n = 3) => Array.from({ length: n }, (_, i) => `<line x1="${8.5 + i * 3.5}" y1="20.2" x2="${7.6 + i * 3.5}" y2="22.6" stroke="${c('#8fd0ff', 'currentColor')}"/>`).join('');
  let body;
  switch (kind) {
    case 'clear':
      body = sun();
      break;
    case 'night':
      body = `<path d="M15.5 3.5a8.5 8.5 0 1 0 5 13.6 7 7 0 0 1-5-13.6Z" stroke="${c('#ffe9a8', 'currentColor')}" fill="${c('#ffe9a8', 'none')}"/>`;
      break;
    case 'partly':
      body = `<g transform="translate(-3.5 -3.2) scale(0.78)">${sun()}</g><g transform="translate(2 1.5) scale(0.85)">${cloud('rgba(255,255,255,0.92)')}</g>`;
      break;
    case 'rain':
      body = `<g transform="translate(0 -2.5)">${cloud('rgba(235,242,250,0.9)')}</g>${drops()}`;
      break;
    case 'storm':
      body = `<g transform="translate(0 -2.5)">${cloud('rgba(200,206,226,0.9)')}</g><path d="M12.6 15.5 10 19.6h3l-1.6 3.6" stroke="${c('#ffd34d', 'currentColor')}" fill="none"/>`;
      break;
    case 'snow':
      body = `<g transform="translate(0 -2.5)">${cloud('rgba(255,255,255,0.95)')}</g>${[8.5, 12, 15.5].map((x) => `<circle cx="${x}" cy="21.4" r="0.9" fill="${c('#fff', 'currentColor')}" stroke="none"/>`).join('')}`;
      break;
    case 'fog':
      body = `<g transform="translate(0 -3)">${cloud('rgba(255,255,255,0.85)')}</g><path d="M4 19.5h16M6.5 22.3h11" stroke="${c('rgba(255,255,255,0.9)', 'currentColor')}"/>`;
      break;
    default:
      body = cloud('rgba(255,255,255,0.92)');
  }
  return `<svg viewBox="0 0 24 24" fill="none" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
}

// ---- the skies behind the card, one layer each, the day's shown
function skies() {
  const rain = (n, cls = '') => Array.from({ length: n }, (_, i) => `<i class="drop${cls}" style="left:${((i * 37) % 100).toFixed(0)}%;animation-delay:${((i * 0.137) % 1).toFixed(2)}s;animation-duration:${(0.55 + ((i * 7) % 5) * 0.08).toFixed(2)}s"></i>`).join('');
  const flakes = (n) => Array.from({ length: n }, (_, i) => `<i class="flake" style="left:${((i * 29) % 100).toFixed(0)}%;animation-delay:${((i * 0.61) % 6).toFixed(2)}s;animation-duration:${(5 + ((i * 3) % 4)).toFixed(1)}s"></i>`).join('');
  const stars = (n) => Array.from({ length: n }, (_, i) => `<i class="star" style="left:${((i * 41) % 97).toFixed(0)}%;top:${((i * 23) % 60).toFixed(0)}%;animation-delay:${((i * 0.43) % 3).toFixed(2)}s"></i>`).join('');
  return `
    <div class="wx-sky" data-kind="clear"><span class="blob glow"></span><span class="blob cool"></span></div>
    <div class="wx-sky" data-kind="partly"><span class="blob glow"></span><span class="blob cloud c1"></span><span class="blob cloud c2"></span></div>
    <div class="wx-sky" data-kind="night"><span class="blob moonglow"></span>${stars(16)}</div>
    <div class="wx-sky" data-kind="cloudy"><span class="blob cloud c1"></span><span class="blob cloud c2"></span><span class="blob cloud c3"></span></div>
    <div class="wx-sky" data-kind="rain"><span class="blob mist"></span>${rain(16)}</div>
    <div class="wx-sky" data-kind="storm"><span class="blob dark"></span>${rain(22, ' hard')}<span class="flash"></span></div>
    <div class="wx-sky" data-kind="snow"><span class="blob mist"></span>${flakes(18)}</div>
    <div class="wx-sky" data-kind="fog"><span class="blob haze h1"></span><span class="blob haze h2"></span></div>`;
}

// ---- the card
let shown = ''; // (what it was drawn for: the place, the unit)
let data = null;
let pick = 0;
let timer = null;
let ctx = null;

const dateOf = (s) => {
  const [y, m, d] = String(s).split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
};

export function weatherCard(box, s, opts) {
  ctx = { box, ...opts };
  const n = s.newtab || {};
  const place = n.weatherPlace;
  if (!n.weather || !place) {
    box.hidden = true;
    shown = '';
    clearInterval(timer);
    timer = null;
    return;
  }
  const key = JSON.stringify([place.lat, place.lon, n.weatherUnit]);
  if (key === shown) return;
  shown = key;
  pick = 0;
  load();
  clearInterval(timer);
  timer = setInterval(load, REFRESH);
}

async function load() {
  const { box } = ctx;
  const mine = shown;
  let f = null;
  try {
    f = await api.invoke('weather:forecast');
  } catch {
    f = null;
  }
  if (mine !== shown) return;
  if (!f?.days?.length) {
    box.hidden = !data; // (kept as it was when a later refresh fails)
    return;
  }
  data = f;
  build();
}

function build() {
  const { box, locale } = ctx;
  const days = data.days.slice(0, DAYS_SHOWN);
  pick = Math.min(pick, days.length - 1);
  const short = new Intl.DateTimeFormat(locale, { weekday: 'short' });
  box.innerHTML = `
    <div class="wx-bg" aria-hidden="true">${skies()}</div>
    <div class="wx-body">
      <div class="wx-place" title="${esc([data.place.name, data.place.admin !== data.place.name && data.place.admin, data.place.country].filter(Boolean).join(', '))}">${esc(data.place.name)}</div>
      <div class="wx-day"><span class="morph" data-f="day"></span></div>
      <div class="wx-hero"><span class="wx-temp"><span class="morph" data-f="temp"></span></span><span class="wx-ico" data-f="ico"></span></div>
      <div class="wx-cond"><span class="morph" data-f="cond"></span></div>
      <div class="wx-hl"><span class="morph" data-f="hl"></span></div>
    </div>
    <div class="wx-days" role="tablist"><span class="wx-pill" aria-hidden="true"></span>${days
      .map((d, i) => `<button type="button" role="tab" data-i="${i}" title="${esc(words(d.code))}"><span class="wd-ico">${svgIcon(kindOf(d.code), false)}</span><span class="wd-name">${esc(short.format(dateOf(d.date)))}</span></button>`)
      .join('')}</div>
    <a class="wx-src" href="https://open-meteo.com/">Open-Meteo</a>`;
  box.querySelector('.wx-days').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-i]');
    if (b && Number(b.dataset.i) !== pick) select(Number(b.dataset.i), true);
  });
  box.querySelector('.wx-src').addEventListener('click', (e) => {
    e.preventDefault();
    ctx.openUrl('https://open-meteo.com/', true);
  });
  box.hidden = false;
  select(pick, false);
}

// a day shown: its name, temperature (now, for today; its highest after), sky and words
function select(i, animate) {
  const { box, locale } = ctx;
  pick = i;
  const d = data.days[i];
  const today = i === 0;
  const day = today ? data.now.day : true;
  const code = today ? data.now.code : d.code;
  const kind = kindOf(code, day);
  const unit = data.unit === 'f' ? '°F' : '°';
  const long = new Intl.DateTimeFormat(locale, { weekday: 'long' }).format(dateOf(d.date));
  const vals = {
    day: today ? t('Hôm nay · {0}', long) : long,
    temp: `${today ? data.now.temp : d.max}${unit}`,
    cond: words(code, day),
    hl: t('Cao {0} · Thấp {1}', `${d.max}°`, `${d.min}°`),
  };
  for (const [k, v] of Object.entries(vals)) {
    const el = box.querySelector(`.morph[data-f="${k}"]`);
    if (el.textContent === v) continue;
    el.textContent = v;
    if (animate) el.animate([{ opacity: 0, transform: 'translateY(7px)', filter: 'blur(5px)' }, { opacity: 1, transform: 'none', filter: 'blur(0)' }], { duration: 380, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' });
  }
  const ico = box.querySelector('[data-f="ico"]');
  const icoKind = today ? kind : kindOf(d.code);
  if (ico.dataset.kind !== icoKind) {
    ico.dataset.kind = icoKind;
    ico.innerHTML = svgIcon(icoKind, true);
    if (animate) ico.animate([{ opacity: 0, transform: 'scale(0.6) rotate(-20deg)' }, { opacity: 1, transform: 'none' }], { duration: 480, easing: 'cubic-bezier(0.34, 1.56, 0.64, 1)' });
  }
  box.dataset.kind = kind;
  box.querySelectorAll('.wx-sky').forEach((sky) => sky.classList.toggle('on', sky.dataset.kind === kind));
  const btns = [...box.querySelectorAll('.wx-days button')];
  btns.forEach((b, k) => b.setAttribute('aria-selected', String(k === i)));
  const b = btns[i];
  const pill = box.querySelector('.wx-pill');
  pill.style.transition = animate ? '' : 'none';
  pill.style.width = `${b.offsetWidth}px`;
  pill.style.transform = `translateX(${b.offsetLeft}px)`;
  if (!animate) requestAnimationFrame(() => (pill.style.transition = ''));
}

// (the page's size changed: the highlight stays on its day)
addEventListener('resize', () => data && ctx && !ctx.box.hidden && select(pick, false));
