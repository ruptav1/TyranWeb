// "Sắp xếp" on the new tab page: the clock, the search bar, the shortcuts and the weather card
// placed, sized and faded freely, as in a design tool:
//  - a block pressed is selected; dragged, it moves; its corners scale it, its sides make the search
//    bar or the shortcuts wider or narrower. It never goes past the window's edges (nor after the
//    window is resized);
//  - moving or resizing, its edges and middle snap to the page's middle and edges, to the other
//    blocks' edges and middles, and to the grid when it is shown; the lines they meet are drawn
//    (Alt held: no snapping);
//  - the toolbar: undo, redo, the grid, snapping; for the block selected, its place in percent of
//    the page (its middle), its size, its width, its opacity, aligning it to the page, putting it
//    back where it was; all of them back;
//  - keys: the arrows nudge it (Shift: 10 px), Ctrl+Z / Ctrl+Y undo and redo, Esc lets go of it and
//    then ends Sắp xếp.
// Each state (tools shown / hidden) keeps its own places: newtab.positions[shown|hidden][block] =
// { x, y: its middle, in fractions of the page; s: its scale; w: its width, a fraction of the page;
// o: its opacity }. Blocks never placed keep their usual spot.
import { api, h, $ } from 'tyran://shared/page.js';
import { t } from 'tyran://shared/i18n.js';
import { icon } from 'tyran://shared/icons.js';

const M = 8; // (kept from the window's edges)
const SNAP = 6;
const S_MIN = 0.4;
const S_MAX = 3;
// bleed: what the block shows past its box (the clock's glass pane); wide: the narrowest it goes
const BLOCKS = {
  hero: { sel: '#hero', name: () => t('Đồng hồ'), bleed: [20, 14] },
  search: { sel: '#search', name: () => t('Ô tìm kiếm'), wide: 260 },
  dial: { sel: '#dial', name: () => t('Lối tắt'), wide: 120 },
  weather: { sel: '#weather', name: () => t('Thời tiết') },
  calendar: { sel: '#calendar', name: () => t('Sắp tới') },
};
const NAMES = Object.keys(BLOCKS);

let S = null;
let on = false;
let pos = {}; // the current state's places, as being edited
let shownKey = '';
let sel = null; // the block selected
let act = null; // a move or a resize going on
let undo = [];
let redo = [];
let saveTimer = null;
let nudging = null; // (a run of arrow presses: one undo step)
const prefs = { grid: false, snap: true };
try {
  Object.assign(prefs, JSON.parse(localStorage.getItem('arrange.prefs') || '{}'));
} catch {
  /* as they come */
}
const keepPrefs = () => {
  try {
    localStorage.setItem('arrange.prefs', JSON.stringify(prefs));
  } catch {
    /* only for now */
  }
};

const stateKey = () => (S?.newtab?.hideTools ? 'hidden' : 'shown');
const clone = (o) => JSON.parse(JSON.stringify(o || {}));
const el = (name) => $(BLOCKS[name].sel);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
function visible(name) {
  const e = el(name);
  if (!e || e.hidden) return false;
  const cs = getComputedStyle(e);
  return cs.display !== 'none' && cs.visibility !== 'hidden' && e.offsetWidth > 0;
}
const bleedOf = (name, s) => (BLOCKS[name].bleed || [0, 0]).map((b) => b * s);
// a place along one side of the window for something `size` long, kept inside it
function fit(v, size, total, bleed) {
  const lo = M + bleed;
  const hi = total - size - M - bleed;
  return hi < lo ? lo : clamp(v, lo, hi);
}
// the largest scale the block can have and still fit in the window
function maxScale(name) {
  const e = el(name);
  const [bx, by] = (BLOCKS[name].bleed || [0, 0]).map((b) => 2 * b);
  return Math.max(S_MIN, Math.min(S_MAX, (innerWidth - 2 * M) / (e.offsetWidth + bx || 1), (innerHeight - 2 * M) / (e.offsetHeight + by || 1)));
}

