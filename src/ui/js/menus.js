// Popovers & menus drawn by the shell (themed, unlike native menus). A transparent scrim
// catches outside clicks — needed because clicks on a <webview> never reach this document.
import { h, $ } from './util.js';
import { icon } from 'tyran://shared/icons.js';
import { t } from 'tyran://shared/i18n.js';

const layer = () => $('#layer');
let current = null;

export function closePopover() {
  if (!current) return;
  const c = current;
  current = null;
  c.scrim.remove();
  c.node.remove();
  for (const p of c.parts) p.remove(); // (menus opened beside it)
  c.onClose?.();
  window.removeEventListener('keydown', c.onKey, true);
}

export const isPopoverOpen = () => !!current;

function place(node, at, { align = 'start', offset = 6 } = {}) {
  const W = window.innerWidth;
  const H = window.innerHeight;
  const r = node.getBoundingClientRect();
  let x;
  let y;
  if (at instanceof Element) {
    const a = at.getBoundingClientRect();
    x = align === 'end' ? a.right - r.width : align === 'center' ? a.left + a.width / 2 - r.width / 2 : a.left;
    y = a.bottom + offset;
    if (y + r.height > H - 8 && a.top - offset - r.height > 8) y = a.top - offset - r.height;
  } else {
    x = at.x;
    y = at.y;
    if (x + r.width > W - 8) x = Math.max(8, x - r.width);
    if (y + r.height > H - 8) y = Math.max(8, H - 8 - r.height);
  }
  x = Math.max(8, Math.min(x, W - r.width - 8));
  y = Math.max(8, Math.min(y, H - r.height - 8));
  node.style.left = `${Math.round(x)}px`;
  node.style.top = `${Math.round(y)}px`;
}

// Show arbitrary content anchored to an element or a point.
export function openPopover(content, at, { align, className = '', onClose, focus = true } = {}) {
  closePopover();
  const scrim = h('div', { class: 'scrim' });
  const node = h('div', { class: `popover ${className}`, role: 'dialog' }, content);
  scrim.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    closePopover();
  });
  scrim.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    closePopover();
  });
  layer().append(scrim, node);
  place(node, at, { align });
  const onKey = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closePopover();
    }
  };
  window.addEventListener('keydown', onKey, true);
  current = { scrim, node, onClose, onKey, parts: [] };
  if (focus) requestAnimationFrame(() => node.querySelector('input, textarea, select, button')?.focus());
  return { node, close: closePopover, reposition: () => place(node, at, { align }) };
}

// items: { label, icon, dot, hint, run, danger, disabled, checked, items, later } | { sep: true } | { title } | { custom }
//   dot: a colour shown as a dot where the icon goes
//   items: a menu of its own beside it, behind an arrow: a list, or a function giving one (or a promise
//   of one). Pointing at it, → or Enter opens it, as does a click on the arrow; a click elsewhere on
//   it runs `run` when it has one.
//   later: a promise of { label }, the name it takes once known
export function openMenu(items, at, opts = {}) {
  const root = build(items, null);
  const pop = openPopover(root.list, at, { ...opts, className: 'menu-pop', focus: false });
  root.owner = current;
  requestAnimationFrame(() => root.list.focus());
  return pop;
}

function build(items, parent) {
  const list = h('div', { class: 'menu', role: 'menu', tabindex: '-1' });
  const m = { list, buttons: [], sel: -1, sub: null, parent, owner: parent?.owner, timer: 0, token: null };
  for (const it of items.filter(Boolean)) {
    if (it.sep) {
      if (list.lastChild && !list.lastChild.classList.contains('menu-sep')) list.append(h('div', { class: 'menu-sep' }));
      continue;
    }
    if (it.title) {
      list.append(h('div', { class: 'menu-title', text: it.title }));
      continue;
    }
    if (it.custom) {
      list.append(it.custom);
      continue;
    }
    const label = h('span', { class: 'label', text: it.label });
    const more = it.items ? h('span', { class: 'mi-more', html: icon('chevronRight', 14) }) : null;
    const btn = h(
      'button',
      { class: `menu-item${it.danger ? ' danger' : ''}`, role: 'menuitem', disabled: it.disabled, 'aria-haspopup': it.items ? 'menu' : null },
      h('span', { class: 'mi-icon', html: it.checked !== undefined ? (it.checked ? icon('check', 16) : '') : it.icon ? icon(it.icon, 16) : '' }, it.dot ? h('span', { class: 'mi-dot', style: { background: it.dot } }) : null),
      label,
      it.hint ? h('span', { class: 'hint', text: it.hint }) : null,
      more
    );
    btn._item = it;
    it.later?.then((u) => u?.label && (label.textContent = u.label)).catch(() => {});
    more?.addEventListener('click', (e) => {
      e.stopPropagation();
      openSub(m, btn, true);
    });
    btn.addEventListener('click', () => {
      if (it.items && !it.run) return openSub(m, btn, true);
      closePopover();
      it.run?.();
    });
    btn.addEventListener('pointerenter', () => {
      select(m, m.buttons.indexOf(btn));
      clearTimeout(m.timer);
      if (m.sub?.btn === btn) return;
      // (a moment first: the pointer on its way to an open one crosses others)
      m.timer = setTimeout(() => (it.items ? openSub(m, btn) : closeSub(m)), it.items ? 120 : 250);
    });
    m.buttons.push(btn);
    list.append(btn);
  }
  if (list.lastChild?.classList.contains('menu-sep')) list.lastChild.remove();
  // (the pointer reached this one: the menu it came from keeps it open)
  if (parent)
    list.addEventListener('pointerenter', () => {
      clearTimeout(parent.timer);
      select(parent, parent.buttons.indexOf(parent.sub?.btn));
    });
  list.addEventListener('keydown', (e) => {
    const b = m.buttons[m.sel];
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const n = m.buttons.length;
      if (!n) return;
      let i = m.sel;
      for (let k = 0; k < n; k++) {
        i = (i + (e.key === 'ArrowDown' ? 1 : -1) + n) % n;
        if (!m.buttons[i].disabled) break;
      }
      select(m, i);
      m.buttons[i].focus();
      if (m.sub && m.sub.btn !== m.buttons[i]) closeSub(m);
    } else if (e.key === 'Enter' && b) {
      e.preventDefault();
      b.click();
    } else if (e.key === 'ArrowRight' && b?._item.items) {
      e.preventDefault();
      openSub(m, b, true);
    } else if (e.key === 'ArrowLeft' && parent) {
      e.preventDefault();
      const back = parent.sub?.btn;
      closeSub(parent);
      back?.focus();
    }
  });
  return m;
}

