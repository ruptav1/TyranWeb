# TyranWeb ✿

Trình duyệt web chủ đề **anime 2000–2010**, giao diện tối giản và **tùy biến được gần như mọi thứ**.
Xây trên Electron (Chromium), nên các trang web hiển thị giống Chrome/Edge.

![logo](../src/shared/logo.svg)

| | |
|---|---|
| ![Tab mới — CLANNAD](screenshots/newtab-clannad.png) | ![Tab mới — Shakugan no Shana (tối)](screenshots/newtab-shana-dark.png) |
| ![Chế độ Lobby — AIR](screenshots/lobby-air.png) | ![Tab dọc, cài đặt hình nền — AIR](screenshots/layout-air-vertical.png) |
| ![Duyệt web](screenshots/browsing.png) | ![Menu chuột phải](screenshots/context-menu.png) |

## Chạy thử

Cần Node.js 20+ (đã thử với Node 26, Electron 44.7.2).

```bash
npm install
npm start
```

Sau khi đổi phiên bản Electron, `npm install` ở máy này không tự tải Electron về; chạy thêm
`node node_modules/electron/install.js`.

Đóng gói thành bộ cài `.exe` cho Windows (tạo trong thư mục `dist/`):

```bash
npm run dist
```

Bản chạy ngay không cần cài: `dist/win-unpacked/TyranWeb.exe` (tạo bằng `npx electron-builder --win dir`).
Nếu `npm run dist` đứng yên sau dòng `downloaded … nsis`, xóa thư mục `%LOCALAPPDATA%\electron-builder\Cache` rồi chạy lại.

Tạo lại icon từ `src/shared/logo.svg`: `npm run icon`. Tối ưu lại ảnh nền: `npm run wallpapers` (cần đặt ảnh gốc vào `assets/wallpapers/_raw/`, danh sách ảnh và link tải nằm trong `_picks.json`; ảnh được thu về rộng tối đa 3840px).

Hồ sơ riêng (portable / thử nghiệm) — dữ liệu được lưu vào thư mục bạn chọn (PowerShell):

```powershell
$env:TYRAN_PROFILE = "D:\TyranProfile"; npm start
```

### Thử không cần nhìn cửa sổ (`src/main/devshot.js`)

Chỉ nạp khi có biến `TYRAN_SHOT`: chạy đoạn JS trong giao diện, chụp cửa sổ ra file PNG rồi thoát.

```bash
TYRAN_PROFILE=<thư mục> TYRAN_SHOT=out.png TYRAN_SHOT_JS="bước 1||bước 2" npx electron .
```

- Các bước JS cách nhau bằng `||`, nên trong đoạn JS không được có `||` (dùng `??` hoặc toán tử ba ngôi).
- `TYRAN_SHOT_DELAY` (ms) chờ trước khi chụp, `TYRAN_SHOT_MOUSE=x,y` đưa chuột tới, `TYRAN_SHOT_WIN=last` chụp cửa sổ mở sau cùng.
- Bấm, kéo chuột trong một tab như chuột thật (tới được cả khung của trang khác bên trong trang, `webview.sendInputEvent` thì không):
  `await tyran.invoke('dev:mouse', tab.wcId, [{ type: 'mousePressed', x, y }, { type: 'mouseMoved', x, y, buttons: 1 }, { type: 'mouseReleased', x, y }])`; `button: 'back'` / `'forward'` cho nút phụ.
- Trả lời sẵn hộp thoại lưu tệp (Lưu ảnh thành…, Lưu trang…, loại chọn ở menu phụ khi bật hỏi nơi lưu) như người bấm: `await tyran.invoke('dev:saveAnswers', ['D:/thử/a.webp', ''])` (chuỗi rỗng là bấm Hủy), rồi `await tyran.invoke('dev:saveAsked')` xem mỗi lần hộp mở ra với tên và các loại tệp nào.
- `TYRAN_TIMING=1` in các mốc thời gian lúc khởi động.
- `TYRAN_UPDATE_API`, `TYRAN_VT_API`, `TYRAN_VT_RATE`, `TYRAN_VT_POLL` trỏ phần cập nhật và VirusTotal sang máy chủ giả; chỉ có tác dụng khi có `TYRAN_SHOT`.
- Khi thử tải xuống, đặt `general.downloadDir` trong `settings.json` của hồ sơ thử sang một thư mục nháp.

## Tính năng trình duyệt