// ---------------------------------------------------------------- placing
function apply(name) {
  const e = el(name);
  const b = BLOCKS[name];
  const p = pos[name];
  if (!e) return;
  if (!p) {
    e.classList.remove('placed');
    for (const k of ['left', 'top', 'width', 'scale']) e.style[k] = '';
    e.style.removeProperty('--block-o');
    return;
  }
  e.classList.add('placed');
  if (b.wide && p.w) e.style.width = `${Math.round(clamp(p.w * innerWidth, b.wide, innerWidth - 2 * M))}px`;
  else e.style.width = '';
  if (p.o != null && p.o < 1) e.style.setProperty('--block-o', String(clamp(p.o, 0.15, 1)));
  else e.style.removeProperty('--block-o');
  if (!visible(name)) return;
  const s = Math.min(clamp(p.s ?? 1, S_MIN, S_MAX), maxScale(name));
  e.style.scale = s === 1 ? '' : String(s);
  if (b.wide && p.w) e.style.width = `${Math.round(clamp(p.w * innerWidth, b.wide, (innerWidth - 2 * M) / s))}px`;
  const w = e.offsetWidth * s;
  const hh = e.offsetHeight * s;
  const [bx, by] = bleedOf(name, s);
  e.style.left = `${Math.round(fit(p.x * innerWidth - w / 2, w, innerWidth, bx))}px`;
  e.style.top = `${Math.round(fit(p.y * innerHeight - hh / 2, hh, innerHeight, by))}px`;
}

export function place() {
  if (!S) return;
  for (const name of NAMES) apply(name);
  paint();
}

// the place a block has now on the page, as an entry (its middle; its scale, width, opacity kept)
function entryOf(name) {
  const r = el(name).getBoundingClientRect();
  const old = pos[name] || {};
  const e = { ...old, x: (r.left + r.width / 2) / innerWidth, y: (r.top + r.height / 2) / innerHeight };
  if (e.s == null) e.s = 1;
  return e;
}

// ---------------------------------------------------------------- saving, undo
const round = (p) => Object.fromEntries(Object.entries(p).map(([k, v]) => [k, typeof v === 'number' ? +v.toFixed(4) : v]));
function save(now = false) {
  clearTimeout(saveTimer);
  const go = () => {
    saveTimer = null;
    const full = Object.fromEntries(NAMES.map((n) => [n, pos[n] ? round(pos[n]) : null]));
    api.invoke('settings:set', { newtab: { positions: { [stateKey()]: full } } });
  };
  if (now) go();
  else saveTimer = setTimeout(go, 300);
}
function remember(before = clone(pos)) {
  undo.push(before);
  if (undo.length > 100) undo.shift();
  redo = [];
}
function step(from, to) {
  if (!from.length) return;
  to.push(clone(pos));
  pos = from.pop();
  place();
  save(true);
}

// The settings come back (or the state changed): the places as saved, unless being edited.
export function update(s) {
  S = s;
  const k = stateKey();
  if (k !== shownKey) {
    shownKey = k;
    undo = [];
    redo = [];
    if (sel && !visible(sel)) sel = null;
  }
  if (!act && !saveTimer && !nudging) pos = clone(S.newtab.positions?.[k]);
  place();
}

// ---------------------------------------------------------------- snapping
// lines a block can snap to: the page's edges (kept off by M) and middle, the other blocks'
// edges and middles, the grid's lines (every 5 %) when it is shown
function targets(except) {
  const W = innerWidth;
  const H = innerHeight;
  const xs = [
    { v: M, a: 0, b: H, page: true },
    { v: W / 2, a: 0, b: H, page: true, mid: true },
    { v: W - M, a: 0, b: H, page: true },
  ];
  const ys = [
    { v: M, a: 0, b: W, page: true },
    { v: H / 2, a: 0, b: W, page: true, mid: true },
    { v: H - M, a: 0, b: W, page: true },
  ];
  for (const name of NAMES) {
    if (name === except || !visible(name)) continue;
    const r = el(name).getBoundingClientRect();
    for (const v of [r.left, r.left + r.width / 2, r.right]) xs.push({ v, a: r.top, b: r.bottom });
    for (const v of [r.top, r.top + r.height / 2, r.bottom]) ys.push({ v, a: r.left, b: r.right });
  }
  if (prefs.grid) {
    for (let i = 1; i < 20; i++) {
      xs.push({ v: (W * i) / 20, a: 0, b: H, page: true, grid: true });
      ys.push({ v: (H * i) / 20, a: 0, b: W, page: true, grid: true });
    }
  }
  return { xs, ys };
}
// the nearest of `lines` to any of `points` within SNAP: { d (to add), line, at (the point) }
function nearest(points, lines) {
  let best = null;
  for (const p of points) {
    for (const l of lines) {
      const d = l.v - p;
      if (Math.abs(d) <= SNAP && (!best || Math.abs(d) < Math.abs(best.d))) best = { d, line: l, at: p };
    }
  }
  return best;
}

