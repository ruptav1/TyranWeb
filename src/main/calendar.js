'use strict';
// Lịch (Settings → Lịch; off until switched on: settings.calendar.on). Three kinds of events, kept in the
// profile's own calendar.json, sealed with its key as its history is (data.js):
//  - the user's own (sidebar → Lịch): a day, a time or the whole day, repeated every day, week, month or
//    year, a colour, a note;
//  - calendars subscribed to by address (.ics: Google Calendar's "secret address in iCal format",
//    a school's or a team's), read with Mozilla's ical.js (github.com/kewisch/ical.js, MPL-2.0),
//    repeats and their exceptions included; fetched again every hour, the last copy kept for when
//    they cannot be;
//  - the next episodes of the anime on an AniList user's "Watching" and "Planning" lists (public lists,
//    no sign-in: graphql.anilist.co), every 3 hours.
// A reminder (calendar.remind minutes before; 0 none) is Windows' notification, while TyranWeb runs;
// pressing it opens the sidebar's Lịch. The UI asks for the events of a span (the month shown, the days
// ahead); the new tab page's "Sắp tới" card for the next week's.
const { net, Notification, BrowserWindow, webContents } = require('electron');
const path = require('path');
const ICAL = require('ical.js');
const data = require('./data');
const { t } = require('./i18n');

const DAY = 864e5;
const SUB_EVERY = 3600e3;
const ANIME_EVERY = 3 * 3600e3;
const MAX_ICS = 6 * 1024 * 1024;
const COLORS = ['#e86aa6', '#4c8bf5', '#2da44e', '#d6a312', '#9b6cf0', '#f0883e', '#1fb6c9', '#e5534b'];
const ICON = path.join(__dirname, '..', '..', 'assets', 'icon', 'icon.png');

const cfg = () => data.settings.data.calendar || {};
const st = () => data.calendarStore.data;
const save = () => data.calendarStore.save();
const uid = (p) => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const str = (v, n) => String(v ?? '').slice(0, n);

// the UI's windows and TyranWeb's pages (the new tab page's card, Settings): something changed
function changed() {
  for (const wc of webContents.getAllWebContents()) if (!wc.isDestroyed() && wc.getURL().startsWith('tyran://')) wc.send('calendar:changed');
}

// ---------------------------------------------------------------- the user's own events
// { id, title, date: 'YYYY-MM-DD', time: 'HH:MM' ('' the whole day), end: 'HH:MM', days (the whole days
//   it takes), repeat: none | daily | weekly | monthly | yearly, color, note }
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;
const REPEATS = ['none', 'daily', 'weekly', 'monthly', 'yearly'];
function cleanEvent(e) {
  if (!e || !DATE.test(e.date || '')) return null;
  const time = TIME.test(e.time || '') ? e.time : '';
  return {
    id: str(e.id, 40) || uid('e'),
    title: str(e.title, 300).trim() || t('Sự kiện'),
    date: e.date,
    time,
    end: time && TIME.test(e.end || '') ? e.end : '',
    days: time ? 1 : Math.min(60, Math.max(1, Number(e.days) || 1)),
    repeat: REPEATS.includes(e.repeat) ? e.repeat : 'none',
    color: /^#[0-9a-f]{6}$/i.test(e.color || '') ? e.color : COLORS[0],
    note: str(e.note, 2000),
  };
}
const startOf = (e) => {
  const [, y, m, d] = DATE.exec(e.date);
  const [, hh, mm] = TIME.exec(e.time) || [0, 0, 0];
  return new Date(+y, +m - 1, +d, +hh, +mm);
};
function lengthOf(e, start) {
  if (!e.time) return e.days * DAY;
  if (!e.end) return 0;
  const [, hh, mm] = TIME.exec(e.end);
  const end = new Date(start);
  end.setHours(+hh, +mm, 0, 0);
  const ms = end - start;
  return ms > 0 ? ms : ms < 0 ? ms + DAY : 0; // (past midnight: the next day)
}
// the times it happens in [from, to)
function ownIn(e, from, to) {
  const first = startOf(e);
  const len = lengthOf(e, first);
  const out = [];
  const add = (s) => s.getTime() + len > from && s.getTime() < to && out.push({ start: s.getTime(), end: s.getTime() + len });
  if (e.repeat === 'none') return add(first), out;
  const day = first.getDate();
  for (let i = 0, n = 0, s = new Date(first); n < 4000 && s.getTime() < to; i++, n++) {
    // (monthly and yearly by the date: a month without that day is skipped)
    if ((e.repeat !== 'monthly' && e.repeat !== 'yearly') || s.getDate() === day) add(s);
    s = new Date(first);
    if (e.repeat === 'daily') s.setDate(day + i + 1);
    else if (e.repeat === 'weekly') s.setDate(day + 7 * (i + 1));
    else if (e.repeat === 'monthly') s.setMonth(first.getMonth() + i + 1);
    else s.setFullYear(first.getFullYear() + i + 1);
    // (a daily one started long ago: straight to the span)
    if (e.repeat === 'daily' && s.getTime() + len < from) {
      const skip = Math.floor((from - s.getTime() - len) / DAY);
      if (skip > 1) i += skip - 1;
    }
  }
  return out;
}

