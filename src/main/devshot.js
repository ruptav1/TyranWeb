'use strict';
// Developer helper, only loaded when TYRAN_SHOT is set: forwards renderer console errors,
// optionally runs a script in the shell, then saves a screenshot of the first window and quits.
//   TYRAN_SHOT=out.png TYRAN_SHOT_DELAY=5000 TYRAN_SHOT_JS="..." npm start   (TYRAN_SHOT_MOUSE=x,y to hover)
const fs = require('fs');
const { app, webContents } = require('electron');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

module.exports = function devshot() {
  const out = process.env.TYRAN_SHOT;
  const delay = Number(process.env.TYRAN_SHOT_DELAY) || 5000;
  // keep painting even when the test window is behind other windows
  app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
  app.commandLine.appendSwitch('disable-renderer-backgrounding');
  app.commandLine.appendSwitch('disable-background-timer-throttling');
  app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
  app.on('web-contents-created', (e, wc) => {
    wc.on('console-message', (ev) => {
      const level = ev.level ?? ev.details?.level;
      if (level === 'error' || level === 'warning' || level === 3 || level === 2) {
        console.log(`[${wc.getType()} console] ${ev.message} (${ev.sourceId || ''}:${ev.lineNumber || ''})`);
      }
    });
    wc.on('preload-error', (ev, p, err) => console.log('[preload-error]', p, err));
    wc.on('did-fail-load', (ev, code, desc, url) => console.log('[did-fail-load]', code, desc, url));
  });
  require('electron').ipcMain.handle('dev:audible', (e) => e.sender.isCurrentlyAudible());
  // what each process uses (CPU % since the last call, memory), with the pages in it: dev:metrics
  require('electron').ipcMain.handle('dev:metrics', () => {
    const pages = webContents.getAllWebContents().map((wc) => ({ pid: wc.getOSProcessId(), kind: wc.getType(), url: wc.getURL().slice(0, 70) }));
    return app.getAppMetrics().map((m) => ({ pid: m.pid, type: m.type, cpu: +m.cpu.percentCPUUsage.toFixed(1), mb: Math.round(m.memory.workingSetSize / 1024), pages: pages.filter((p) => p.pid === m.pid).map((p) => `${p.kind} ${p.url}`) }));
  });
  // mouse input sent the way the real mouse arrives (Chromium's input router, so frames of other sites
  // in the page get it too, as webview.sendInputEvent does not do): dev:mouse(wcId, [{ type:
  // 'mousePressed' | 'mouseMoved' | 'mouseReleased', x, y, buttons?, wait?, button?: 'back' | 'forward'... }])
  require('electron').ipcMain.handle('dev:mouse', async (e, wcId, events) => {
    const wc = webContents.fromId(wcId);
    if (!wc || wc.isDestroyed()) return 'no page';
    const dbg = wc.debugger;
    const own = !dbg.isAttached();
    if (own) dbg.attach('1.3');
    try {
      for (const ev of events) {
        const down = ev.type === 'mousePressed' || (ev.buttons ?? 0) > 0;
        const bits = { left: 1, right: 2, middle: 4, back: 8, forward: 16 }[ev.button || 'left'];
        await dbg.sendCommand('Input.dispatchMouseEvent', { type: ev.type, x: ev.x, y: ev.y, button: down || ev.type === 'mouseReleased' ? ev.button || 'left' : 'none', buttons: ev.type === 'mouseReleased' ? 0 : down ? bits : 0, clickCount: ev.type === 'mouseMoved' ? 0 : 1 });
        await sleep(ev.wait ?? 25);
      }
      return 'sent ' + events.length;
    } finally {
      if (own) dbg.detach();
    }
  });
  // the save box answered by the test, as a person would (Lưu ảnh thành…, Lưu trang…: main/saveas.js):
  // dev:saveAnswers([path, ...]) gives the names the next ones are answered with, in turn ('' = Hủy);
  // dev:saveAsked() → what each of them was opened with (title, name, the types listed)
  {
    const { dialog, ipcMain } = require('electron');
    const answers = [];
    const asked = [];
    const real = dialog.showSaveDialog.bind(dialog);
    dialog.showSaveDialog = async (...args) => {
      if (!answers.length) return real(...args);
      const o = args.find((a) => a && typeof a === 'object' && !a.webContents) || {};
      asked.push({ title: o.title, defaultPath: o.defaultPath, filters: (o.filters || []).map((f) => `${f.name} [${f.extensions.join(',')}]`) });
      const filePath = answers.shift();
      return filePath ? { canceled: false, filePath } : { canceled: true, filePath: '' };
    };
    ipcMain.handle('dev:saveAnswers', (e, list) => answers.push(...(list || []).map(String)));
    ipcMain.handle('dev:saveAsked', () => asked);
  }
  // the message boxes answered by the test (Đang tải {0} tệp: main/dlkeep.js): dev:boxAnswers([n, ...])
  // gives the buttons pressed in the next ones, in turn; each one asked is logged
  {
    const { dialog, ipcMain } = require('electron');
    const answers = [];
    const real = dialog.showMessageBox.bind(dialog);
    dialog.showMessageBox = async (...args) => {
      const o = args.find((a) => a && typeof a === 'object' && Array.isArray(a.buttons)) || {};
      if (!answers.length) return real(...args);
      const response = answers.shift();
      console.log('[shot-box]', JSON.stringify({ message: o.message, detail: o.detail, buttons: o.buttons, response }));
      return { response, checkboxChecked: false };
    };
    ipcMain.handle('dev:boxAnswers', (e, list) => answers.push(...(list || []).map(Number)));
  }
  // TYRAN_SHOT_MARK=<file>: written when a step says so (dev:mark), for a tool outside waiting on it
  require('electron').ipcMain.handle('dev:mark', (e, text = '') => process.env.TYRAN_SHOT_MARK && fs.writeFileSync(process.env.TYRAN_SHOT_MARK, String(text)));
  let done = false;
  app.on('browser-window-created', (e, win) => {
    if (done) return;
    done = true;
    win.webContents.once('did-finish-load', async () => {
      // TYRAN_SHOT_FOCUS=1: the shell acts as the focused window even when it is behind others
      if (process.env.TYRAN_SHOT_FOCUS) {
        try {
          win.webContents.debugger.attach('1.3');
          await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true });
        } catch (err) {
          console.log('[shot-focus]', err.message);
        }
      }
      await sleep(delay / 2);
      const steps = (process.env.TYRAN_SHOT_JS || '').split('||').filter(Boolean);
      for (const js of steps) {
        try {
          const r = await win.webContents.executeJavaScript(js, true);
          if (r !== undefined) console.log('[shot-js]', JSON.stringify(r).slice(0, 2000));
        } catch (err) {
          console.log('[shot-js error]', err.message);
        }
        await sleep(Number(process.env.TYRAN_SHOT_STEP) || 1200);
      }
      await sleep(delay / 2);
      // TYRAN_SHOT_WIN=last captures the most recently opened window instead of the first one
      const { BrowserWindow } = require('electron');
      const target = process.env.TYRAN_SHOT_WIN === 'last' ? BrowserWindow.getAllWindows().sort((a, b) => b.id - a.id)[0] : win;
      // TYRAN_SHOT_MOUSE=x,y moves a virtual pointer there first (to check hover styles)
      if (process.env.TYRAN_SHOT_MOUSE) {
        const [x, y] = process.env.TYRAN_SHOT_MOUSE.split(',').map(Number);
        target.webContents.sendInputEvent({ type: 'mouseMove', x, y });
        await sleep(500);
      }
      const img = await target.webContents.capturePage();
      fs.writeFileSync(out, img.toPNG());
      console.log('[shot] saved', out, `${webContents.getAllWebContents().length} webContents`);
      if (!process.env.TYRAN_SHOT_KEEP) app.quit();
    });
  });
};