// ---------------------------------------------------------------- the overlay: grid, guides, selection
const guides = h('div', { class: 'ar-guides' });
const grid = h('div', { class: 'ar-grid' });
const tag = h('div', { class: 'ar-tag', hidden: true });
const HANDLES = ['nw', 'ne', 'sw', 'se', 'w', 'e'];
const box = h('div', { class: 'ar-box', hidden: true }, ...HANDLES.map((k) => h('span', { class: `ar-h ar-${k}`, dataset: { h: k } })));
const ui = h('div', { id: 'arrange-ui', hidden: true }, grid, guides, box, tag);

function drawGuides(found) {
  guides.innerHTML = '';
  for (const g of found) {
    const line = h('span', { class: `ar-line ${g.dir}${g.mid ? ' mid' : ''}` });
    if (g.dir === 'v') Object.assign(line.style, { left: `${Math.round(g.v)}px`, top: `${Math.round(g.a)}px`, height: `${Math.round(g.b - g.a)}px` });
    else Object.assign(line.style, { top: `${Math.round(g.v)}px`, left: `${Math.round(g.a)}px`, width: `${Math.round(g.b - g.a)}px` });
    guides.append(line);
  }
}
// a guide for a snap found: along the page, or spanning the block and the one it meets
function guideOf(dir, hit, r) {
  const l = hit.line;
  if (l.page) return { dir, v: l.v, a: l.a, b: l.b, mid: l.mid };
  return dir === 'v' ? { dir, v: l.v, a: Math.min(l.a, r.top) - 6, b: Math.max(l.b, r.bottom) + 6 } : { dir, v: l.v, a: Math.min(l.a, r.left) - 6, b: Math.max(l.b, r.right) + 6 };
}

function showTag(text, x, y) {
  tag.textContent = text;
  tag.hidden = false;
  tag.style.left = `${Math.round(clamp(x + 16, 4, innerWidth - 140))}px`;
  tag.style.top = `${Math.round(clamp(y + 18, 4, innerHeight - 30))}px`;
}
const pct = (v) => Math.round(v * 1000) / 10;

// the selection's frame and handles over its block; the toolbar's fields for it
function paint() {
  if (!on || !sel || !visible(sel)) {
    box.hidden = true;
    paintBar();
    return;
  }
  const r = el(sel).getBoundingClientRect();
  box.hidden = false;
  Object.assign(box.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
  box.classList.toggle('wide', !!BLOCKS[sel].wide);
  paintBar();
  // (the toolbar out of the way: at the top when the block is near the bottom)
  const bar = barEl.getBoundingClientRect();
  barEl.classList.toggle('top', r.bottom > innerHeight - bar.height - 40 && r.top > bar.height + 40);
}

// ---------------------------------------------------------------- the toolbar
const ALIGN = [
  ['left', t('Căn trái'), '<path d="M4 3v18M8 7h10v4H8zM8 14h6v4H8z"/>'],
  ['hcenter', t('Căn giữa theo chiều ngang'), '<path d="M12 3v18M6 7h12v4H6zM8 14h8v4H8z"/>'],
  ['right', t('Căn phải'), '<path d="M20 3v18M6 7h10v4H6zM10 14h6v4h-6z"/>'],
  ['top', t('Căn trên'), '<path d="M3 4h18M7 8h4v10H7zM14 8h4v6h-4z"/>'],
  ['vcenter', t('Căn giữa theo chiều dọc'), '<path d="M3 12h18M7 6h4v12H7zM14 8h4v8h-4z"/>'],
  ['bottom', t('Căn dưới'), '<path d="M3 20h18M7 6h4v10H7zM14 10h4v6h-4z"/>'],
];
const svg = (paths) => `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round">${paths}</svg>`;
const GRID_ICON = svg('<path d="M4 4h16v16H4zM4 9.3h16M4 14.6h16M9.3 4v16M14.6 4v16"/>');
const SNAP_ICON = svg('<path d="M6 4v7a6 6 0 0 0 12 0V4M6 4h4v7a2 2 0 0 0 4 0V4h4M6 8h4M14 8h4"/>');
const UNDO_ICON = svg('<path d="M9 14 4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3"/>');
const REDO_ICON = svg('<path d="m15 14 5-5-5-5M20 9H10a6 6 0 0 0 0 12h3"/>');

const tb = (html, title, run, cls = '') => {
  const b = h('button', { type: 'button', class: `ar-btn ${cls}`, title, html });
  b.addEventListener('click', run);
  return b;
};
// a number field (↑ / ↓ change it by 1, with Shift by 10)
function num(min, max) {
  const input = h('input', { type: 'text', inputmode: 'decimal', class: 'ar-num', spellcheck: 'false', autocomplete: 'off' });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') return input.blur();
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    e.preventDefault();
    const v = (parseFloat(input.value.replace(',', '.')) || 0) + (e.key === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? 10 : 1);
    input.value = String(Math.round(clamp(v, min, max) * 10) / 10);
    input.dispatchEvent(new Event('change'));
  });
  input.addEventListener('focus', () => input.select());
  return input;
}
const val = (input, fallback) => {
  const v = parseFloat(String(input.value).replace(',', '.'));
  return Number.isFinite(v) ? v : fallback;
};
const field = (label, input, title, unit = '%') => h('label', { class: 'ar-field', title }, h('span', { class: 'ar-lab', html: label }), input, h('span', { class: 'ar-unit', text: unit }));

