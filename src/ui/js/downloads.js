// Downloads: toolbar button with a progress ring + a popover with recent downloads.
import { api, h, esc, fmtBytes } from './util.js';
import { S } from './state.js';
import { createTab, hasIncognito } from './tabs.js';
import { openPopover, closePopover, isPopoverOpen, toast } from './menus.js';
import { icon } from 'tyran://shared/icons.js';
import { t } from 'tyran://shared/i18n.js';

let button = null;
let pop = null;

// The row's colour: none while downloading, yellow paused, green done, red cancelled, failed or with
// a threat in it (Kiểm tra tệp tải về: main/filescan.js)
// (a threat by Defender, or by 3 or more of VirusTotal's vendors, as main/filescan.js counts it)
const flagged = (d) => ['threat', 'removed'].includes(d.scan?.state) || (d.scan?.vt?.stats?.malicious || 0) >= 3;
function tone(d) {
  if (d.state === 'progressing') return d.paused ? 'paused' : '';
  if (d.state === 'completed') return flagged(d) ? 'bad' : 'done';
  return 'bad';
}
// Defender's verdict, then VirusTotal's count (vendors calling it malicious, of those that judged it)
function scanText(s) {
  const st = s?.vt?.state === 'done' ? s.vt.stats || {} : null;
  const judged = st ? ['malicious', 'suspicious', 'undetected', 'harmless'].reduce((n, k) => n + (st[k] || 0), 0) : 0;
  return [defenderText(s), judged ? `VirusTotal ${st.malicious || 0}/${judged}` : ''].filter(Boolean).join(' · ');
}
function defenderText(s) {
  switch (s?.state) {
    case 'queued':
    case 'scanning':
      return t('Đang kiểm tra…');
    case 'clean':
      return t('An toàn');
    case 'threat':
      return s.threat ? t('Có mã độc: {0}', s.threat) : t('Có mã độc');
    case 'removed':
      return s.threat ? t('Đã chặn: {0}', s.threat) : t('Đã chặn');
    case 'unavailable':
    case 'error':
      return t('Không kiểm tra được');
  }
  return '';
}

export function downloadsButton() {
  button = h('button', { class: 'icon-btn dl-btn', title: t('Tải xuống (Ctrl+J)') });
  button.addEventListener('click', () => showPopover(button));
  renderButton();
  return button;
}

function activeDownloads() {
  return [...S.downloads.values()].filter((d) => d.state === 'progressing');
}

function renderButton() {
  if (!button) return;
  const act = activeDownloads();
  // (a comic chapter counts its pictures, not its bytes)
  const files = act.filter((d) => d.unit !== 'pages');
  const total = files.reduce((a, d) => a + (d.totalBytes || 0), 0);
  const got = files.reduce((a, d) => a + (d.receivedBytes || 0), 0);
  let p = total ? got / total : 0;
  const chapters = act.filter((d) => d.unit === 'pages');
  if (chapters.length) p = (p * files.length + chapters.reduce((a, d) => a + (d.pagesTotal ? d.pagesDone / d.pagesTotal : 0), 0)) / act.length;
  if (!p && act.length) p = 0.15;
  const C = 2 * Math.PI * 10;
  button.classList.toggle('busy', act.length > 0);
  button.innerHTML =
    icon('download', 17) +
    (act.length
      ? `<svg class="dl-ring" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" stroke-dasharray="${(C * p).toFixed(1)} ${C.toFixed(1)}"/></svg><span class="dl-count">${act.length}</span>`
      : '');
}

// a comic chapter (Tải truyện tranh: main/manga.js): its pictures, done of all, and those that failed
export function pagesStatus(d) {
  const failed = d.pagesFailed ? t('{0} ảnh lỗi', d.pagesFailed) : '';
  if (d.state === 'progressing') return [`${d.pagesTotal ? Math.round((d.pagesDone / d.pagesTotal) * 100) : 0}%`, t('{0}/{1} ảnh', d.pagesDone || 0, d.pagesTotal || 0), failed].filter(Boolean).join(' · ');
  if (d.state === 'completed') return [t('Hoàn tất · {0} ảnh', d.pagesDone || 0), d.totalBytes ? fmtBytes(d.totalBytes) : '', failed].filter(Boolean).join(' · ');
  if (d.state === 'cancelled') return t('Đã hủy');
  return [t('Thất bại'), failed].filter(Boolean).join(' · ');
}

