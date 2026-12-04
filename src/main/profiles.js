'use strict';
// Hồ sơ (Settings → Hồ sơ), as Chrome's and LibreWolf's profiles: each its own sign-ins and site data
// (a Chromium partition of its own, cookies encrypted by Chromium with Windows' keys), its history,
// bookmarks, open tabs and window groups (sealed with Windows' keys: main/store.js). The settings,
// wallpapers, extensions, downloads list and notes are the same in all. TyranWeb opens in the one
// used last, without asking; another one is picked in Settings, and TyranWeb starts again in it.
// Made by hand (a name, a picture of one's own), or by Chuyển dữ liệu (main/browserimport.js),
// named after the browser the data came from. The first one cannot be deleted, nor the one in use.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { app, dialog, nativeImage, BrowserWindow } = require('electron');
const data = require('./data');
const { t } = require('./i18n');

const store = data.profilesStore;
let changed = () => {};
const newId = () => 'p' + crypto.randomBytes(5).toString('hex');
const partitionDir = (id) => path.join(data.profile, 'Partitions', `tyran-${id}`);
const cleanName = (s) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, 40);

function list() {
  return {
    active: data.activeProfile,
    list: store.data.list.map((p) => ({ ...p, name: p.name || 'TyranWeb' })),
  };
}

// a name not taken yet ("Firefox", then "Firefox (2)"...)
function freeName(name) {
  const taken = new Set(store.data.list.map((p) => p.name));
  if (!taken.has(name)) return name;
  for (let i = 2; ; i++) if (!taken.has(`${name} (${i})`)) return `${name} (${i})`;
}

function create({ name, source = '' } = {}) {
  const p = { id: newId(), name: freeName(cleanName(name) || t('Hồ sơ mới')), avatar: '', created: Date.now(), ...(source ? { source: String(source).slice(0, 20) } : {}) };
  store.data.list.push(p);
  store.save();
  fs.mkdirSync(data.profileDir(p.id), { recursive: true });
  changed();
  return p;
}

function rename(id, name) {
  const p = store.data.list.find((x) => x.id === id);
  name = cleanName(name);
  if (!p || !name) return false;
  p.name = name;
  store.save();
  changed();
  return true;
}

// a picture of one's own, square, 128 px, kept in the list (a PNG in a data: address)
async function pickAvatar(win, id) {
  const p = store.data.list.find((x) => x.id === id);
  if (!p) return null;
  const r = await dialog.showOpenDialog(win, { title: t('Chọn ảnh đại diện'), properties: ['openFile'], filters: [{ name: t('Ảnh'), extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'] }] });
  if (r.canceled || !r.filePaths[0]) return null;
  let img = nativeImage.createFromPath(r.filePaths[0]);
  if (img.isEmpty()) throw new Error(t('Không đọc được ảnh này'));
  const { width, height } = img.getSize();
  const side = Math.min(width, height);
  img = img.crop({ x: Math.floor((width - side) / 2), y: Math.floor((height - side) / 2), width: side, height: side }).resize({ width: 128, height: 128, quality: 'best' });
  p.avatar = img.toDataURL();
  store.save();
  changed();
  return p.avatar;
}
function clearAvatar(id) {
  const p = store.data.list.find((x) => x.id === id);
  if (!p) return false;
  p.avatar = '';
  store.save();
  changed();
  return true;
}

// Deleted: its files at once, its site data too unless it is in use this run (then at the next start)
function remove(id) {
  if (id === 'default' || id === data.activeProfile) return false;
  const before = store.data.list.length;
  store.data.list = store.data.list.filter((x) => x.id !== id);
  if (store.data.list.length === before) return false;
  fs.rmSync(data.profileDir(id), { recursive: true, force: true });
  try {
    fs.rmSync(partitionDir(id), { recursive: true, force: true, maxRetries: 2 });
  } catch {
    store.data.pendingDelete = [...new Set([...(store.data.pendingDelete || []), id])];
  }
  store.save();
  changed();
  return true;
}

// another profile used: TyranWeb starts again in it (its tabs, as they were left)
function use(id) {
  if (!store.data.list.some((x) => x.id === id) || id === data.activeProfile) return false;
  store.data.active = id;
  store.flush();
  if (process.env.TYRAN_SHOT) return true; // (the headless tests: not started again)
  app.relaunch();
  for (const w of BrowserWindow.getAllWindows()) w.close();
  setTimeout(() => app.quit(), 300);
  return true;
}

// (at the start, before the sessions open: the site data of profiles deleted while in use)
function startup() {
  const left = [];
  for (const id of store.data.pendingDelete || []) {
    if (store.data.list.some((x) => x.id === id)) continue;
    try {
      fs.rmSync(partitionDir(id), { recursive: true, force: true });
    } catch {
      left.push(id);
    }
  }
  if ((store.data.pendingDelete || []).length !== left.length) {
    store.data.pendingDelete = left;
    store.save();
  }
}

module.exports = {
  list,
  create,
  rename,
  pickAvatar,
  clearAvatar,
  remove,
  use,
  startup,
  set onChange(fn) {
    changed = fn;
  },
};