const undoBtn = tb(UNDO_ICON, t('Hoàn tác (Ctrl+Z)'), () => step(undo, redo));
const redoBtn = tb(REDO_ICON, t('Làm lại (Ctrl+Y)'), () => step(redo, undo));
const gridBtn = tb(GRID_ICON, t('Lưới'), () => {
  prefs.grid = !prefs.grid;
  keepPrefs();
  paintBar();
});
const snapBtn = tb(SNAP_ICON, t('Tự căn thẳng hàng'), () => {
  prefs.snap = !prefs.snap;
  keepPrefs();
  paintBar();
});
const nameEl = h('b', { class: 'ar-name' });
const fx = num(0, 100);
const fy = num(0, 100);
const fs = num(S_MIN * 100, S_MAX * 100);
const fw = num(5, 100);
const fo = num(15, 100);
const fwField = field(t('Rộng'), fw);
// the six ways to align, in a small panel of their own
const alignPop = h('div', { class: 'ar-pop', hidden: true }, ...ALIGN.map(([k, title, p]) => tb(svg(p), title, () => align(k))));
const alignBtn = tb(svg(ALIGN[1][2]), t('Căn theo trang'), (e) => {
  e.stopPropagation();
  alignPop.hidden = !alignPop.hidden;
});
addEventListener('pointerdown', (e) => !e.target.closest('.ar-pop, .ar-align') && (alignPop.hidden = true), true);
alignBtn.classList.add('ar-align');
const resetOne = tb(`${icon('reload', 15)}`, t('Đặt khối này về chỗ cũ'), () => {
  if (!sel || !pos[sel]) return;
  remember();
  pos[sel] = null;
  place();
  save(true);
});
const selPart = h(
  'div',
  { class: 'ar-sel' },
  nameEl,
  field('X', fx, t('Vị trí ngang')),
  field('Y', fy, t('Vị trí dọc')),
  field(t('Cỡ'), fs),
  fwField,
  field(icon('eye', 14), fo, t('Độ đục')),
  h('span', { class: 'ar-wrap-align' }, alignBtn, alignPop),
  resetOne
);
const barEl = h(
  'div',
  { id: 'arrange-bar', hidden: true },
  undoBtn,
  redoBtn,
  h('span', { class: 'ar-sep' }),
  gridBtn,
  snapBtn,
  h('span', { class: 'ar-sep' }),
  selPart,
  h('span', { class: 'ar-sep' }),
  h('button', { type: 'button', class: 'glass-btn wide', text: t('Về mặc định'), onclick: () => (remember(), (pos = {}), place(), save(true)) }),
  h('button', { type: 'button', class: 'glass-btn wide primary', text: t('Xong'), onclick: () => setOn(false) })
);

