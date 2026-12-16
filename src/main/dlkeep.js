'use strict';
// Closing TyranWeb while files are still downloading (its last window closed, or Thoát): asked first
// (Settings → Chung → Tải xuống, general.downloadAskQuit). Chạy nền: the windows close (their tabs
// kept as on quitting) and TyranWeb stays in the notification area until the files are done, then
// quits; opened again from there (or started again) as it was. Thoát và hủy tải: it quits, the
// downloads stop. Hủy: nothing closes.
const path = require('path');
const { app, dialog, Tray, Menu, Notification } = require('electron');
const data = require('./data');
const { t } = require('./i18n');

const ICON = path.join(__dirname, '..', '..', 'assets', 'icon', 'icon.png');
let confirmed = false; // (the user chose to quit as it is: not asked again)
let parked = false; // (the windows closed, the downloads going on)
let asking = false;
let tray = null;
let watch = null;
let reopen = () => {};
const active = () => require('./sessions').activeDownloads();
const windows = () => require('./windows');
const log = (...a) => process.env.TYRAN_SHOT && console.log('[dlkeep]', ...a); // (the headless tests)

// 'background' | 'quit' | 'stay', or 'none' when there is nothing to ask
async function ask(win) {
  const list = active();
  if (!list.length || confirmed || parked || data.settings.data.general.downloadAskQuit === false) return 'none';
  if (asking) return 'stay';
  asking = true;
  try {
    const names = list
      .slice(0, 6)
      .map((d) => `• ${d.filename}`)
      .join('\n');
    const { response } = await dialog.showMessageBox(win && !win.isDestroyed() ? win : undefined, {
      type: 'warning',
      title: 'TyranWeb',
      message: t('Đang tải {0} tệp', list.length),
      detail: names + (list.length > 6 ? '\n…' : ''),
      buttons: [t('Chạy nền'), t('Thoát và hủy tải'), t('Hủy')],
      defaultId: 0,
      cancelId: 2,
      noLink: true,
    });
    log('answered', response);
    return ['background', 'quit', 'stay'][response] || 'stay';
  } finally {
    asking = false;
  }
}
function act(choice) {
  if (choice === 'background') park();
  else if (choice === 'quit') {
    confirmed = true;
    app.quit();
  }
}
const wanted = () => !confirmed && !parked && data.settings.data.general.downloadAskQuit !== false && active().length > 0;

// a window closing (main/windows.js): the last one, while downloading, waits for the user's answer
function closing(win, e) {
  if (!wanted() || windows().windows.size > 1) return false;
  e.preventDefault();
  ask(win).then(act, () => {});
  return true;
}
// TyranWeb quitting (main.js before-quit): the same
function quitting(e) {
  if (!wanted()) return false;
  e.preventDefault();
  const front = [...windows().windows.values()].map((w) => w.win).find((w) => !w.isDestroyed() && w.isFocused()) || [...windows().windows.values()][0]?.win;
  ask(front).then(act, () => {});
  return true;
}

// ---- in the background
function park() {
  parked = true;
  log('parked with', active().length, 'downloads');
  const w = windows();
  w.saveSession({ fresh: true });
  w.recordAll();
  w.setQuitting(true);
  showTray();
  for (const entry of [...w.windows.values()]) if (!entry.win.isDestroyed()) entry.win.close();
  clearInterval(watch);
  watch = setInterval(check, 2000);
}
function showTray() {
  if (!tray) {
    tray = new Tray(ICON);
    tray.on('click', () => unpark());
  }
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: t('Mở TyranWeb'), click: () => unpark() },
      { type: 'separator' },
      {
        label: t('Thoát'),
        click: () => {
          confirmed = true;
          app.quit();
        },
      },
    ])
  );
  check();
}
let doneAt = 0;
function check() {
  if (!parked) return;
  const n = active().length;
  tray?.setToolTip(n ? t('TyranWeb đang tải {0} tệp', n) : 'TyranWeb');
  if (n) return void (doneAt = 0);
  // (all done: told, then TyranWeb quits a little later, its scans of the files under way)
  if (!doneAt) {
    doneAt = Date.now();
    try {
      if (Notification.isSupported()) new Notification({ title: 'TyranWeb', body: t('Đã tải xong'), icon: ICON }).show();
    } catch {
      /* (no notifications) */
    }
  }
  if (Date.now() - doneAt > 15000) {
    log('all done: quitting');
    confirmed = true;
    app.quit();
  }
}
// back: the windows open again as they were
function unpark(url = null) {
  if (!parked) return false;
  parked = false;
  clearInterval(watch);
  tray?.destroy();
  tray = null;
  windows().setQuitting(false);
  reopen(url);
  log('back:', windows().windows.size, 'windows');
  return true;
}

function init(o) {
  reopen = o.reopen;
}

module.exports = { init, closing, quitting, unpark, parked: () => parked };