function select(m, i) {
  m.buttons[m.sel]?.classList.remove('sel');
  m.sel = i;
  m.buttons[i]?.classList.add('sel');
}

async function openSub(m, btn, focus = false) {
  select(m, m.buttons.indexOf(btn));
  if (m.sub?.btn === btn) return focus && first(m.sub.menu);
  closeSub(m);
  const token = (m.token = {});
  let items = btn._item.items;
  if (typeof items === 'function') items = await Promise.resolve(items()).catch(() => null);
  // (still wanted: the same menu open, this one still the one picked)
  if (m.token !== token || current !== m.owner || m.buttons[m.sel] !== btn || !items?.length) return;
  const menu = build(items, m);
  const node = h('div', { class: 'popover menu-pop menu-sub' }, menu.list);
  layer().append(node);
  current.parts.push(node);
  beside(node, btn);
  m.sub = { btn, node, menu };
  btn.classList.add('open');
  if (focus) first(menu);
}

function closeSub(m) {
  m.token = null;
  if (!m.sub) return;
  clearTimeout(m.sub.menu.timer);
  closeSub(m.sub.menu);
  m.sub.node.remove();
  m.sub.btn.classList.remove('open');
  m.sub = null;
}

function first(m) {
  const i = m.buttons.findIndex((b) => !b.disabled);
  if (i < 0) return;
  select(m, i);
  m.buttons[i].focus();
}

// beside the item it opens from (the other side near the window's edge), its first item level with it
function beside(node, btn) {
  const W = window.innerWidth;
  const H = window.innerHeight;
  const a = btn.getBoundingClientRect();
  const menu = btn.closest('.menu').getBoundingClientRect();
  const r = { width: node.offsetWidth, height: node.offsetHeight }; // (its size without the opening animation's)
  let x = menu.right - 2;
  if (x + r.width > W - 8) x = Math.max(8, menu.left - r.width + 2);
  const y = Math.max(8, Math.min(a.top - 7, H - r.height - 8));
  node.style.left = `${Math.round(x)}px`;
  node.style.top = `${Math.round(y)}px`;
}

// ---------- toasts ----------
export function toast(message, { icon: ic = 'sparkles', action, timeout = 3200 } = {}) {
  let box = $('#toasts');
  if (!box) {
    box = h('div', { id: 'toasts' });
    document.body.append(box);
  }
  const node = h(
    'div',
    { class: 'toast' },
    h('span', { class: 'toast-ico', html: icon(ic, 16) }),
    h('span', { class: 'toast-msg', text: message }),
    action ? h('button', { class: 'btn small ghost', text: action.label, onclick: () => (action.run(), node.remove()) }) : null
  );
  box.append(node);
  setTimeout(() => {
    node.classList.add('out');
    setTimeout(() => node.remove(), 300);
  }, timeout);
  return node;
}

// Simple modal prompt (used for renaming etc.).
export function promptText({ title, value = '', placeholder = '', okLabel = t('Lưu') }, at) {
  return new Promise((resolve) => {
    const input = h('input', { type: 'text', value, placeholder, class: 'input', style: { width: '100%' } });
    let done = false;
    const finish = (v) => {
      if (done) return;
      done = true;
      resolve(v);
      closePopover();
    };
    const form = h(
      'form',
      { class: 'prompt-form' },
      h('div', { class: 'prompt-title', text: title }),
      input,
      h('div', { class: 'prompt-actions' }, h('button', { type: 'button', class: 'btn ghost', text: t('Hủy'), onclick: () => finish(null) }), h('button', { type: 'submit', class: 'btn primary', text: okLabel }))
    );
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      finish(input.value.trim());
    });
    openPopover(form, at || { x: window.innerWidth / 2 - 160, y: 120 }, { onClose: () => finish(null) });
    requestAnimationFrame(() => input.select());
  });
}