function statusText(d) {
  if (d.unit === 'pages') return pagesStatus(d);
  if (d.state === 'progressing') {
    const pct = d.totalBytes ? Math.round((d.receivedBytes / d.totalBytes) * 100) + '% · ' : '';
    // (how fast, over how many connections: Tăng tốc độ tải, main/dlfast.js)
    const pace = [d.speed > 0 && !d.paused ? `${fmtBytes(d.speed)}/s` : '', d.parts > 1 && !d.paused ? t('{0} kết nối', d.parts) : ''].filter(Boolean).join(' · ');
    return `${d.paused ? t('Tạm dừng · ') : ''}${pct}${fmtBytes(d.receivedBytes)}${d.totalBytes ? ' / ' + fmtBytes(d.totalBytes) : ''}${pace ? ' · ' + pace : ''}`;
  }
  if (d.state === 'completed') return [t('Hoàn tất · {0}', fmtBytes(d.totalBytes || d.receivedBytes)), scanText(d.scan)].filter(Boolean).join(' · ');
  if (d.state === 'cancelled') return t('Đã hủy');
  return [t('Thất bại'), scanText(d.scan)].filter(Boolean).join(' · ');
}

function row(d) {
  const pages = d.unit === 'pages';
  const pct = pages ? (d.pagesTotal ? (d.pagesDone / d.pagesTotal) * 100 : 0) : d.totalBytes ? (d.receivedBytes / d.totalBytes) * 100 : 0;
  const actions = [];
  if (d.state === 'progressing') {
    if (!pages) actions.push(d.paused ? ['resume', 'play', t('Tiếp tục')] : ['pause', 'pause', t('Tạm dừng')]);
    actions.push(['cancel', 'x', t('Hủy')]);
  } else if (d.state === 'completed') {
    if (d.scan?.state === 'threat') actions.push(['quarantine', 'trash', t('Cách ly')]);
    if (d.scan) actions.push(['result', 'shield', t('Kết quả kiểm tra')]);
    if (d.scan?.state !== 'removed') actions.push(['show', 'folder', t('Mở thư mục')]);
  } else if (!flagged(d)) {
    actions.push(['retry', 'reload', t('Thử lại')]); // (not one Defender stopped)
  }
  const ic = d.state === 'progressing' ? (d.paused ? 'pause' : 'download') : d.state !== 'completed' ? 'x' : flagged(d) ? 'warn' : 'check';
  // (a finished one can be dragged out: into a page, onto the tabs, into a folder)
  const drag = d.state === 'completed' && d.scan?.state !== 'removed' && d.scan?.state !== 'threat';
  return `<div class="dl-row ${d.state} ${tone(d)}" data-id="${esc(d.id)}"${drag ? ` draggable="true" title="${esc(t('Kéo vào trang web, thanh tab hoặc thư mục'))}"` : ''}>
    <span class="dl-file">${icon(ic, 16)}</span>
    <span class="dl-info"><span class="dl-name" title="${esc(d.path || d.filename)}">${esc(d.label || d.filename)}</span>
      <span class="dl-status">${esc(statusText(d))}</span>
      ${d.state === 'progressing' ? `<span class="dl-bar"><i style="width:${pct.toFixed(1)}%"></i></span>` : ''}</span>
    <span class="dl-actions">${actions.map(([a, ic, t]) => `<button class="icon-btn" data-act="${a}" title="${t}">${icon(ic, 15)}</button>`).join('')}</span>
  </div>`;
}