- **Tab**: kéo thả để sắp xếp (kéo quá đầu hay cuối thì tab nhích thêm như lò xo, thả ra trượt êm vào chỗ), kéo ra thành cửa sổ mới hoặc thả sang cửa sổ khác, ghim, tắt tiếng, nhân đôi, mở lại tab vừa đóng, tab ngủ để tiết kiệm RAM (tab ghim không ngủ), video ở tab mở nền (Cài đặt → Chung → Tab → **Video ở tab mở nền**: mặc định **Chờ tới khi mở tab** như Chrome — tab mở bằng chuột giữa, Ctrl+bấm hay Mở trong tab nền vẫn tải trang, nhưng video và âm thanh của nó, cả trong khung nhúng, chỉ phát khi tab được mở lần đầu; hoặc **Phát ngay**: `src/main/bgmedia.js`, `src/preload/bgmedia.js`), khôi phục phiên làm việc cũ, tab và cửa sổ ẩn danh. Mỗi tab giữ danh sách quay lại / tiến tới cả sau khi khởi động lại. Hai nút phụ bên hông chuột quay lại / tiến tới trên mọi trang, cả trong khung nhúng của trang (`src/preload/webview.js` báo cho tab; lệnh của Windows cho phím Back / Forward vẫn chạy, mỗi lần bấm chỉ một bước: `sideNav` trong `src/ui/js/tabs.js`).
- **Chọn nhiều tab**: Ctrl + bấm thêm / bỏ một tab (tab đang xem tính là đã chọn), Shift + bấm chọn liền từ tab chọn trước tới tab này trong cùng hàng. Chuột phải vào một tab đã chọn mở menu cho cả nhóm đã chọn: gộp thành nhóm, thêm vào nhóm có sẵn, bỏ khỏi nhóm, tải lại, ghim, tắt tiếng, cho ngủ, chuyển sang cửa sổ mới, đóng. Bấm thường thì bỏ chọn.
- **Nhóm tab trên thanh tab** (`src/ui/js/tabs.js`, phần `tab groups`): mỗi tab có `group` (id của một nhóm trong `T.groups`: `{ id, name, color }`); tab của một nhóm luôn đứng liền nhau (`normalize()`), tab ghim không vào nhóm, nhóm hết tab thì mất. Trên thanh tab mỗi nhóm là một viên (`.tab-group`: 3 biểu tượng đầu, tên, số tab, màu); tên tự đặt là tên trang nếu mọi tab cùng một trang, không thì "Nhóm n". Bấm vào tab của nhóm thì hiện hàng tab của nhóm dưới thanh tab (`#groupbar`, có nút + riêng), viên đang mở nối liền xuống hàng đó (`T.openGroup`); bấm viên đang mở thì cất hàng đi. Tab dọc: nhóm là một thư mục, mở một nhóm một lúc. Chuột phải vào viên: màu, đổi tên, tab mới trong nhóm, tách nhóm, chuyển nhóm sang cửa sổ mới, đóng nhóm. Đóng nhóm thì nhóm vào Lịch sử → Nhóm tab (`winhistory:addGroup`), mở lại thì về thành nhóm trong cửa sổ dùng gần nhất. Kéo: viên kéo cả nhóm; tab thả vào giữa viên thì vào nhóm; tab trong hàng nhóm kéo lên thanh tab thì ra khỏi nhóm, tab ở thanh tab kéo xuống hàng nhóm thì vào nhóm. Kéo cả một cửa sổ (từ 2 tab không nhóm trở lên) thả vào thanh tab của cửa sổ khác thì các tab đó thành một nhóm (`tabs:adopt` với `whole`); nhóm nào đi cùng tab sang cửa sổ khác thì vẫn là nhóm đó. Tab mở từ liên kết trong tab của nhóm thì vào nhóm đó. Đóng một tab trong nhóm thì quay về tab của nhóm vừa xem gần nhất (`seenAt`, đặt khi chuyển tab), không phải tab đứng đầu. Nhóm (tên, màu) lưu cùng phiên (`session:update`) và trong Lịch sử → Nhóm tab khi đóng cửa sổ.
- **Thanh địa chỉ**: gợi ý từ tab đang mở, dấu trang, lịch sử và công cụ tìm kiếm; gõ không dấu, không cần đúng thứ tự từ; trang mở nhiều và gần đây lên trước. Google, Bing, DuckDuckGo, Brave, Cốc Cốc hoặc URL tự đặt, và **Kết quả tìm kiếm ở** một quốc gia chọn trước.
- **Dấu trang**: thanh dấu trang (luôn hiện, chỉ ở tab mới, hoặc tắt), thư mục, trang quản lý, nhập/xuất HTML (đọc được file xuất từ Chrome/Edge/Firefox).
- **Lịch sử**: tìm không dấu và `site:`, lọc theo khoảng thời gian, xem theo thời gian, theo trang web hoặc theo tab, xóa mọi mục khớp với từ đang tìm. Các mục riêng: **Nhóm tab** (tab của mỗi cửa sổ lúc đóng, mở lại được cả nhóm; và nhóm tab đã đóng, có chấm màu và tên, mở lại thành nhóm), **Đã quét** (file tải về đã kiểm tra), **Tab tự mở**, và **lịch sử ẩn danh** (tắt sẵn; lưu riêng, mã hóa, có thể đặt PIN 4 hoặc 6 số).
- **Hồ sơ** (Cài đặt → Hồ sơ): mỗi hồ sơ có đăng nhập, cookie, dữ liệu trang web, lịch sử, dấu trang và tab riêng; cài đặt, hình nền, tiện ích, tải xuống và ghi chú dùng chung. Đổi hồ sơ thì app khởi động lại.
- **Chuyển dữ liệu từ trình duyệt khác** (Cài đặt → Hồ sơ): tìm Chrome, Edge, Brave, Cốc Cốc, Vivaldi, Opera, Yandex, Firefox, LibreWolf, Waterfox, Floorp, Zen… trên máy và chép dấu trang, lịch sử, đăng nhập đọc được sang một hồ sơ mới. Cookie khóa bằng App-Bound Encryption (v20) của Chrome/Edge/Brave/Cốc Cốc mới thì không chép được, app báo rõ.
- **Tải xuống**: tạm dừng / tiếp tục / hủy, kéo file đã tải ra trang web, lên thanh tab hoặc vào thư mục. File chạy được và file nén chứa file chạy được quét bằng Windows Defender, rồi tra VirusTotal nếu bạn dán API key của mình; kết quả hiện ở tab **Kết quả kiểm tra**.
  - **Tăng tốc độ tải** (Cài đặt → Chung → Tải xuống, mặc định bật; **Số kết nối mỗi tệp** 4 / 8 / 16): file từ 2 MB, máy chủ cho tải từng đoạn (trả 206 cho `Range`), được TyranWeb tự tải bằng nhiều kết nối cùng lúc (`src/main/dlfast.js`) thay cho Chromium: dòng ở Tải xuống giữ nguyên, hiện tốc độ và số kết nối. Ghi vào `<tên>.part` rồi đổi tên khi đủ. Kết nối xong trước lấy nửa đoạn lớn nhất còn lại. Chromium chỉ mở tối đa 6 kết nối tới một máy chủ trong một session, nên các đoạn đi qua session riêng trong bộ nhớ (`tyran-dlfast-N`, 6 kết nối mỗi cái), mang cookie và trang nguồn (Referer) của người dùng qua header đánh dấu: trang và các lần tải khác của site đó không phải chờ.
  - **Tự nối lại khi tải bị đứng** (mặc định bật): kết nối nào 20 giây không nhận được gì thì mở lại từ chỗ đang dở, chờ lâu dần mỗi lần. Bản tải của Chromium bị ngắt thì tự resume; 30 giây không nhích thì tải lại: chuyển sang `dlfast` nếu máy chủ cho tải từng đoạn, không thì tải lại từ đầu vào cùng chỗ và cùng dòng (`src/main/sessions.js`).
  - **Hỏi trước khi thoát lúc đang tải** (mặc định bật; `src/main/dlkeep.js`): đóng cửa sổ cuối hoặc Thoát khi còn file đang tải thì hỏi **Chạy nền** / **Thoát và hủy tải** / **Hủy**. Chạy nền: lưu tab như lúc thoát, đóng cửa sổ, để biểu tượng ở khay hệ thống (Mở TyranWeb / Thoát); tải xong thì báo rồi tự thoát. Mở TyranWeb lại (từ khay hoặc chạy lại) thì cửa sổ mở lại như cũ.
  - **Nguồn gốc** (nút có biểu tượng liên kết ở mỗi dòng trong trang Tải xuống): trang đã bấm tải (tên + địa chỉ, bấm để mở), các bước chuyển hướng, địa chỉ file.
