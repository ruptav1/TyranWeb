// Lịch's card on the new tab page, "Sắp tới" (Settings → Lịch → its switches, both off until switched
// on): the next week's events (main/calendar.js), today's first, each with its day and time. Pressed,
// an anime episode opens its AniList page.
import { api, esc } from 'tyran://shared/page.js';
import { t } from 'tyran://shared/i18n.js';

let ctx = null;
let timer = null;
let off = null;
let watching = null;

// (in the corner, under the weather card while it is shown there too)
function stack() {
  const { box } = ctx;
  const w = document.getElementById('weather');
  if (!w || w.hidden || w.classList.contains('placed')) return void box.style.removeProperty('--cal-top');
  box.style.setProperty('--cal-top', `${Math.round(w.offsetTop + w.offsetHeight + 12)}px`);
}
function watchWeather() {
  const w = document.getElementById('weather');
  if (watching || !w) return;
  watching = new ResizeObserver(stack);
  watching.observe(w);
  new MutationObserver(stack).observe(w, { attributes: true, attributeFilter: ['hidden', 'class'] });
}

export function calendarCard(box, s, opts) {
  ctx = { box, ...opts };
  const c = s.calendar || {};
  if (!c.on || !c.newtab) {
    box.hidden = true;
    clearInterval(timer);
    timer = null;
    off?.();
    off = null;
    return;
  }
  watchWeather();
  if (timer) return void load();
  load();
  timer = setInterval(load, 60e3);
  try {
    off = api.on('calendar:changed', load);
  } catch {
    off = null;
  }
}

const sameDay = (a, b) => new Date(a).toDateString() === new Date(b).toDateString();

async function load() {
  const { box, locale, openUrl } = ctx;
  let list = [];
  try {
    list = await api.invoke('calendar:upcoming');
  } catch {
    list = [];
  }
  const now = Date.now();
  const time = (ms) => new Date(ms).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
  const day = (ms) => (sameDay(ms, now) ? t('Hôm nay') : sameDay(ms, now + 864e5) ? t('Ngày mai') : new Date(ms).toLocaleDateString(locale, { weekday: 'short', day: 'numeric', month: 'numeric' }));
  box.innerHTML = `<div class="up-title">${esc(t('Sắp tới'))}</div>${
    list.length
      ? `<ul class="up-list">${list
          .map(
            (o, i) =>
              `<li class="up-item${o.link ? ' link' : ''}" data-i="${i}"><i class="up-bar" style="background:${esc(o.color || '#e86aa6')}"></i><span class="up-text"><span class="up-name">${esc(o.title)}</span><span class="up-when">${esc(
                [day(o.start), o.allDay ? t('Cả ngày') : time(o.start)].join(' · ')
              )}</span></span></li>`
          )
          .join('')}</ul>`
      : `<div class="up-none">${esc(t('Không có sự kiện'))}</div>`
  }`;
  for (const li of box.querySelectorAll('.up-item.link')) li.addEventListener('click', () => openUrl(list[Number(li.dataset.i)].link));
  box.hidden = false;
  stack();
}
