halo halo 👋 👋, this is my web browser with cool UI and some features, feel free to share with everyone

Dont like chromium? Try Wings: https://github.com/ruptav1/Wings

[Download TyranWeb](https://github.com/ruptav1/TyranWeb/releases/download/v1.1.91/TyranWeb-1.1.91-win-x64.zip)

[Code signing policy](docs/CODE_SIGNING.md) · [Privacy policy](docs/PRIVACY.md)

New in 1.1.91:
- **Profiles** (Settings → Hồ sơ), like Chrome's or LibreWolf's: each profile has its own sign-ins, cookies, site data, history, bookmarks, open tabs and tab groups; settings, wallpapers, extensions, downloads and notes are shared. Create, rename, delete, give a picture; TyranWeb opens in the profile used last and restarts into another when you pick it. Each profile's history, bookmarks and tabs are encrypted (AES-256-GCM with the profile's own key, wrapped with your Windows account); cookies are encrypted by Chromium. No password needed.
- **Bring data over from another browser** (Settings → Hồ sơ): TyranWeb finds the browsers on your PC (Chrome, Edge, Brave, Cốc Cốc, Vivaldi, Opera, Yandex, Firefox, LibreWolf, Waterfox, Floorp, Zen…) and, with one button, copies bookmarks, history and sign-ins it can read into a new profile named after that browser. Logins locked by a recent Chrome/Edge/Brave/Cốc Cốc (App-Bound) can't be copied — the app says so and you sign in to those again.

New in 1.1.90:
- **Stop tabs opening by themselves** (Settings → Privacy, on by default): when a page opens a tab on its own (ads that pop up a tab on any click, anti-adblock pages), you stay where you are. The tab is kept, not loaded, in **History → Self-opened tabs**, which appears quietly next to the page; press an entry to open it, or block that site from ever opening tabs again (the blocked sites, with how many times each was stopped, are listed there too). Links you press, pages of the same site and sign-in / payment pop-ups right after your press open as ever.

New in 1.1.89:
- **History → By tab**: every tab's pages in the order it opened them, the tabs still open marked (switch to one from there), search or delete one tab's pages. A tab keeps its history while asleep, moved to another window, closed and reopened, or after a restart.
- **New tab clock**: 8 styles (classic, bold, minimal, stacked, digital, flip, neon, analog), its own font, colour and size, the date on or off.
- **Weather** on the new tab page (off by default): look up a city, today and the next 5 days, each day with its own animated sky (sun, starry night, clouds, rain, storm, snow, fog). Data from Open-Meteo; only the city name you search for and the place's coordinates are sent.
- **Arrange** rebuilt like a design tool: blocks never go off screen, corners resize, sides change the width of the search bar and shortcuts, smart guides snap to the page and the other blocks, X / Y in percent, size, width, opacity, align to page, grid, undo / redo, arrow keys.
- Fixes: the custom cursor's file rows show as soon as "Custom" is picked; a page opened from the address bar no longer gets the previous site's icon in History.

New in 1.1.88:
- **History**: search without Vietnamese marks and in any word order ("site:youtube.com" too), a time range (today, yesterday, 7 or 30 days, this month, dates picked), by time or by site (each site with its number of visits; open one to search its pages), sorted by most or least visited, latest, A→Z, Z→A. While searching, the delete button deletes every item matching the words typed.
- **Private history** (Settings → Private, off by default): pages opened in private tabs and windows go into a separate encrypted file, viewable only in History → Private. An optional 4- or 6-digit PIN is asked for there; changing or removing it takes the current one.
- **Drag and drop**: a file dropped on a page that doesn't take it, or on the tab bar, opens in a tab. Finished downloads can be dragged out of Recent downloads and the Downloads page into a page, onto the tabs, or into a folder.
- **Address bar**: suggestions match without marks and in any word order, pages opened often and lately first.
- **Change location (Tor)** in place of Cloudflare WARP: pages seem to come from the country chosen; faster over several circuits, files download over the computer's own network, per-site choice.
- **Search results in**: Google, Bing, DuckDuckGo and Brave Search results for the country picked.

New in 1.1.87:
- **Comic downloader**: one zip per download. One chapter: "One Piece - Chap 1.zip"; with the next chapters: all of them in "One Piece.zip". Inside, the pictures are in a folder per chapter ("One Piece/Chap 1/001.png"). A zip of a name already there is saved as "One Piece (1).zip". CBZ and folders are still one per chapter.

New in 1.1.86:
- **Comic downloader**: each chapter is saved right into Downloads, named after the series and the chapter ("One Piece - Chap 1.zip", or a folder "One Piece - Chap 1"), with no extra folder. Every picture is saved as a PNG (001.png, 002.png…); JPEG, WebP, AVIF and GIF pages are turned into PNG as they download.

New in 1.1.85:
- **Comic downloader**: on a page that shows a comic chapter, a pink "N pictures" button appears in the address bar (or press Ctrl+Shift+M). TyranWeb finds the chapter's pictures in reading order (lazy-loaded ones and long vertical strips too, without ads or logos), reads the series and chapter names, and saves each chapter into Downloads › Comics › series as a zip, a CBZ for comic reader apps (with ComicInfo.xml) or a folder of pictures. It can go on to the next chapters by itself.
- Toolbar buttons and the window buttons sit on small pieces of frosted glass in the clear look, so they stay readable on any wallpaper.
- Menus taller than the window scroll.
