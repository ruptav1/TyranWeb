// Lịch, the sidebar's panel (on the rail while Settings → Lịch is on): the month, its days marked with
// their events' colours; the day picked and the next two weeks below. The user's own events are written
// here (a day, a time or the whole day, a repeat, a colour, a note); the calendars subscribed to and
// AniList's episodes come from main/calendar.js, which keeps them all.
import { api, h, on, esc } from './util.js';
import { S } from './state.js';
import { createTab } from './tabs.js';
import { openMenu, toast } from './menus.js';
import { icon } from 'tyran://shared/icons.js';
import { t, LOCALE } from 'tyran://shared/i18n.js';

const DAY = 864e5;
const COLORS = ['#e86aa6', '#4c8bf5', '#2da44e', '#d6a312', '#9b6cf0', '#f0883e', '#1fb6c9', '#e5534b'];
const pad = (n) => String(n).padStart(2, '0');
const dayKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const midnight = (ms) => {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d;
};
const hm = (ms) => new Date(ms).toLocaleTimeString(LOCALE, { hour: '2-digit', minute: '2-digit' });

let view = null; // { y, m } the month shown
let picked = null; // the day picked (its midnight)

// the days of an occurrence (all-day ones end at the midnight after them)
function daysOf(o) {
  const out = [];
  const last = o.allDay ? o.end - 1 : Math.max(o.start, o.end - 1);
  for (let d = midnight(o.start); d.getTime() <= last && out.length < 62; d.setDate(d.getDate() + 1)) out.push(dayKey(d));
  return out.length ? out : [dayKey(new Date(o.start))];
}

function when(o) {
  if (o.allDay) return t('Cả ngày');
  return o.end > o.start ? `${hm(o.start)} – ${hm(o.end)}` : hm(o.start);
}