function paintBar() {
  undoBtn.disabled = !undo.length;
  redoBtn.disabled = !redo.length;
  gridBtn.classList.toggle('on', prefs.grid);
  snapBtn.classList.toggle('on', prefs.snap);
  grid.hidden = !prefs.grid;
  const has = !!(on && sel && visible(sel));
  selPart.hidden = !has;
  if (!has) return;
  const e = el(sel);
  const r = e.getBoundingClientRect();
  const p = pos[sel];
  nameEl.textContent = BLOCKS[sel].name();
  const put = (input, v) => document.activeElement !== input && (input.value = String(v));
  put(fx, pct((r.left + r.width / 2) / innerWidth));
  put(fy, pct((r.top + r.height / 2) / innerHeight));
  put(fs, Math.round((p?.s ?? 1) * 100));
  fwField.hidden = !BLOCKS[sel].wide;
  if (BLOCKS[sel].wide) put(fw, pct(e.offsetWidth / innerWidth));
  put(fo, Math.round((p?.o ?? 1) * 100));
  resetOne.disabled = !p;
}

// a field changed: the block takes it (placed first if it was not)
function edit(change) {
  if (!sel || !visible(sel)) return;
  remember();
  pos[sel] = entryOf(sel);
  change(pos[sel]);
  apply(sel);
  pos[sel] = { ...pos[sel], ...placedXY(sel) };
  paint();
  save();
}
// (where it really is once kept inside the window)
function placedXY(name) {
  const r = el(name).getBoundingClientRect();
  return { x: (r.left + r.width / 2) / innerWidth, y: (r.top + r.height / 2) / innerHeight };
}
fx.addEventListener('change', () => edit((p) => (p.x = clamp(val(fx, 50), 0, 100) / 100)));
fy.addEventListener('change', () => edit((p) => (p.y = clamp(val(fy, 50), 0, 100) / 100)));
fs.addEventListener('change', () => edit((p) => (p.s = clamp(val(fs, 100) / 100, S_MIN, S_MAX))));
fw.addEventListener('change', () => edit((p) => (p.w = clamp(val(fw, 50) / 100, 0.05, 1))));
fo.addEventListener('change', () => edit((p) => (p.o = clamp(val(fo, 100) / 100, 0.15, 1))));

// the block selected put against an edge or the middle of the page
function align(k) {
  if (!sel || !visible(sel)) return;
  remember();
  const p = entryOf(sel);
  const r = el(sel).getBoundingClientRect();
  const [bx, by] = bleedOf(sel, p.s ?? 1);
  if (k === 'left') p.x = (M + bx + r.width / 2) / innerWidth;
  if (k === 'right') p.x = (innerWidth - M - bx - r.width / 2) / innerWidth;
  if (k === 'hcenter') p.x = 0.5;
  if (k === 'top') p.y = (M + by + r.height / 2) / innerHeight;
  if (k === 'bottom') p.y = (innerHeight - M - by - r.height / 2) / innerHeight;
  if (k === 'vcenter') p.y = 0.5;
  pos[sel] = p;
  apply(sel);
  paint();
  save();
}

// ---------------------------------------------------------------- pointer
function blockAt(target) {
  return NAMES.find((n) => visible(n) && target.closest(BLOCKS[n].sel));
}

function down(e) {
  if (!on || e.button !== 0) return;
  if (e.target.closest('#arrange-bar')) return;
  const handle = e.target.closest('.ar-h');
  const name = handle ? sel : blockAt(e.target);
  if (!name) {
    // (the empty page: nothing selected; the foot's buttons work as ever)
    if (!e.target.closest('button, a, input, select')) {
      sel = null;
      paint();
    }
    return;
  }
  e.preventDefault();
  e.stopPropagation();
  sel = name;
  const before = clone(pos);
  if (!pos[name]) {
    pos[name] = entryOf(name);
    apply(name);
    pos[name] = { ...pos[name], ...placedXY(name) };
  }
  const elm = el(name);
  const r = elm.getBoundingClientRect();
  const s = Math.min(pos[name].s ?? 1, maxScale(name));
  act = { name, before, x0: e.clientX, y0: e.clientY, r, s, natW: elm.offsetWidth, natH: elm.offsetHeight, moved: false };
  if (!handle) act.kind = 'move';
  else if (handle.dataset.h === 'e' || handle.dataset.h === 'w') act.kind = 'width';
  else act.kind = 'scale';
  act.dir = handle?.dataset.h;
  elm.classList.add('dragging');
  try {
    document.documentElement.setPointerCapture(e.pointerId);
  } catch {
    /* (a synthetic press) */
  }
  paint();
}

