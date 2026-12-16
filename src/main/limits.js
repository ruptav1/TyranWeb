'use strict';
// Giới hạn tài nguyên (Settings → Chung → Hiệu năng), as Opera GX's GX Control does it where Chromium
// allows:
//  - RAM (limits.ram, MB; 0 none): TyranWeb's processes together (their working sets, as Task Manager
//    counts them) kept under it. Past it, each window's tab looked at longest ago falls asleep (never
//    the one shown, a pinned one, or one playing sound: ui/js/tabs.js), again every 10 seconds while
//    it is still past it.
//  - Mạng (limits.net, KB/s; 0 none): each tab at most that fast, as DevTools' "network throttling"
//    does it (Network.emulateNetworkConditions on the tab's page; session.enableNetworkEmulation slows
//    nothing in Electron 44): its page, its frames, and the files it downloads. yt-dlp's downloads
//    take it as --limit-rate (grab.js), and Tăng tốc độ tải stands aside meanwhile (its connections,
//    from here, would not have it: sessions.js). A tab whose DevTools are open is left to them.
//  - Ưu tiên tab đang xem (limits.cpu): the processes of tabs not shown and silent run at Windows'
//    "below normal" priority, so the tab looked at has the processor first; back to normal once off.
const os = require('os');
const { app, webContents } = require('electron');
const data = require('./data');

const now = () => data.settings.data.limits || {};
const BELOW = os.constants.priority.PRIORITY_BELOW_NORMAL;
const NORMAL = os.constants.priority.PRIORITY_NORMAL;

// ---------------------------------------------------------------- RAM
// MB used by TyranWeb's processes together
function usage() {
  let kb = 0;
  for (const m of app.getAppMetrics()) kb += m.memory?.workingSetSize || 0;
  return Math.round(kb / 1024);
}
let ramTimer = null;
function watchRam() {
  const mb = Number(now().ram) || 0;
  if (!mb) {
    clearInterval(ramTimer);
    ramTimer = null;
    return;
  }
  if (ramTimer) return;
  ramTimer = setInterval(() => {
    const limit = Number(now().ram) || 0;
    if (!limit) return watchRam();
    const used = usage();
    if (used <= limit) return;
    for (const wc of webContents.getAllWebContents()) if (!wc.isDestroyed() && wc.getURL().startsWith('tyran://app/')) wc.send('limits:over', { used, limit });
  }, 10e3);
  ramTimer.unref?.();
}

// ---------------------------------------------------------------- network
const throttled = new Set(); // tabs whose page is slowed (their debugger is ours)
const netLimit = () => Math.max(0, Number(now().net) || 0); // (KB/s, 0 none)
async function throttleTab(wc) {
  if (!wc || wc.isDestroyed() || wc.getType() !== 'webview') return;
  const kbs = netLimit();
  const dbg = wc.debugger;
  if (!kbs || wc.isDevToolsOpened()) {
    if (!throttled.delete(wc)) return;
    try {
      await dbg.sendCommand('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
      await dbg.sendCommand('Network.disable');
    } catch {
      /* gone */
    }
    try {
      dbg.detach();
    } catch {
      /* gone */
    }
    return;
  }
  if (!throttled.has(wc)) {
    if (dbg.isAttached()) return; // (someone else's for now, as Lưu trang's whole-page picture: next round)
    try {
      dbg.attach('1.3');
    } catch {
      return;
    }
    throttled.add(wc);
    dbg.once('detach', () => throttled.delete(wc));
    wc.once('destroyed', () => throttled.delete(wc));
  }
  try {
    // (the page keeps no copies of what it gets for us: no buffers)
    await dbg.sendCommand('Network.enable', { maxTotalBufferSize: 0, maxResourceBufferSize: 0, maxPostDataSize: 0 });
    await dbg.sendCommand('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: kbs * 1024, uploadThroughput: kbs * 1024 });
  } catch {
    /* gone */
  }
}
const tabs = () => webContents.getAllWebContents().filter((wc) => !wc.isDestroyed() && wc.getType() === 'webview');
let netTimer = null;
let netShown = 0; // (the limit the tabs have)
function watchNet() {
  const kbs = netLimit();
  if (kbs !== netShown || !kbs) {
    netShown = kbs;
    for (const wc of kbs ? tabs() : [...throttled]) throttleTab(wc);
  }
  if (kbs && !netTimer) {
    // (new tabs, and tabs another debugger had a moment ago, or whose DevTools were closed)
    netTimer = setInterval(() => {
      for (const wc of tabs()) if (!throttled.has(wc) || wc.isDevToolsOpened()) throttleTab(wc);
    }, 3e3);
    netTimer.unref?.();
  } else if (!kbs && netTimer) {
    clearInterval(netTimer);
    netTimer = null;
  }
}
// a new tab: slowed from its first page on
function adopt(wc) {
  if (netLimit()) setImmediate(() => throttleTab(wc));
}

// ---------------------------------------------------------------- the tab looked at first
const shown = new Map(); // window's webContents id -> webContents ids of its tabs shown
const lowered = new Set(); // processes set below normal
function prioritize() {
  const on = !!now().cpu;
  const keep = new Set();
  const low = new Set();
  if (on) {
    const visible = new Set([...shown.values()].flat());
    for (const wc of webContents.getAllWebContents()) {
      if (wc.isDestroyed() || wc.getType() !== 'webview') continue;
      const pid = wc.getOSProcessId();
      if (!pid) continue;
      if (visible.has(wc.id) || wc.isCurrentlyAudible() || !wc.hostWebContents) keep.add(pid);
      else low.add(pid);
    }
  }
  for (const pid of low) {
    if (keep.has(pid) || lowered.has(pid)) continue;
    try {
      os.setPriority(pid, BELOW);
      lowered.add(pid);
    } catch {
      /* gone */
    }
  }
  for (const pid of [...lowered]) {
    if (low.has(pid) && !keep.has(pid)) continue;
    try {
      os.setPriority(pid, NORMAL);
    } catch {
      /* gone */
    }
    lowered.delete(pid);
  }
}
let cpuTimer = null;
function watchCpu() {
  if (now().cpu && !cpuTimer) {
    cpuTimer = setInterval(prioritize, 5e3);
    cpuTimer.unref?.();
  } else if (!now().cpu && cpuTimer) {
    clearInterval(cpuTimer);
    cpuTimer = null;
  }
  prioritize();
}
function setShown(host, ids) {
  shown.set(host.id, (Array.isArray(ids) ? ids : []).map(Number).filter(Boolean));
  if (!host.__limitsHooked) {
    host.__limitsHooked = true;
    host.once('destroyed', () => shown.delete(host.id));
  }
  if (now().cpu) prioritize();
}

// at start, and whenever the settings change
function apply() {
  watchRam();
  watchNet();
  watchCpu();
}

module.exports = { apply, usage, netLimit, setShown, adopt };