export function calendarPanel(body, head) {
  const today = midnight(Date.now());
  picked ||= today;
  view ||= { y: picked.getFullYear(), m: picked.getMonth() };
  head.append(
    h('button', { class: 'icon-btn', title: t('Hôm nay'), html: icon('clock', 15), onclick: () => ((picked = midnight(Date.now())), (view = { y: picked.getFullYear(), m: picked.getMonth() }), load()) }),
    h('button', { class: 'icon-btn', title: t('Thêm sự kiện'), html: icon('plus', 15), onclick: () => edit(null) }),
    h('button', { class: 'icon-btn', title: t('Cài đặt lịch'), html: icon('sliders', 15), onclick: () => createTab({ url: 'tyran://settings/#calendar' }) })
  );
  const wrap = h('div', { class: 'cal' });
  body.append(wrap);
  let items = [];
  let ownEvents = [];

  async function load() {
    if (!wrap.isConnected && wrap.dataset.shown) return void off();
    const first = new Date(view.y, view.m, 1);
    const ws = Number(S.settings.calendar?.weekStart ?? 1);
    const gridStart = new Date(first);
    gridStart.setDate(1 - ((first.getDay() - ws + 7) % 7));
    const gridEnd = new Date(gridStart);
    gridEnd.setDate(gridEnd.getDate() + 42);
    const to = Math.max(gridEnd.getTime(), picked.getTime() + 15 * DAY);
    const from = Math.min(gridStart.getTime(), picked.getTime());
    const [list, st] = await Promise.all([api.invoke('calendar:range', from, to).catch(() => []), api.invoke('calendar:state').catch(() => null)]);
    items = Array.isArray(list) ? list : [];
    ownEvents = st?.events || [];
    wrap.dataset.shown = '1';
    paint(gridStart);
  }

  function paint(gridStart) {
    const ws = Number(S.settings.calendar?.weekStart ?? 1);
    const byDay = new Map();
    for (const o of items) for (const k of daysOf(o)) (byDay.get(k) || byDay.set(k, []).get(k)).push(o);
    const month = new Intl.DateTimeFormat(LOCALE, { month: 'long', year: 'numeric' }).format(new Date(view.y, view.m, 1));
    const wd = new Intl.DateTimeFormat(LOCALE, { weekday: 'narrow' });
    const nav = h(
      'div',
      { class: 'cal-nav' },
      h('button', { class: 'icon-btn', title: t('Tháng trước'), html: icon('chevronLeft', 16), onclick: () => step(-1) }),
      h('b', { class: 'cal-month', text: month }),
      h('button', { class: 'icon-btn', title: t('Tháng sau'), html: icon('chevronRight', 16), onclick: () => step(1) })
    );
    const grid = h('div', { class: 'cal-grid' });
    for (let i = 0; i < 7; i++) grid.append(h('span', { class: 'cal-wd', text: wd.format(new Date(2024, 0, 7 + ((ws + i) % 7))) }));
    const todayKey = dayKey(new Date());
    const pickedKey = dayKey(picked);
    for (let i = 0; i < 42; i++) {
      const d = new Date(gridStart);
      d.setDate(gridStart.getDate() + i);
      const k = dayKey(d);
      const evs = byDay.get(k) || [];
      const cell = h('button', { class: 'cal-day' + (d.getMonth() !== view.m ? ' out' : '') + (k === todayKey ? ' today' : '') + (k === pickedKey ? ' on' : ''), title: evs.map((o) => `${when(o)}  ${o.title}`).join('\n') });
      cell.innerHTML = `<span class="cal-num">${d.getDate()}</span><span class="cal-dots">${[...new Set(evs.map((o) => o.color))].slice(0, 3).map((c) => `<i style="background:${esc(c)}"></i>`).join('')}</span>`;
      cell.addEventListener('click', () => {
        picked = midnight(d.getTime());
        if (d.getMonth() !== view.m) view = { y: d.getFullYear(), m: d.getMonth() };
        load();
      });
      cell.addEventListener('dblclick', () => edit(null, k));
      grid.append(cell);
    }
    const dayTitle = new Intl.DateTimeFormat(LOCALE, { weekday: 'long', day: 'numeric', month: 'long' }).format(picked);
    const dayList = (byDay.get(pickedKey) || []).map(row);
    const soonList = [];
    let lastDay = '';
    for (const o of items) {
      if (o.start < picked.getTime() + DAY || o.start >= picked.getTime() + 15 * DAY) continue;
      const k = dayKey(new Date(o.start));
      if (k !== lastDay) {
        lastDay = k;
        soonList.push(h('div', { class: 'cal-sub', text: new Intl.DateTimeFormat(LOCALE, { weekday: 'short', day: 'numeric', month: 'short' }).format(new Date(o.start)) }));
      }
      soonList.push(row(o));
      if (soonList.length > 40) break;
    }
    wrap.replaceChildren(
      nav,
      grid,
      h('div', { class: 'cal-head' }, h('b', { text: dayTitle }), h('button', { class: 'icon-btn', title: t('Thêm sự kiện'), html: icon('plus', 14), onclick: () => edit(null, pickedKey) })),
      ...(dayList.length ? dayList : [h('div', { class: 'cal-none', text: t('Không có sự kiện') })]),
      ...(soonList.length ? [h('div', { class: 'cal-head' }, h('b', { text: t('Sắp tới') })), ...soonList] : [])
    );
  }

  function row(o) {
    const r = h('div', { class: 'panel-item cal-item', title: [o.title, o.place, o.note, o.srcName].filter(Boolean).join('\n') });
    r.innerHTML = `<i class="cal-bar" style="background:${esc(o.color)}"></i><span class="pi-text"><span class="pi-title">${esc(o.title)}</span><span class="pi-sub">${esc([when(o), o.src === 'own' ? '' : o.srcName].filter(Boolean).join(' · '))}</span></span>`;
    if (o.src === 'own') {
      r.addEventListener('click', () => edit(ownEvents.find((e) => e.id === o.eventId)));
      r.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        openMenu(
          [
            { label: t('Sửa…'), icon: 'edit', run: () => edit(ownEvents.find((x) => x.id === o.eventId)) },
            { label: t('Xóa'), icon: 'trash', run: () => api.invoke('calendar:delete', o.eventId) },
          ],
          { x: e.clientX, y: e.clientY }
        );
      });
    } else if (o.link) r.addEventListener('click', () => createTab({ url: o.link }));
    return r;
  }

  function step(d) {
    const m = view.m + d;
    view = { y: view.y + Math.floor(m / 12), m: ((m % 12) + 12) % 12 };
    load();
  }

  // a new event (on a day), or one of the user's changed
  function edit(ev, day) {
    const e = ev || { title: '', date: day || dayKey(picked), time: '', end: '', days: 1, repeat: 'none', color: COLORS[0], note: '' };
    const title = h('input', { class: 'input', value: e.title, placeholder: t('Tên sự kiện'), maxlength: '300' });
    const date = h('input', { class: 'input', type: 'date', value: e.date });
    const allDay = h('input', { type: 'checkbox' });
    allDay.checked = !e.time;
    const from = h('input', { class: 'input', type: 'time', value: e.time || '09:00' });
    const to = h('input', { class: 'input', type: 'time', value: e.end || '' });
    const days = h('input', { class: 'input', type: 'number', min: '1', max: '60', value: String(e.days || 1) });
    const repeat = h('select', { class: 'input' }, ...[['none', t('Không lặp lại')], ['daily', t('Hằng ngày')], ['weekly', t('Hằng tuần')], ['monthly', t('Hằng tháng')], ['yearly', t('Hằng năm')]].map(([v, l]) => h('option', { value: v, text: l })));
    repeat.value = e.repeat || 'none';
    let color = e.color || COLORS[0];
    const swatches = h('div', { class: 'cal-colors' });
    for (const c of COLORS) {
      const b = h('button', { class: 'cal-color' + (c === color ? ' on' : ''), style: { background: c }, title: c });
      b.addEventListener('click', () => {
        color = c;
        for (const x of swatches.children) x.classList.toggle('on', x === b);
      });
      swatches.append(b);
    }
    const note = h('textarea', { class: 'input cal-note', placeholder: t('Ghi chú'), maxlength: '2000' });
    note.value = e.note || '';
    const times = h('div', { class: 'cal-field' }, h('span', { text: t('Giờ') }), h('div', { class: 'cal-pair' }, from, h('span', { text: '–' }), to));
    const span = h('div', { class: 'cal-field' }, h('span', { text: t('Số ngày') }), days);
    const sync = () => {
      times.hidden = allDay.checked;
      span.hidden = !allDay.checked;
    };
    allDay.addEventListener('change', sync);
    sync();
    const doSave = async () => {
      const out = { id: ev?.id, title: title.value, date: date.value, time: allDay.checked ? '' : from.value, end: allDay.checked ? '' : to.value, days: Number(days.value) || 1, repeat: repeat.value, color, note: note.value };
      if (!out.date) return void date.focus();
      try {
        await api.invoke('calendar:save', out);
        picked = midnight(new Date(`${out.date}T00:00`).getTime());
        view = { y: picked.getFullYear(), m: picked.getMonth() };
        load();
      } catch {
        toast(t('Không lưu được sự kiện'), { icon: 'warn' });
      }
    };
    title.addEventListener('keydown', (k) => k.key === 'Enter' && doSave());
    wrap.replaceChildren(
      h(
        'div',
        { class: 'cal-form' },
        h('b', { class: 'cal-form-title', text: ev ? t('Sửa sự kiện') : t('Sự kiện mới') }),
        title,
        h('div', { class: 'cal-field' }, h('span', { text: t('Ngày') }), date),
        h('label', { class: 'cal-check' }, allDay, h('span', { text: t('Cả ngày') })),
        times,
        span,
        h('div', { class: 'cal-field' }, h('span', { text: t('Lặp lại') }), repeat),
        h('div', { class: 'cal-field' }, h('span', { text: t('Màu') }), swatches),
        note,
        h(
          'div',
          { class: 'cal-actions' },
          ev ? h('button', { class: 'btn small ghost', html: t('{0} Xóa', icon('trash', 14)), onclick: async () => (await api.invoke('calendar:delete', ev.id), load()) }) : h('span'),
          h('span', { class: 'cal-gap' }),
          h('button', { class: 'btn small', text: t('Hủy'), onclick: () => load() }),
          h('button', { class: 'btn small primary', text: t('Lưu'), onclick: doSave })
        )
      )
    );
    requestAnimationFrame(() => title.focus());
  }

  const offChange = api.on('calendar:changed', () => wrap.querySelector('.cal-form') || load());
  const offSettings = on('settings', () => wrap.querySelector('.cal-form') || load());
  const off = () => {
    offChange?.();
    offSettings();
  };
  load();
}