function saveEvent(e) {
  const ev = cleanEvent(e);
  if (!ev) throw new Error('bad event');
  const list = st().events || (st().events = []);
  const i = list.findIndex((x) => x.id === ev.id);
  if (i >= 0) list[i] = ev;
  else list.push(ev);
  save();
  changed();
  return ev;
}
function deleteEvent(id) {
  st().events = (st().events || []).filter((x) => x.id !== id);
  save();
  changed();
  return true;
}

// ---------------------------------------------------------------- calendars subscribed to (.ics)
// { id, url, name, color, on, at (fetched), error, text (its last copy) }
const parsed = new Map(); // sub id -> { at, events: [ICAL.Event] }
function icsUrl(u) {
  u = String(u || '').trim().replace(/^webcals?:\/\//i, 'https://');
  try {
    const x = new URL(u);
    return /^https?:$/.test(x.protocol) ? x.href : '';
  } catch {
    return '';
  }
}
function parseIcs(text) {
  const comp = new ICAL.Component(ICAL.parse(text));
  for (const tz of comp.getAllSubcomponents('vtimezone')) {
    try {
      ICAL.TimezoneService.register(new ICAL.Timezone(tz));
    } catch {
      /* a zone it cannot read: its times as they are */
    }
  }
  const masters = new Map();
  const exceptions = [];
  const plain = [];
  for (const v of comp.getAllSubcomponents('vevent')) {
    if (String(v.getFirstPropertyValue('status') || '').toUpperCase() === 'CANCELLED') continue;
    const ev = new ICAL.Event(v);
    if (ev.isRecurrenceException()) exceptions.push(ev);
    else if (ev.uid && ev.isRecurring()) masters.set(ev.uid, ev);
    else plain.push(ev);
  }
  for (const ex of exceptions) masters.get(ex.uid)?.relateException(ex);
  return { calName: String(comp.getFirstPropertyValue('x-wr-calname') || ''), events: [...plain, ...masters.values()] };
}
async function fetchIcs(url) {
  const res = await net.fetch(url, { cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(25e3) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > MAX_ICS) throw new Error('too big');
  const text = buf.toString('utf8');
  if (!/BEGIN:VCALENDAR/i.test(text.slice(0, 2000))) throw new Error('not a calendar');
  return text;
}
function subEvents(s) {
  const p = parsed.get(s.id);
  if (p && p.at === s.at) return p.events;
  let events = [];
  try {
    if (s.text) events = parseIcs(s.text).events;
  } catch {
    events = [];
  }
  parsed.set(s.id, { at: s.at, events });
  return events;
}
const toMs = (time) => time.toJSDate().getTime();
function subIn(s, from, to) {
  const out = [];
  const rangeEnd = ICAL.Time.fromJSDate(new Date(to + DAY), true);
  for (const ev of subEvents(s)) {
    try {
      const allDay = !!ev.startDate?.isDate;
      const base = { src: 'sub', srcId: s.id, srcName: s.name, color: s.color, title: str(ev.summary, 300) || t('Sự kiện'), note: str(ev.description, 1000), place: str(ev.location, 300), allDay };
      if (!ev.isRecurring()) {
        const a = toMs(ev.startDate);
        const b = ev.endDate ? toMs(ev.endDate) : a;
        if (b > from && a < to) out.push({ ...base, id: `${s.id}|${ev.uid}|${a}`, start: a, end: Math.max(a, b) });
        continue;
      }
      const it = ev.iterator();
      for (let i = 0, next; i < 20000 && (next = it.next()); i++) {
        if (next.compare(rangeEnd) >= 0) break;
        const d = ev.getOccurrenceDetails(next);
        const a = toMs(d.startDate);
        const b = d.endDate ? toMs(d.endDate) : a;
        if (a >= to) break;
        if (b <= from) continue;
        const item = d.item || ev;
        out.push({ ...base, title: str(item.summary, 300) || base.title, note: str(item.description, 1000), place: str(item.location, 300), allDay: !!d.startDate.isDate, id: `${s.id}|${ev.uid}|${a}`, start: a, end: Math.max(a, b) });
      }
    } catch {
      /* an event it cannot read */
    }
  }
  return out;
}

async function refreshSub(s) {
  try {
    const text = await fetchIcs(s.url);
    parseIcs(text); // (it must read)
    s.text = text;
    s.at = Date.now();
    s.error = '';
  } catch (err) {
    s.error = str(err?.message || err, 200);
    s.tried = Date.now();
  }
}
async function addSub(url, name) {
  url = icsUrl(url);
  if (!url) throw new Error(t('Địa chỉ lịch không hợp lệ'));
  const subs = st().subs || (st().subs = []);
  if (subs.some((s) => s.url === url)) throw new Error(t('Lịch này đã có'));
  let text;
  try {
    text = await fetchIcs(url);
  } catch {
    throw new Error(t('Không đọc được lịch này'));
  }
  let calName = '';
  try {
    calName = parseIcs(text).calName;
  } catch {
    throw new Error(t('Không đọc được lịch này'));
  }
  const s = { id: uid('s'), url, name: str(name, 100) || calName || new URL(url).hostname, color: COLORS[(subs.length + 1) % COLORS.length], on: true, at: Date.now(), error: '', text };
  subs.push(s);
  save();
  changed();
  return publicSub(s);
}
function setSub(id, patch) {
  const s = (st().subs || []).find((x) => x.id === id);
  if (!s) return false;
  if (typeof patch?.name === 'string' && patch.name.trim()) s.name = str(patch.name.trim(), 100);
  if (/^#[0-9a-f]{6}$/i.test(patch?.color || '')) s.color = patch.color;
  if (typeof patch?.on === 'boolean') s.on = patch.on;
  save();
  changed();
  return true;
}
function removeSub(id) {
  st().subs = (st().subs || []).filter((x) => x.id !== id);
  parsed.delete(id);
  save();
  changed();
  return true;
}
// (a calendar as Settings shows it: its address's site alone, the address being its key)
const publicSub = (s) => ({ id: s.id, name: s.name, color: s.color, on: s.on !== false, host: (() => { try { return new URL(s.url).hostname; } catch { return ''; } })(), at: s.at || 0, error: s.error || '' });

// ---------------------------------------------------------------- AniList: the next episodes
const ANIME_QUERY = `query ($name: String) {
  MediaListCollection(userName: $name, type: ANIME, status_in: [CURRENT, PLANNING, REPEATING]) {
    lists { entries { media { id siteUrl title { userPreferred romaji english }
      airingSchedule(notYetAired: true, perPage: 6) { nodes { airingAt episode } } } } }
  }
}`;
async function refreshAnime() {
  const name = str(cfg().anilist, 50).trim();
  const d = st();
  if (!name) {
    if (d.anime) delete d.anime;
    return;
  }
  try {
    const res = await net.fetch('https://graphql.anilist.co', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ query: ANIME_QUERY, variables: { name } }),
      signal: AbortSignal.timeout(20e3),
    });
    const json = await res.json().catch(() => null);
    if (!res.ok || !json?.data?.MediaListCollection) throw new Error(json?.errors?.[0]?.message || `HTTP ${res.status}`);
    const list = [];
    const seen = new Set();
    for (const l of json.data.MediaListCollection.lists || []) {
      for (const en of l.entries || []) {
        const m = en.media;
        if (!m || seen.has(m.id)) continue;
        seen.add(m.id);
        for (const n of m.airingSchedule?.nodes || []) {
          if (n?.airingAt) list.push({ media: m.id, title: str(m.title?.userPreferred || m.title?.english || m.title?.romaji, 200), url: str(m.siteUrl, 200), ep: n.episode || 0, at: n.airingAt * 1000 });
        }
      }
    }
    d.anime = { user: name, at: Date.now(), error: '', list: list.slice(0, 600) };
  } catch (err) {
    d.anime = { ...(d.anime?.user === name ? d.anime : { list: [] }), user: name, tried: Date.now(), error: str(err?.message || err, 200) };
  }
}
function animeIn(from, to) {
  const a = st().anime;
  if (!a || a.user !== str(cfg().anilist, 50).trim()) return [];
  return (a.list || [])
    .filter((x) => x.at + 24 * 60e3 > from && x.at < to)
    .map((x) => ({ src: 'anime', id: `a|${x.media}|${x.ep}`, srcName: 'AniList', color: '#3db4f2', title: x.ep ? t('{0} · Tập {1}', x.title, x.ep) : x.title, link: x.url, start: x.at, end: x.at + 24 * 60e3, allDay: false }));
}