- **Tải video** từ link (yt-dlp + FFmpeg, tự tải về khi dùng lần đầu), **dò video** đang phát trên trang (cả HLS), **tải truyện tranh** cả chương hoặc nhiều chương liền (zip, CBZ hoặc thư mục ảnh).
- **Tiện ích Chrome** cài từ Chrome Web Store, có popup và quyền chạy trên mọi trang web cho từng tiện ích.
- **Lưu ảnh… / Lưu GIF… / Lưu ảnh động… / Lưu video… / Lưu âm thanh…** (menu chuột phải): tên mục theo đúng thứ dưới chuột, TyranWeb đọc tệp để biết (`mediaInfo` trong `src/main/saveas.js`: GIF, WebP/APNG/AVIF động hay ảnh tĩnh; video, âm thanh theo đuôi hoặc loại máy chủ báo). Bấm vào mục thì lưu ngay như cũ. Mũi tên bên phải mở menu phụ (`items` của một mục trong `openMenu`, `src/ui/js/menus.js`) liệt kê các loại có thể lưu: loại gốc "(giữ nguyên)" trước, rồi các loại chuyển được, cuối cùng là **Lưu … thành…** mở hộp lưu với tất cả các loại. Chọn một loại trong menu phụ thì lưu thẳng vào thư mục tải xuống (hỏi nơi lưu nếu bật "Hỏi nơi lưu mỗi lần tải"). Ảnh: PNG, JPEG, WebP, GIF, AVIF, BMP, TIFF, ICO; ảnh động thêm GIF / WebP động, MP4 / WebM, và các loại ảnh tĩnh lấy khung đầu. Video: MP4, WebM, MKV, MOV, GIF / WebP động, hoặc chỉ lấy âm thanh (MP3, M4A, Opus, OGG, WAV, FLAC); video lặp không tiếng (kiểu "GIF" của nhiều trang) thì GIF / WebP đứng đầu. Chọn đúng loại gốc thì tệp giữ nguyên. Chromium đọc ảnh như trang hiển thị (cả SVG, AVIF, ảnh động) trong một trang ẩn (`src/main/picture.html`) và tự làm PNG/JPEG/WebP; còn lại do FFmpeg làm (`src/main/saveas.js`). Tiến độ và nút Hủy ở Tải xuống. Video phát theo từng đoạn (HLS/DASH) thì không lưu thẳng được.
- **Dịch trang** (như Chrome): chuột phải → Dịch trang sang…, menu ⋯ → Dịch…, hoặc nút dịch trên thanh địa chỉ (hiện khi trang ghi nó viết bằng ngôn ngữ khác). Trang được dịch ngay tại chỗ, trong chính tab đó: chỉ chữ trong các nút chữ của trang đổi, không thêm bớt phần tử, nên trang vẫn chạy (video vẫn phát). Chữ gửi từng đoạn tới Google Dịch (endpoint miễn phí, không cần khóa, qua session của tab, không kèm cookie); chỉ dịch phần gần màn hình, cuộn tới đâu dịch tới đó, phần trang thêm sau (bình luận, feed) cũng được dịch. Bảng của nút: ngôn ngữ của trang ↔ ngôn ngữ đích (bấm để xem bản gốc / dịch lại), tìm và chọn trong 133 ngôn ngữ (`general.translateTo`). Tab đã dịch thì dịch tiếp các trang nó mở tới, tới khi xem bản gốc. Mã: `src/main/translate.js`, phần `Dịch trang` trong `src/preload/webview.js`, `src/ui/js/translate.js`.
- **Chế độ đọc** (`src/main/reader.js`, `src/ui/js/reader.js`; F9, menu ⋯ → Chế độ đọc, hoặc nút trên thanh địa chỉ, hiện khi trang có bài viết): bài viết được lấy ra bằng Readability của Mozilla (`@mozilla/readability` 0.6.0, Apache-2.0, chạy trong một isolated world của trang), lọc lại (bỏ script, form, iframe trừ trình phát YouTube / Vimeo / Dailymotion / Bilibili / TikTok / X, chỉ giữ thuộc tính an toàn) rồi mở thành trang `data:text/html;…;reader=<địa chỉ gốc>;base64,…` có CSP không cho chạy script. Thanh địa chỉ và lịch sử vẫn ghi địa chỉ gốc (`tabhistory.clean()` đổi lại). Nút trên thanh địa chỉ khi đang đọc mở bảng chỉnh: nền (theo giao diện, sáng, hồng, giấy cũ, tối), cỡ chữ 13–30, phông có chân / không chân, độ rộng hẹp / vừa / rộng (`settings.reader`), đổi là trang đang đọc đổi theo.
- **Tin RSS** (`src/main/feeds.js`, `src/ui/js/feeds.js`): trang có `<link rel="alternate">` tới RSS / Atom / JSON Feed thì nút RSS hiện trên thanh địa chỉ (`preload/webview.js` báo lên), bấm để theo dõi. Thanh bên có mục **Tin RSS** (chỉ hiện khi đã theo dõi ít nhất một nguồn, kèm số tin chưa đọc): lọc theo nguồn, bấm mở tin, chuột giữa mở nền, chuột phải đổi tên / bỏ theo dõi. Đọc RSS 2.0, RDF, Atom và JSON Feed bằng DOMParser trong giao diện (không thư viện); tải bằng session duyệt web (đi qua Tor nếu bật), không gửi cookie, 30 phút một lần. Lưu trong `feeds.json` của hồ sơ (mã hóa như lịch sử).
- **Lịch** (`src/main/calendar.js`, `src/ui/js/calendar.js`, `src/pages/newtab/upcoming.js`; Cài đặt → Lịch, **mặc định tắt**): bật thì thanh bên có mục **Lịch** (lịch tháng, ngày chọn và hai tuần tới, thêm / sửa sự kiện: cả ngày hoặc theo giờ, nhiều ngày, lặp hằng ngày / tuần / tháng / năm, màu, ghi chú). Công tắc riêng **Hiện ở trang tab mới** (mặc định tắt) thêm thẻ **Sắp tới** (sự kiện 7 ngày tới), xếp chỗ được bằng Sắp xếp như thẻ thời tiết. Đăng ký lịch bằng địa chỉ `.ics` (Google Calendar, lịch trường…, đọc bằng `ical.js` 2.2.1 của Mozilla, MPL-2.0: lặp, ngoại lệ, múi giờ), tải lại mỗi giờ; lịch chiếu anime theo danh sách Đang xem / Định xem của một tên AniList (công khai, không đăng nhập), 3 giờ một lần. Nhắc bằng thông báo Windows trước 5–60 phút; bấm vào mở bảng Lịch. Lưu trong `calendar.json` của hồ sơ (mã hóa).
- **Giới hạn tài nguyên** (`src/main/limits.js`; Cài đặt → Chung → Hiệu năng, mặc định tắt cả ba): **Giới hạn RAM** 1–8 GB (vượt thì cho ngủ tab lâu không xem nhất, 10 giây xét một lần, không đụng tab đang xem, tab ghim, tab đang phát tiếng), **Giới hạn tốc độ mạng** 128 KB/s – 20 MB/s cho mỗi tab (như giới hạn mạng của DevTools: `Network.emulateNetworkConditions` qua `webContents.debugger` của tab, vì `session.enableNetworkEmulation` không làm chậm gì trong Electron 44; tính cả khung và file tải từ tab; tab đang mở DevTools thì để DevTools lo; tải video yt-dlp dùng `--limit-rate`; tăng tốc tải nhiều kết nối tự tắt khi có giới hạn), **Ưu tiên CPU cho tab đang xem** (tiến trình của tab không hiện và không phát tiếng hạ xuống dưới bình thường).
- **Lưu trang thành…**: trang hoàn chỉnh (HTML kèm thư mục, như trước), một tệp MHTML, PDF, hoặc ảnh chụp cả trang (PNG, JPEG, WebP).
- Tìm trong trang, thu phóng (nhớ riêng cho từng trang), in, lưu trang, lưu PDF, xem mã nguồn, DevTools, toàn màn hình, chia sẻ màn hình hoặc một tab (có hộp chọn riêng, kèm âm thanh).
- Hỏi quyền camera, micro, thông báo… và ghi nhớ quyết định cho từng trang.
- Kiểm tra chính tả tiếng Anh và tiếng Việt.
- Tự kiểm tra bản mới trên GitHub Releases và cập nhật ngay trong app; sao lưu và khôi phục dữ liệu ra file zip.
- Giao diện có 10 ngôn ngữ, chọn ở lần mở đầu tiên.