function move(e) {
  if (!act) return;
  const { name, r } = act;
  if (!act.moved && Math.abs(e.clientX - act.x0) + Math.abs(e.clientY - act.y0) < 2) return;
  act.moved = true;
  const elm = el(name);
  const snapOn = prefs.snap && !e.altKey;
  const T = snapOn ? targets(name) : null;
  const found = [];
  if (act.kind === 'move') {
    const [bx, by] = bleedOf(name, act.s);
    let x = r.left + e.clientX - act.x0;
    let y = r.top + e.clientY - act.y0;
    if (snapOn) {
      const hx = nearest([x, x + r.width / 2, x + r.width], T.xs);
      const hy = nearest([y, y + r.height / 2, y + r.height], T.ys);
      if (hx) x += hx.d;
      if (hy) y += hy.d;
      const nr = { left: x, top: y, right: x + r.width, bottom: y + r.height };
      if (hx) found.push(guideOf('v', hx, nr));
      if (hy) found.push(guideOf('h', hy, nr));
    }
    x = fit(x, r.width, innerWidth, bx);
    y = fit(y, r.height, innerHeight, by);
    elm.style.left = `${Math.round(x)}px`;
    elm.style.top = `${Math.round(y)}px`;
    pos[name] = { ...pos[name], x: (x + r.width / 2) / innerWidth, y: (y + r.height / 2) / innerHeight };
    showTag(`X ${pct(pos[name].x)}%  ·  Y ${pct(pos[name].y)}%`, e.clientX, e.clientY);
  } else if (act.kind === 'scale') {
    const d = act.dir;
    const ax = d.includes('w') ? r.right : r.left;
    const ay = d.includes('n') ? r.bottom : r.top;
    const sx = d.includes('w') ? -1 : 1;
    const sy = d.includes('n') ? -1 : 1;
    let s = Math.max((sx * (e.clientX - ax)) / act.natW, (sy * (e.clientY - ay)) / act.natH);
    if (snapOn) {
      const ex = ax + sx * act.natW * s;
      const ey = ay + sy * act.natH * s;
      const hx = nearest([ex, ax + (sx * act.natW * s) / 2], T.xs);
      const hy = nearest([ey, ay + (sy * act.natH * s) / 2], T.ys);
      const viaX = hx && (hx.at === ex ? (sx * (hx.line.v - ax)) / act.natW : (2 * sx * (hx.line.v - ax)) / act.natW);
      const viaY = hy && (hy.at === ey ? (sy * (hy.line.v - ay)) / act.natH : (2 * sy * (hy.line.v - ay)) / act.natH);
      const pick = [hx && { s: viaX, hit: hx, dir: 'v' }, hy && { s: viaY, hit: hy, dir: 'h' }].filter(Boolean).sort((a, b) => Math.abs(a.s - s) - Math.abs(b.s - s))[0];
      if (pick) {
        s = pick.s;
        act.snapGuide = pick;
      } else act.snapGuide = null;
    }
    // (the far corner stays where it is; the block stays inside the window)
    const [bx, by] = (BLOCKS[name].bleed || [0, 0]).map((b) => b);
    const roomX = sx > 0 ? innerWidth - M - ax : ax - M;
    const roomY = sy > 0 ? innerHeight - M - ay : ay - M;
    s = clamp(s, S_MIN, Math.min(S_MAX, roomX / (act.natW + bx), roomY / (act.natH + by)));
    const w = act.natW * s;
    const hh = act.natH * s;
    const left = sx > 0 ? ax : ax - w;
    const top = sy > 0 ? ay : ay - hh;
    elm.style.scale = String(s);
    elm.style.left = `${Math.round(left)}px`;
    elm.style.top = `${Math.round(top)}px`;
    pos[name] = { ...pos[name], s, x: (left + w / 2) / innerWidth, y: (top + hh / 2) / innerHeight };
    if (act.snapGuide) found.push(guideOf(act.snapGuide.dir, act.snapGuide.hit, { left, top, right: left + w, bottom: top + hh }));
    showTag(`${t('Cỡ')} ${Math.round(s * 100)}%`, e.clientX, e.clientY);
  } else {
    const east = act.dir === 'e';
    let edge = e.clientX;
    if (snapOn) {
      const hx = nearest([edge], T.xs);
      if (hx) {
        edge += hx.d;
        found.push(guideOf('v', hx, { left: r.left, top: r.top, right: r.right, bottom: r.bottom }));
      }
    }
    const s = act.s;
    const maxW = (east ? innerWidth - M - r.left : r.right - M) / s;
    const px = clamp((east ? edge - r.left : r.right - edge) / s, BLOCKS[name].wide, maxW);
    elm.style.width = `${Math.round(px)}px`;
    const left = east ? r.left : r.right - px * s;
    elm.style.left = `${Math.round(left)}px`;
    const hh = elm.offsetHeight * s;
    const top = fit(r.top, hh, innerHeight, 0);
    elm.style.top = `${Math.round(top)}px`;
    pos[name] = { ...pos[name], w: px / innerWidth, x: (left + (px * s) / 2) / innerWidth, y: (top + hh / 2) / innerHeight };
    showTag(`${t('Rộng')} ${pct(px / innerWidth)}%`, e.clientX, e.clientY);
  }
  drawGuides(found);
  paint();
}