// ---------------------------------------------------------------- what happens in a span
function range(from, to) {
  from = Number(from) || Date.now();
  to = Math.min(Number(to) || from + 31 * DAY, from + 400 * DAY);
  if (!cfg().on) return [];
  const out = [];
  for (const e of st().events || []) {
    for (const o of ownIn(e, from, to)) out.push({ src: 'own', id: `${e.id}|${o.start}`, eventId: e.id, title: e.title, note: e.note, color: e.color, allDay: !e.time, start: o.start, end: o.end, repeat: e.repeat });
  }
  for (const s of st().subs || []) if (s.on !== false) out.push(...subIn(s, from, to));
  out.push(...animeIn(from, to));
  out.sort((a, b) => a.start - b.start || Number(b.allDay) - Number(a.allDay));
  return out;
}
// (the next time of each: a daily event once, not every day of the week)
const seriesOf = (o) => (o.src === 'own' ? o.eventId : o.src === 'sub' ? o.id.slice(0, o.id.lastIndexOf('|')) : o.id);
const upcoming = (days = 7, max = 5) => {
  const now = Date.now();
  const seen = new Set();
  return range(now, now + days * DAY)
    .filter((o) => (o.allDay ? o.end > now : o.end > now || o.start > now - 30 * 60e3))
    .filter((o) => !seen.has(seriesOf(o)) && seen.add(seriesOf(o)))
    .slice(0, max);
};