## Quyền riêng tư

- **Chặn quảng cáo và trình theo dõi**, chọn một trong ba bộ lọc: Ghostery (mặc định), Ghostery với danh sách của Brave, hoặc adblock-rust của Brave (build ngay trên máy lần đầu chọn: tải khoảng 400 MB, mất vài phút).
- **Khiên trên thanh địa chỉ**: số mục bị chặn và các lớp bảo vệ đang chạy trên trang; tắt toàn bộ bảo vệ cho riêng một trang, hoặc bật/tắt từng lớp bảo vệ cho riêng trang đó bằng công tắc của nó (các trang khác vẫn theo Cài đặt; `privacy.siteShields`, `src/main/siteshields.js`).
- **Chống theo dõi** (như Brave, bật sẵn): xóa tham số theo dõi khỏi liên kết, bỏ qua trang chuyển hướng theo dõi, mở trang gốc thay cho AMP, chặn thông báo cookie, chống nhận dạng trình duyệt (canvas, WebGL, âm thanh…), chỉ báo một ngôn ngữ, chống lộ IP qua WebRTC.
- **Chặn trang lừa đảo và mã độc** (`src/main/safebrowse.js`, bước `safe` trong `webrequest.js`, mặc định bật): danh sách mở phishing-filter và urlhaus-filter (malware-filter của curbengh, tải từ GitLab / GitHub Pages, 12 giờ làm mới, lưu trong `safebrowse/` của thư mục dữ liệu), so tên miền và cả miền cha, so thêm đường dẫn với mục có đường dẫn (vd. một link Google Docs). Trang chính hay khung bị chặn: tab hiện trang cảnh báo đỏ (Quay lại / Đóng tab / Vẫn vào, cho phép tới khi tắt app). Không gửi địa chỉ đang xem đi đâu. Danh sách phishing lấy từ OpenPhish / PhishTank / IPThreat: điều khoản OpenPhish chỉ cho dùng cá nhân, phi thương mại.
- Chặn cookie bên thứ ba, chỉ dùng HTTPS, gửi “Không theo dõi” / GPC, xóa dữ liệu khi thoát.
- **Chặn tab tự nhảy**: trang tự mở tab mà bạn không bấm thì tab đó được giữ lại trong **Lịch sử → Tab tự mở**, không tải; chặn hẳn được từng trang. Bắt cả các kiểu lách: link trong suốt phủ cả trang, `noopener`, cửa sổ nhỏ mở khi bấm vào chỗ không phải nút, mở trang trống (hoặc trang của chính web) rồi mới chuyển sang quảng cáo, và đẩy chính tab đang xem sang trang khác khi vừa mở tab mới hoặc khi bấm vào chỗ trống (`src/main/popupguard.js`, `src/preload/popups.js`). Tắt khiên, hoặc công tắc “Chặn tab tự nhảy” trong khiên, cho một trang thì trang đó không bị chặn tab nữa.
- Tab mà trang mở bằng `window.open` thì TyranWeb tự mở thành tab của mình, nhưng vẫn trả cho trang một cửa sổ đại diện thay vì `null`: trang biết tab còn mở hay đã đóng, đóng được, đưa lên trước được, chuyển sang địa chỉ khác được (`src/main/winopen.js`, `src/preload/popups.js`). Nhờ vậy trang không tưởng nhầm là đang bị chặn quảng cáo. Tab bị giữ lại hay bị chặn thì trang vẫn nhận `null`, và `noopener` cũng cho `null`, đúng như chuẩn.
- **Vượt link rút gọn** (Cài đặt → Quyền riêng tư, mặc định tắt; và một công tắc trong khiên cho từng trang): trên trang link rút gọn có quảng cáo, nút **Vượt link rút gọn** hiện trên thanh lối tắt (`src/ui/js/linkskip.js`); bấm vào thì hiện ô chứa link cuối (bấm ô để sao chép) cùng nút **Mở trong tab mới** / **Mở trong cửa sổ mới**. Tab không tự đi tới đích: các bước trung gian của cùng trang rút gọn thì vẫn đi qua, còn link cuối (và file trang tự gửi) được giữ lại cho nút (`src/preload/webview.js`, phần “Vượt link rút gọn”; `src/main/linkskip.js` chặn trang tự chuyển sang site khác). Địa chỉ có sẵn link đích (tham số, base64, hex…) thì lấy luôn; trang đã biết thì đọc link đích trên trang, hoặc cho đếm ngược chạy hết ngay rồi bấm “Get link / Continue”; trang làm bằng bộ AdLinkFly hay WP Safelink thì lấy link trên nút khi nút đã có link. Không bao giờ giải hay né captcha: còn captcha chờ người dùng thì đứng yên, giải xong mới đi tiếp (Adshrink: link đích có sẵn trong trang nhưng chỉ đưa vào nút sau khi người dùng đã qua ô kiểm tra của trang). Tắt Shields cho một trang thì Vượt link ở đó vẫn giữ nguyên (`src/main/siteshields.js`), vì trang rút gọn hay bắt tắt chặn quảng cáo. Linkvertise, Work.ink, Lootlabs, các key system và trang bắt làm nhiệm vụ (YeuMoney, Link4m…) thì để nguyên. Luật từng trang và mẫu địa chỉ port từ [FastForward](https://github.com/FastForwardTeam/FastForward) (The Unlicense), viết lại, bỏ phần crowd server.
- **Đổi vị trí (Tor)**: trang web đi qua Tor theo quốc gia chọn (chia nhiều mạch cho nhanh), file tải về đi bằng mạng của máy; áp dụng cho mọi trang hoặc chỉ các trang đã chọn.
- **Dọn rác**: rác của TyranWeb và tệp tạm cũ của Windows, có thể tự dọn mỗi tuần.

## Tiện ích thêm

| Tính năng | Cách dùng |
|---|---|
| Bảng lệnh (tìm lệnh, tab, dấu trang, lịch sử; gõ không dấu cũng được) | `Ctrl+K` hoặc `Ctrl+Shift+A` |
| Chia đôi màn hình 2 tab, kéo để đổi tỉ lệ | `Ctrl+Shift+X`, hoặc chuột phải vào tab |
| Thanh bên: dấu trang, lịch sử, tải xuống, ghi chú nhanh, nhạc nền, ứng dụng trên máy, web panel (trang web thu nhỏ, ví dụ MyAnimeList) | `Ctrl+Shift+E` |
| Chụp màn hình trang (lưu vào Pictures\TyranWeb và chép vào clipboard) | `Ctrl+Shift+S` |
| Hình trong hình cho video | `Alt+P` |
| Tải truyện tranh trên trang đang xem | `Ctrl+Shift+M`, hoặc nút hồng trên thanh địa chỉ |
| Chế độ tập trung: ẩn toàn bộ giao diện, đưa chuột lên mép trên để hiện lại | `Ctrl+Shift+Z` |
| **Chế độ Lobby**: ẩn trình duyệt để ngắm hình nền, hoặc chơi với nền động. Với Blue Archive: giữ chuột kéo trên đầu để xoa đầu, kéo ở má để véo má (học sinh có tương tác này), kéo chỗ khác để học sinh nhìn theo, bấm nhẹ để trò chuyện — vùng chạm lấy từ rig riêng của từng học sinh, như trong game | `Ctrl+Shift+L`, thoát bằng `Esc` |
| Đổi sang hình nền tiếp theo | `Ctrl+Shift+W` |
| Chuột phải vào ảnh trên web → **Đặt làm hình nền TyranWeb** | |

Mọi phím tắt đổi được trong **Cài đặt → Phím tắt** (bảng gốc: `src/main/shortcuts.js`).

## Tùy biến giao diện

Vào **Cài đặt** (`Ctrl+,`). Mọi thay đổi có hiệu lực ngay:

- **Màu sắc**: chế độ sáng/tối, tự lấy màu theo hình nền, màu nhấn, màu nền, màu bề mặt, màu chữ.
- **Chất liệu**: kính mờ, đặc hoặc trong suốt; chỉnh độ đục, lớp làm rõ chữ, độ mờ kính, bo góc, mật độ, kiểu tab (viên, phẳng, gạch chân); phông chữ giao diện (thêm được phông của bạn), cỡ chữ; con trỏ chuột tùy chỉnh.
- **Hình nền** (Ảnh, Video, Web động, Màu trơn, Gradient, Mica, Acrylic, Trong suốt, Nền desktop):
  - **25 ảnh 4K gốc** có sẵn, ảnh của bạn, hoặc tìm trong **thư viện Wallhaven** (mặc định chỉ hiện ảnh từ 4K trở lên); trình chiếu tự đổi ảnh.
  - **Video** (.mp4/.webm, tới 4K60) từ máy, từ link, hoặc từ **Cửa hàng hình nền video** (`tyran://store`: MoeWalls, MotionBGs, WallpaperWaifu); chỉnh tốc độ phát. Mặc định là video Sakura (Arcana: Fortune Mate) của NIKKE, không nhạc; video Azusa (Racing) của Blue Archive cũng đi kèm, có nhạc "Oriental Drop" khi chọn (`assets/wallpapers/videos/videos.json`, `src/main/defaults.js`).
  - **Nền web động**: sảnh **Blue Archive** (Memorial Lobby của từng học sinh và sảnh thường ở văn phòng Schale, có giọng nói, xoa đầu và nhìn theo chuột), nhân vật Live2D **Project SEKAI**, một trang web bất kỳ, gói nền web (của Wallpaper Engine, Lively hoặc tự làm), hoặc tìm nền web trên GitHub.
  - **Nhạc nền**: nhạc sảnh Blue Archive, nhạc riêng của hình nền, link YouTube Music; tự dừng khi có âm thanh khác (trong tab hoặc chương trình khác).
  - Chỉnh độ dịu, độ mờ, độ bão hòa, căn hình. Video và nền web tự tạm dừng khi bạn không dùng TyranWeb, hoặc chỉ chạy ở trang Tab mới.
- **Bố cục**:
  - Tab nằm trên hoặc dọc bên trái/phải (có thể thu gọn).
  - Thanh công cụ ở trên hoặc dưới; thanh bên ở trái hoặc phải.
  - Khoảng hở quanh trang web để lộ hình nền, kèm bo góc và đổ bóng.
  - **Kéo thả để sắp xếp và ẩn/hiện từng nút** trên thanh công cụ.
- **Trang tab mới**: đồng hồ 8 kiểu (phông, màu, cỡ, ngày riêng), lời chào, ô tìm kiếm, lối tắt kéo thả, **thời tiết** (Open-Meteo, tắt sẵn), **Anime hôm nay** (một anime 2000–2010 mỗi ngày, lấy từ AniList), thanh nhạc nhảy theo nhạc đang phát (bấm vào để mở bảng nhạc nền). **Sắp xếp** kéo các khối tự do như công cụ thiết kế: đường gióng, lưới, X/Y theo %, cỡ, độ rộng, độ mờ, hoàn tác.
- **Phím tắt**: đổi được mọi phím tắt.
- **CSS tùy chỉnh**: viết CSS để sửa bất cứ thứ gì trên giao diện. Có sẵn đoạn mẫu và nút mở DevTools của giao diện.
- **Xuất/nhập theme** ra file `.json` để chia sẻ (Cài đặt → Giao diện → Sao lưu).

## Nguồn ảnh — không dùng ảnh AI, không upscale

- 25 ảnh nền trong `assets/wallpapers/` lấy từ [Wallhaven](https://wallhaven.cc), loại *anime*, chế độ *SFW*. Tất cả đều có **độ phân giải gốc từ 3840px trở lên**: ảnh scan artbook (4000–6400px) hoặc ảnh vẽ vector. Ảnh được lưu ở chiều rộng 3840px, JPEG chất lượng 90.
- Chỉ chọn ảnh **được tải lên trước 01/08/2022**, tức trước khi Stable Diffusion ra mắt, nên chắc chắn không phải ảnh AI. Mỗi ảnh đều đã được kiểm tra thẻ (tag) để đúng anime và loại các ảnh gắn thẻ *waifu2x / upscaled / AI*.
- Ảnh bị nghi upscale (đo độ chi tiết rồi xem ở 100%) và ảnh ghép đều đã bị loại.
- Danh sách kèm link gốc nằm trong `assets/wallpapers/wallpapers.json` và trong **Cài đặt → Giới thiệu**.
- Thư viện trực tuyến bật sẵn bộ lọc "chỉ ảnh trước 08/2022", tham số `ai_art_filter` của Wallhaven, và từ chối tải ảnh có thẻ upscale/AI.
- Video nền mặc định (`assets/wallpapers/videos/`) lấy từ MotionBGs.
- Ảnh bìa ở mục "Anime hôm nay" là ảnh chính thức lấy từ AniList.
- Nền Blue Archive dùng trình xem do fan làm [ba.svdex.moe](https://ba.svdex.moe) ([respectZ/blue-archive-viewer](https://github.com/respectZ/blue-archive-viewer)), nhân vật Project SEKAI lấy từ [sekai.best](https://sekai.best); tất cả tải trực tiếp khi bật. TyranWeb không đóng gói dữ liệu game; nhân vật, nhạc và hình ảnh thuộc về các hãng game (Blue Archive © NEXON Games / Yostar).
- Bản quyền hình ảnh thuộc về tác giả và các hãng phim. Bộ ảnh chỉ dùng cho mục đích cá nhân.

## Cấu trúc mã nguồn

```
src/main/        Tiến trình chính: cửa sổ, session, IPC, giao thức tyran://, adblock, chống theo dõi,
                 tải xuống và quét file, Tor, hồ sơ, chuyển dữ liệu, tiện ích, cập nhật
src/preload/     Cầu nối an toàn (contextIsolation + sandbox) cho giao diện, các tab, tiện ích và chống nhận dạng
src/ui/          Giao diện trình duyệt: tab, thanh địa chỉ, menu, thanh bên, bảng lệnh, hình nền, thanh nhạc…
src/pages/       Các trang nội bộ: tyran://newtab, settings, history, bookmarks, downloads, scan, store
src/live/        Trình phát nền động: sảnh Blue Archive, Project SEKAI…
src/shared/      Theme, icon, CSS dùng chung, logo, bản dịch (locales/)
assets/          Hình nền, thumbnail, video nền, icon ứng dụng
scripts/         Tạo icon từ logo, tối ưu ảnh nền, đóng gói bản phát hành (release.ps1)
.github/, .signpath/   Build trên GitHub và cấu hình ký số SignPath
```

Chữ trên giao diện viết bằng tiếng Việt và luôn bọc trong `t('…', ...giá trị)` (chỗ chèn là `{0}`, `{1}`…);
`src/shared/locales/<mã>.json` chứa bản dịch của từng câu sang 9 ngôn ngữ còn lại. Thêm chữ mới thì thêm cả 9 bản dịch.

Thư viện npm ghim đúng phiên bản trong `package.json`; chế độ đọc dùng `@mozilla/readability` (Apache-2.0), lịch dùng `ical.js` (MPL-2.0).

## Dữ liệu người dùng

- **Hồ sơ trình duyệt** (đăng nhập, cookie, cache, `Partitions/`): `%APPDATA%\TyranWeb`, không chuyển chỗ được.
- **Dữ liệu của TyranWeb** (cài đặt, lịch sử, dấu trang, phiên…): mặc định nằm cùng chỗ, chuyển được qua **Cài đặt → Giới thiệu → Thư mục dữ liệu → Chuyển chỗ…**. Hồ sơ thứ hai trở đi có thư mục riêng `profiles/<id>/`.
- **Thư mục lưu hình nền** (Cài đặt → Hình nền) tự xếp vào `images/`, `videos/`, `thumbnails/`, `live/`, `music/`, `previews/`.

## Bảo mật

- Mỗi tab là một `<webview>` chạy với `sandbox` và `contextIsolation`, không có Node.js.
- Trang web không thể mở hoặc điều hướng tới trang nội bộ `tyran://`.
- Các lệnh IPC nhạy cảm chỉ nhận yêu cầu từ giao diện trình duyệt.
- Nền web động chạy trong một session riêng, không có preload, bị từ chối mọi quyền (camera, vị trí, thông báo…), không được tải file hay mở cửa sổ. Mỗi gói nền web có origin riêng (`livewp://<id>/`) nên không đọc được dữ liệu của nhau.
- Bản đóng gói bật các Electron fuse (`package.json` → `build.electronFuses`): mã hóa cookie bằng DPAPI, tắt `NODE_OPTIONS` và `--inspect`, kiểm tra toàn vẹn `app.asar` và chỉ chạy từ đó. `runAsNode` phải giữ bật vì yt-dlp dùng Electron làm trình chạy JS. App không khởi động nếu được mở với `--remote-debugging-*`.
- Lịch sử, dấu trang và tab của mỗi hồ sơ được mã hóa AES-256-GCM bằng khóa riêng của hồ sơ, khóa này lại được Windows khóa theo tài khoản người dùng (`safeStorage`). Bản TyranWeb cũ hơn 1.1.91 không đọc được các file đã mã hóa.
- yt-dlp, FFmpeg và Tor tải về khi cần đều được kiểm tra SHA-256 trước khi chạy.
- Tất cả `webRequest` đi qua các bước trong `src/main/webrequest.js`; không gọi `ses.webRequest.*` trực tiếp.

## Phát hành và ký số (SignPath Foundation)

- Đóng gói bằng tay: tăng `version` trong `package.json`, chạy `npx electron-builder --win dir`, rồi
  `powershell -ExecutionPolicy Bypass -File scripts/release.ps1` để có `dist/TyranWeb-<version>-win-x64.zip`
  và `.zip.sha256`. Khi `dist/win-unpacked` đang chạy, build sang chỗ khác
  (`-c.directories.output=dist/next`) rồi thêm `-From 'dist\next\win-unpacked'`.
- Phần cập nhật trong app (`src/main/updates.js`) đọc GitHub Releases của repo trong `package.json` →
  `updates.github` và so phiên bản theo số: sau 1.1.91 phải là 1.1.92 trở lên (1.1.100 vẫn mới hơn, còn 1.1.9 bị coi là cũ hơn).
  Khi cài, một script PowerShell chờ TyranWeb và mọi chương trình chạy từ thư mục của nó tắt, đổi tên
  từng file cũ (`.tyranold<giờ>`, đổi tên được cả file đang bị giữ), chép file mới vào, so `TyranWeb.exe`
  và `resources\app.asar` với bản tải về; lỗi thì trả file cũ về chỗ và mở bản cũ. Lý do: exe mang mã
  của đúng `app.asar` đi cùng (fuse asar integrity), lệch nhau là app không mở ("Integrity check failed
  for asar archive"), như lần cập nhật 1.1.98 → 1.1.99 bằng robocopy bỏ sót exe đang bị giữ (rất có thể bởi
  yt-dlp, vì nó chạy TyranWeb.exe làm Node). File cũ còn bị giữ thì xóa lúc mở app lần sau. Nhật ký:
  `%TEMP%\tyranweb-update.log`.
- `.github/workflows/windows.yml` build TyranWeb trên máy của GitHub từ mã nguồn trong repo. Đẩy tag
  `v<version>` (đúng version trong `package.json`) thì nó ký `TyranWeb.exe` qua SignPath, nén zip +
  `.sha256` bằng `scripts/release.ps1` rồi tạo một release **nháp** của tag đó; xem lại rồi bấm phát hành.
  Release đã có sẵn (tạo bằng tay) thì để nguyên. Chạy tay (Run workflow) thì chỉ build, không ký.
- Chỉ ký `TyranWeb.exe` (`.signpath/artifact-configuration.xml`); các DLL của Electron là file gốc của
  Electron, điều khoản của SignPath Foundation không cho ký.
- Cần trong repo trên GitHub: biến `SIGNPATH_ORGANIZATION_ID` (và nếu khác mặc định:
  `SIGNPATH_PROJECT_SLUG` = `TyranWeb`, `SIGNPATH_POLICY_SLUG` = `release-signing`), secret
  `SIGNPATH_API_TOKEN`. Chưa có thì release nháp không được ký.
- Mỗi yêu cầu ký phải được duyệt trong SignPath (trong vòng 1 giờ, không thì chạy lại job).
- Trang bắt buộc: [Code signing policy](CODE_SIGNING.md), [Privacy policy](PRIVACY.md); README và ghi
  chú phát hành phải có link "Code signing policy".