async function showPopover(anchor) {
  const list = await api.invoke('downloads:list');
  for (const d of list) if (!S.downloads.has(d.id)) S.downloads.set(d.id, d);
  const body = h('div', { class: 'dl-pop' });
  const render = () => {
    const items = [...S.downloads.values()].sort((a, b) => (b.startTime || 0) - (a.startTime || 0)).slice(0, 7);
    body.innerHTML = `<div class="pop-head"><span class="pop-head-ico">${icon('download', 18)}</span><b>${t('Tải xuống gần đây')}</b></div>
      <div class="dl-list">${items.length ? items.map(row).join('') : t('<div class="empty-note">Chưa có gì được tải xuống ✿</div>')}</div>
      <div class="pop-foot"><button class="btn ghost small" data-all>${t('Xem tất cả')}</button></div>`;
  };
  render();
  // a finished download dragged out: the file itself, as File Explorer gives one (main/sessions.js
  // downloadDrag). The popover goes at once: its backdrop over the page would take the drop.
  body.addEventListener('dragstart', (e) => {
    const rowEl = e.target.closest('.dl-row[draggable="true"]');
    if (!rowEl) return;
    e.preventDefault();
    api.invoke('downloads:drag', rowEl.dataset.id).then(told, () => {});
    closePopover();
  });
  body.addEventListener('click', async (e) => {
    if (e.target.closest('[data-all]')) {
      closePopover();
      createTab({ url: 'tyran://downloads/' });
      return;
    }
    const btn = e.target.closest('[data-act]');
    const rowEl = e.target.closest('.dl-row');
    if (!rowEl) return;
    const id = rowEl.dataset.id;
    const d = S.downloads.get(id);
    if (btn?.dataset.act === 'result') {
      closePopover();
      createTab({ url: 'tyran://scan/?id=' + encodeURIComponent(id) });
    } else if (btn?.dataset.act === 'retry' && d?.unit === 'pages') {
      // (a comic chapter: its page opened again, to download it from there)
      closePopover();
      createTab({ url: d.url });
    } else if (btn) told(await api.invoke('downloads:action', id, btn.dataset.act));
    else if (d?.state === 'completed') told(await api.invoke('downloads:action', id, 'open'));
  });
  pop = { render };
  openPopover(body, anchor, { align: 'end', onClose: () => (pop = null), focus: false });
}

// what an action came back with, told
function told(r) {
  if (r === 'missing') toast(t('Không tìm thấy file (có thể đã bị xóa/di chuyển)'), { icon: 'warn' });
  if (r === 'threat') toast(t('Tệp này có mã độc nên không được mở'), { icon: 'warn' });
}

export function openDownloadsPopover() {
  if (button && button.isConnected && button.offsetParent) showPopover(button);
  else createTab({ url: 'tyran://downloads/' });
}

export function initDownloads() {
  api.invoke('downloads:list').then((list) => {
    for (const d of list) S.downloads.set(d.id, d);
    renderButton();
  });
  api.on('downloads:update', (d) => {
    // downloads started in private windows only show up in private windows
    if (d.private && !hasIncognito()) return;
    const isNew = !S.downloads.has(d.id);
    S.downloads.set(d.id, d);
    renderButton();
    if (pop && isPopoverOpen()) pop.render();
    if (isNew && d.state === 'progressing' && d.unit !== 'pages') {
      toast(t('Đang tải xuống: {0}', d.filename), { icon: 'download' });
      button?.classList.add('bump');
      setTimeout(() => button?.classList.remove('bump'), 600);
    }
  });
  api.on('downloads:done', (d) => {
    if (d.private && !hasIncognito()) return;
    toast(t('Đã tải xong: {0}', d.label || d.filename), { icon: 'check', action: { label: t('Mở'), run: () => api.invoke('downloads:action', d.id, 'open').then(told) } });
  });
  // (a download just done: its result page, from main/filescan.js)
  api.on('scan:open', (id) => createTab({ url: 'tyran://scan/?id=' + encodeURIComponent(String(id)) }));
  api.on('downloads:threat', (d) => {
    if (d.private && !hasIncognito()) return;
    const name = d.scan?.threat || '?';
    if (d.scan?.state === 'removed') toast(t('Windows Defender đã chặn {0} ({1})', d.filename, name), { icon: 'warn' });
    else toast(t('Có mã độc trong {0} ({1})', d.filename, name), { icon: 'warn', action: { label: t('Cách ly'), run: () => api.invoke('downloads:action', d.id, 'quarantine') } });
  });
  api.on('downloads:changed', async () => {
    const list = await api.invoke('downloads:list');
    S.downloads = new Map(list.map((d) => [d.id, d]));
    renderButton();
    if (pop && isPopoverOpen()) pop.render();
  });
}