function state() {
  const d = st();
  return {
    events: d.events || [],
    subs: (d.subs || []).map(publicSub),
    anime: d.anime ? { user: d.anime.user, at: d.anime.at || 0, error: d.anime.error || '', count: (d.anime.list || []).length } : null,
  };
}

// ---------------------------------------------------------------- reminders, refreshes
const told = new Set(); // (an occurrence reminded of: its id)
function remind() {
  const mins = Number(cfg().remind) || 0;
  if (!cfg().on || !mins || !Notification.isSupported()) return;
  const now = Date.now();
  for (const o of range(now - 60e3, now + (mins + 1) * 60e3)) {
    if (o.allDay || told.has(o.id) || o.start - mins * 60e3 > now || o.start < now - 60e3) continue;
    told.add(o.id);
    const left = Math.max(0, Math.round((o.start - now) / 60e3));
    const time = new Date(o.start).toLocaleTimeString(data.settings.data.general.language || 'vi', { hour: '2-digit', minute: '2-digit' });
    const n = new Notification({ title: o.title, body: left ? t('{0} · còn {1} phút', time, left) : t('{0} · bắt đầu bây giờ', time), icon: ICON, silent: false });
    n.on('click', () => {
      const w = BrowserWindow.getAllWindows().find((x) => !x.isDestroyed() && x.webContents.getURL().startsWith('tyran://app/'));
      if (!w) return;
      if (w.isMinimized()) w.restore();
      w.show();
      w.focus();
      w.webContents.send('calendar:open');
    });
    n.show();
  }
  if (told.size > 2000) told.clear();
}

let refreshing = null;
function refresh(force = false) {
  if (refreshing) return refreshing;
  refreshing = (async () => {
    if (!cfg().on) return;
    const now = Date.now();
    let any = false;
    for (const s of st().subs || []) {
      if (s.on === false || (!force && now - Math.max(s.at || 0, s.tried || 0) < SUB_EVERY)) continue;
      await refreshSub(s);
      any = true;
    }
    const a = st().anime;
    const user = str(cfg().anilist, 50).trim();
    if (force || (user ? !a || a.user !== user || now - Math.max(a.at || 0, a.tried || 0) > ANIME_EVERY : !!a)) {
      await refreshAnime();
      any = true;
    }
    if (any) {
      save();
      changed();
    }
  })().finally(() => (refreshing = null));
  return refreshing;
}

let timers = null;
function apply() {
  if (cfg().on && !timers) {
    timers = [setInterval(remind, 30e3), setInterval(() => refresh().catch(() => {}), 10 * 60e3)];
    for (const x of timers) x.unref?.();
    setTimeout(() => refresh().catch(() => {}), 8e3);
  } else if (!cfg().on && timers) {
    for (const x of timers) clearInterval(x);
    timers = null;
  }
}
// the settings changed: the AniList name read again, the switch followed
function settingsChanged(prev) {
  apply();
  const p = prev?.calendar || {};
  const c = cfg();
  if (c.on && (p.anilist !== c.anilist || !p.on)) refresh().catch(() => {});
  if (p.on !== c.on || p.anilist !== c.anilist) changed();
}

module.exports = { apply, settingsChanged, range, upcoming, state, saveEvent, deleteEvent, addSub, setSub, removeSub, refresh, COLORS, _ownIn: ownIn, _parseIcs: parseIcs, _subIn: subIn, _remind: remind };
