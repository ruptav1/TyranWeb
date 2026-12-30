'use strict';
const { JsonStore } = require('./store');

// Only these keys can reach Chromium. Never interpret user input as a switch.
const flags = [
  ['hardwareAcceleration', 'Tăng tốc phần cứng', 'Tắt để thử khắc phục lỗi hiển thị GPU. CPU có thể phải làm việc nhiều hơn.'],
  ['videoDecode', 'Giải mã video bằng phần cứng', 'Cho phép dùng GPU để giải mã video tương thích khi tăng tốc phần cứng bật.', 'disable-accelerated-video-decode'],
  ['overlayScrollbar', 'Thanh cuộn nổi', 'Hiển thị thanh cuộn đè trên nội dung ở các trang được hỗ trợ.'],
  ['backgroundTimers', 'Giảm tải tab nền', 'Giới hạn tần suất bộ đếm thời gian ở tab nền. Tắt có thể làm tăng mức tiêu thụ pin.', 'disable-background-timer-throttling'],
  ['quic', 'Giao thức QUIC', 'Cho phép kết nối HTTP/3. Thử tắt nếu mạng gặp lỗi khi tải trang.', 'disable-quic'],
  ['httpCache', 'Bộ nhớ đệm HTTP', 'Tắt để thử tải lại tài nguyên từ máy chủ. Có thể làm tăng lưu lượng mạng.', 'disable-http-cache'],
].map(([key, title, note, off]) => ({ key, title, note, off, initial: true }));

const config = [
  { key: 'omnibox.inline', initial: true, title: 'Tự điền địa chỉ', note: 'Hoàn thành phần còn lại của địa chỉ ngay khi gõ.' },
  { key: 'omnibox.delayMs', initial: 150, min: 50, max: 2000, title: 'Độ trễ gợi ý', note: 'Số mili giây chờ trước khi hỏi công cụ tìm kiếm.' },
  { key: 'omnibox.limit', initial: 10, min: 3, max: 20, title: 'Số gợi ý tối đa', note: 'Giới hạn danh sách kết quả dưới thanh địa chỉ.' },
  { key: 'tabs.groupPrefix', initial: '', maxLength: 32, title: 'Tiền tố nhóm tab', note: 'Dùng khi đặt tên tự động cho nhóm mới có nhiều tên miền. Để trống để dùng ngôn ngữ giao diện.' },
  { key: 'tabs.titleLength', initial: 500, min: 32, max: 1000, title: 'Độ dài tiêu đề tab', note: 'Giới hạn số ký tự khi nhận tiêu đề mới.' },
  { key: 'history.mergeMinutes', initial: 10, min: 0, max: 120, title: 'Gộp lượt truy cập', note: 'Gộp các lần mở liên tiếp cùng URL trong cùng tab trong số phút này. Nhập 0 để tắt.' },
];

function valid(def, value) {
  if (typeof value !== typeof def.initial) return false;
  if (typeof value === 'number') return Number.isInteger(value) && value >= def.min && value <= def.max;
  if (typeof value === 'string') return value.length <= def.maxLength && !/[\x00-\x1f\x7f]/.test(value);
  return true;
}

module.exports = function advanced(file) {
  const store = new JsonStore(file, {});
  const defs = [...flags, ...config];
  const values = Object.fromEntries(defs.map(d => [d.key, valid(d, store.data[d.key]) ? store.data[d.key] : d.initial]));
  const started = { ...values };
  const pending = () => flags.some(d => started[d.key] !== values[d.key]);
  function apply(app) {
    if (!started.hardwareAcceleration) app.disableHardwareAcceleration();
    for (const d of flags) if (d.off && !started[d.key]) app.commandLine.appendSwitch(d.off);
    const feature = started.overlayScrollbar ? 'enable-features' : 'disable-features';
    const previous = app.commandLine.getSwitchValue(feature);
    app.commandLine.appendSwitch(feature, [previous, 'OverlayScrollbar'].filter(Boolean).join(','));
  }
  function edit(page, key, value) {
    const list = page === 'flags' ? flags : page === 'config' ? config : null;
    if (!list) throw Error('Invalid page');
    if (key !== undefined) {
      const next = { ...values };
      if (key === null) {
        for (const d of list) next[d.key] = d.initial;
      } else {
        const def = list.find(d => d.key === key);
        if (!def || !valid(def, value)) throw Error('Invalid preference');
        next[key] = value;
      }
      store.data = next;
      store.flush();
      if (store.failures) {
        store.data = { ...values };
        throw Error('Write failed');
      }
      Object.assign(values, next);
    }
    return { rows: list.map(d => ({ ...d, value: values[d.key], pending: page === 'flags' && started[d.key] !== values[d.key] })), pending: page === 'flags' && pending() };
  }
  return { values, apply, edit, pending };
};
