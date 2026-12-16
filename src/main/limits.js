'use strict';
// Giới hạn tài nguyên (Settings → Chung → Hiệu năng), as Opera GX's GX Control does it where Chromium
// allows:
//  - RAM (limits.ram, MB; 0 none): TyranWeb's processes together (their working sets, as Task Manager
//    counts them) kept under it. Past it, each window's tab looked at longest ago falls asleep (never
//    the one shown, a pinned one, or one playing sound: ui/js/tabs.js), again every 10 seconds while
//    it is still past it.
//  - Mạng (limits.net, KB/s; 0 none): Chromium's network emulation, the throughput DevTools' "network
//    throttling" sets, in the sessions pages and downloads use (tabs, incognito tabs, the wallpaper
//    store); yt-dlp's downloads take it as --limit-rate (grab.js), and Tăng tốc độ tải stands aside
//    meanwhile (several connections would each have it: sessions.js).
//  - Ưu tiên tab đang xem (limits.cpu): the processes of tabs not shown and silent run at Windows'
//    "below normal" priority, so the tab looked at has the processor first; back to normal once off.
const os = require('os');
const { app, session, webContents } = require('electron');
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
const throttled = new Set();
function sessions() {
  const s = require('./sessions');
  return [s.browsing(), session.fromPartition(s.PRIVATE_PARTITION), session.fromPartition('persist:tyran-store')].filter(Boolean);
}
function throttle(ses) {
  const kbs = Number(now().net) || 0;
  if (kbs > 0) {
    ses.enableNetworkEmulation({ latency: 0, downloadThroughput: kbs * 1024, uploadThroughput: kbs * 1024 });
    throttled.add(ses);
  } else if (throttled.has(ses)) {
    ses.disableNetworkEmulation();
    throttled.delete(ses);
  }
}
const netLimit = () => Math.max(0, Number(now().net) || 0); // (KB/s, 0 none)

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
  for (const ses of sessions()) throttle(ses);
  watchCpu();
}

module.exports = { apply, usage, netLimit, setShown, throttle };