function up() {
  if (!act) return;
  const { name, before, moved } = act;
  el(name).classList.remove('dragging');
  act = null;
  drawGuides([]);
  tag.hidden = true;
  if (moved && JSON.stringify(before) !== JSON.stringify(pos)) {
    remember(before);
    save(true);
  }
  place();
}

// ---------------------------------------------------------------- keys
function key(e) {
  if (!on) return;
  const typing = e.target.closest?.('input, select, textarea');
  if (e.key === 'Escape') {
    e.preventDefault();
    if (typing) return e.target.blur();
    if (sel) {
      sel = null;
      paint();
    } else setOn(false);
    return;
  }
  if (typing) return;
  const ctrl = e.ctrlKey || e.metaKey;
  if (ctrl && (e.key === 'z' || e.key === 'Z')) {
    e.preventDefault();
    return e.shiftKey ? step(redo, undo) : step(undo, redo);
  }
  if (ctrl && (e.key === 'y' || e.key === 'Y')) {
    e.preventDefault();
    return step(redo, undo);
  }
  const dir = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
  if (!dir || !sel || !visible(sel)) return;
  e.preventDefault();
  if (!nudging) {
    remember();
    pos[sel] = pos[sel] || entryOf(sel);
  }
  clearTimeout(nudging);
  nudging = setTimeout(() => (nudging = null), 700);
  const n = e.shiftKey ? 10 : 1;
  pos[sel] = { ...pos[sel], x: pos[sel].x + (dir[0] * n) / innerWidth, y: pos[sel].y + (dir[1] * n) / innerHeight };
  apply(sel);
  pos[sel] = { ...pos[sel], ...placedXY(sel) };
  paint();
  save();
}

// ---------------------------------------------------------------- on / off
export const isOn = () => on;
export function setOn(v) {
  on = !!v;
  document.documentElement.classList.toggle('arranging', on);
  barEl.hidden = ui.hidden = !on;
  if (!on) {
    sel = null;
    act = null;
    drawGuides([]);
    if (saveTimer) save(true);
  }
  paint();
}

export function init() {
  document.body.append(ui, barEl);
  addEventListener('pointerdown', down, true);
  addEventListener('pointermove', move);
  addEventListener('pointerup', up);
  addEventListener('pointercancel', up);
  addEventListener('keydown', key);
  // while arranging, presses on the blocks only move them (no shortcut opened, no glass switched)
  addEventListener(
    'click',
    (e) => {
      if (on && NAMES.some((n) => e.target.closest(BLOCKS[n].sel))) {
        e.preventDefault();
        e.stopPropagation();
      }
    },
    true
  );
  addEventListener('resize', () => place());
  // a block that changes size (the clock's text, the shortcuts redrawn) stays on its place
  const sizes = new ResizeObserver(() => !act && place());
  for (const n of NAMES) sizes.observe(el(n));
  paintBar();
}
