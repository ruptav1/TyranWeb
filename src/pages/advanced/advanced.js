import { api, boot, h, $ } from 'tyran://shared/page.js';

const flags = location.hostname === 'flags';
const status = $('[role=status]');
const search = $('#search');
const dialog = $('dialog');
const drafts = new Map();
let rows = [], modified = false;
const fold = s => s.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replaceAll('đ', 'd');

async function edit(...args) {
  try {
    const result = await api.invoke('advanced:edit', ...args);
    if (args[0] === null) drafts.clear();
    else if (args.length) drafts.delete(args[0]);
    rows = result.rows;
    $('aside').hidden = !result.pending;
    status.textContent = '';
    render();
  } catch {
    status.textContent = 'Không thể đọc hoặc lưu tùy chọn. Kiểm tra giá trị và quyền ghi rồi thử lại.';
  }
}

function row(d) {
  const changed = d.value !== d.initial;
  const reset = h('button', { class: 'undo', text: '↶', disabled: !changed, title: 'Đặt lại ' + d.title, onclick: () => edit(d.key, d.initial) });
  const attrs = { 'aria-label': d.title, id: d.key };
  let control;
  if (typeof d.initial === 'boolean') {
    control = h('select', attrs, ...[true, false].map(v => h('option', {
      text: (v ? 'Bật' : 'Tắt') + (v === d.initial ? ' · Mặc định' : ''), value: String(v), selected: v === d.value,
    })));
    control.onchange = () => edit(d.key, control.value === 'true');
  } else {
    const numeric = typeof d.initial === 'number';
    const input = h('input', { ...attrs, type: numeric ? 'number' : 'text', value: drafts.get(d.key) ?? d.value, min: d.min, max: d.max,
      maxlength: d.maxLength, required: numeric, placeholder: 'Mặc định' });
    const save = h('button', { text: 'Lưu', disabled: !drafts.has(d.key), class: 'primary' });
    const value = () => numeric ? input.valueAsNumber : input.value.trim();
    input.oninput = () => {
      save.disabled = value() === d.value;
      if (save.disabled) drafts.delete(d.key);
      else drafts.set(d.key, input.value);
      $('#reset').disabled = !drafts.size && !rows.some(item => item.value !== item.initial);
    };
    input.onkeydown = e => {
      if (e.key === 'Escape') { input.value = d.value; input.oninput(); }
    };

    control = h('form', { class: 'edit', onsubmit: e => {
      e.preventDefault();
      if (!save.disabled) edit(d.key, value());
    } }, input, save);
  }
  const hint = flags ? (d.pending ? 'Chờ khởi động lại' : '') :
    typeof d.initial + (d.min != null ? ' · ' + d.min + '–' + d.max + ' · mặc định ' + d.initial : '');
  return h('article', { class: changed ? 'changed' : '' },
    h('div', {}, h('strong', { text: d.title }), h('p', { text: d.note }), h('code', { text: d.key + (hint ? '  ·  ' + hint : '') })),
    h('div', { class: 'edit' }, control, reset));
}

function render() {
  const count = rows.filter(d => d.value !== d.initial).length;
  $('#filter').textContent = 'Đã đổi (' + count + ')';
  $('#filter').setAttribute('aria-pressed', String(modified));
  $('#reset').disabled = !count && !drafts.size;
  const query = fold(search.value.trim());
  const shown = rows.filter(d => (!modified || d.value !== d.initial) && fold([d.key, d.title, d.note].join(' ')).includes(query));
  $('section').replaceChildren(...(shown.length ? shown.map(row) : [h('p', { class: 'empty', text: 'Không có tùy chọn phù hợp.' })]));
}

function ask(title, note, action) {
  $('dialog strong').textContent = title;
  $('dialog p').textContent = note;
  $('dialog .primary').textContent = title;
  dialog.returnValue = '';
  dialog.onclose = () => { if (dialog.returnValue === 'ok') action(); };
  dialog.showModal();
}

await boot();
$('header code').textContent = 'tyran://' + location.hostname;
document.title = $('h1').textContent = flags ? 'Tính năng thử nghiệm' : 'Cấu hình nâng cao';
$('#intro').textContent = flags ? 'Các tùy chọn này có thể ảnh hưởng đến hiệu năng và độ ổn định của trình duyệt.' :
  'Thay đổi có hiệu lực ngay sau khi lưu. Các giá trị được dùng chung cho mọi hồ sơ.';
search.oninput = render;
$('#filter').onclick = () => { modified = !modified; render(); };
$('#reset').onclick = () => ask('Đặt lại tất cả', 'Khôi phục mọi tùy chọn trên trang này, kể cả các mục đang bị lọc.', () => edit(null));
$('#restart').onclick = () => ask('Khởi động lại', 'TyranWeb sẽ đóng mọi cửa sổ. Hãy lưu công việc trước khi tiếp tục.', async () => {
  if (!await api.invoke('advanced:restart')) status.textContent = 'Chưa thể khởi động lại. Hãy chờ các tệp tải xong rồi thử lại.';
});
window.addEventListener('focus', () => { if (!document.querySelector('.edit input:focus')) edit(); });
await edit();
