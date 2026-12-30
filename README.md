halo halo 👋 👋, this is my web browser with cool UI and some features, feel free to share with everyone

Dont like chromium? Try Wings: https://github.com/ruptav1/Wings

[Download TyranWeb for Windows x64](https://github.com/ruptav1/TyranWeb/releases/download/v1.2.6/TyranWeb-1.2.6-win-x64.zip)

[Code signing policy](docs/CODE_SIGNING.md) · [Privacy policy](docs/PRIVACY.md)

### New in 1.2.6 since 1.2.0

- Play a video wallpaper's own audio and adjust its volume in Settings → Wallpaper → Video.
- Choose a search region and target language. You can turn Google translation and regional site filtering on or off independently. Domain filters can miss sites.
- MEGA downloads use the browser download manager. Compatible extensions can open a side panel, and background tabs keep their titles up to date.
- Open `tyran://flags` for experimental features and `tyran://config` for advanced settings.
- Play Freedoom offline at `tyran://doom` with mouse aiming and wheel weapon selection. The ASCII player at `tyran://badapple` uses a local video you supply. No video is included with that player.

New in 1.2.0:
- **Close buttons stay on narrow tabs**: with many tabs open, or a few beside collapsed tab groups, the close button could stick out of a tab or disappear at the end of the tab strip. Each tab now fits itself to its own width: with its title when there is room, else its icon only. The tab you are viewing always keeps its close button; the others close with a middle click, as in Chrome.

New in 1.1.100:
- **Fix: TyranWeb not opening after an update**: an update made in the app could leave the old TyranWeb.exe beside the new files when something still kept it in use (such as a video download), and TyranWeb would then not open. Updates now go in all at once or not at all: if a file cannot be replaced, the version you had is put back and opens again.
- If TyranWeb 1.1.99 does not open after updating in the app, download TyranWeb-1.1.100-win-x64.zip and unzip it over your TyranWeb folder. Your data is kept: it is in a separate folder.

New in 1.1.99:
- **Reader mode**: on an article a book shows up in the address bar (or press F9). The page opens as clean text, without ads, menus or scripts. The book also changes the background (light, pink, sepia, dark), the font, the size and the width.
- **RSS feeds**: when a page has a feed, the RSS chip in the address bar follows it. Followed feeds get their own panel in the sidebar, with the items you have not opened yet in bold; they are read again every half hour. RSS, Atom and JSON Feed.
- **Calendar (off by default)**: turn it on in Settings → Calendar. It is a panel in the sidebar with a month view and your own events (all-day or at a time, repeating every day, week, month or year, with a colour and a note), and it reminds you before they start. It can also follow .ics calendars (Google Calendar or Outlook links, webcal://) and the airing times of the anime on your AniList lists, and show an Upcoming card on the new tab page.
- **Block phishing and malware sites** (on, Settings → Privacy): a page on the phishing-filter list (from OpenPhish and PhishTank) or on URLhaus is not opened. A warning page says which list has it, with a way back and a way in anyway.
- **Performance limits** (Settings → General → Performance): a RAM limit puts background tabs to sleep once TyranWeb uses more; a network speed limit for every tab (128 KB/s to 20 MB/s); and the tab you are viewing can get the CPU first.
- **Videos in background tabs wait**: a video opened in a background tab (middle click, Ctrl+click) no longer plays, with sound, before you open the tab, as in Chrome. Settings → General → Tabs → Videos in background tabs: Wait until the tab is opened, or Play right away.
- **Stop tabs opening by themselves catches more**: pages that open a blank tab and only then send it to an ad, or push the tab you are viewing to another page as they open a new one, are caught too. Caught tabs go to History → Self-opened tabs without loading.
- **Skip link shorteners** works on Adshrink (once you have done the page's own "I am human" check), and stays on for a site when you turn its shield off.

New in 1.1.98:
- **Skip link shorteners, on a button**: turn on Settings → Privacy → Skip link shorteners (off by default; it is in the address bar shield too). On an ad-style shortener page a button shows up in the toolbar with the final link, instead of the page going there by itself: click the link to copy it, or open it in a new tab or a new window. Pages with a captcha wait for you, and task-based shorteners are left alone.
- **Faster downloads**: big files are split over several connections (Settings → General → Speed up downloads, 4, 8 or 16 connections per file), and other downloads from the same site are not held up meanwhile. Download rows show the speed and how many connections are working.
- **Downloads fix themselves**: an interrupted download resumes on its own, and one that stops moving is picked up again in the same row (Resume stalled downloads automatically).
- **Keep downloading after closing**: closing TyranWeb while something downloads asks whether to keep running in the background (it waits in the tray and quits when the downloads are done), quit and cancel the downloads, or cancel.
- **Where a download came from**: the link button on each row in Downloads shows the page it came from, the redirects and the file's address.
- Fix: closing a tab in a tab group goes to the group's tab you looked at last, not to its first tab.

New in 1.1.97:
- **Translate pages in place, like Chrome**: right-click a page → Translate page to…, ⋯ → Translate…, or the translate button in the address bar (it shows when a page is in another language). The page is translated right where it is, in the same tab, instead of opening Google Translate in a new one, and it keeps working (videos keep playing). Text on screen is translated first, the rest as you scroll, and what the page adds later (YouTube comments, feeds) too; line breaks in comments are kept.
- **133 languages**: the button's panel shows the page's language and the one it is translated to (click to see the original, or translate again), and finds any language Google Translate has as you type its name. The language you pick is remembered, also for Translate this on selected text. A translated tab keeps translating the pages it goes to until you ask for the original.

New in 1.1.96:
- **Smoother tab dragging**: a tab dragged past the first or last place now stretches a little further, harder and harder like a spring, instead of stopping dead, and glides into its place when let go.
- Fix: a dragged tab can be dropped in the very first and very last place again (it stopped one short before).

New in 1.1.95:
- **Mouse side buttons**: the back and forward buttons on the side of the mouse now go back and forward on every page, also with the pointer over a video or an embedded frame, over TyranWeb's own bars, and in the side panel's web pages. One press is one step; the keyboard's Back / Forward keys keep working.

New in 1.1.94:
- **A switch for each protection, site by site**: the shield in the address bar now has a switch on every row (ads and trackers, HTTPS-only, fingerprinting protection, third-party cookies, tracking links, cookie notices, tab-jump guard). Each one turns that protection on or off for the site you are on only; other sites keep following Settings. Putting a switch back to what Settings says drops the site's own choice, and the site's main switch still turns everything off there.
- Fix: the right-click menu on a page opens at the pointer again, instead of lower down by the height of the bars above the page.

New in 1.1.93:
- **New default wallpaper**: a fresh install opens on the Sakura (Arcana: Fortune Mate) video from NIKKE (MoeWalls, 4K60), with no music. The Azusa (Racing) video still comes with TyranWeb (Settings → Wallpaper → Video) and plays "Oriental Drop" when picked. Wallpapers already set are not changed.

New in 1.1.92:
- **Tab groups** on the tab bar: Ctrl + click picks tabs one by one, Shift + click picks a run of them (like files in File Explorer); right-click one of them → Group. A group is a single pill on the tab bar (its tabs' icons, its name, how many tabs, its colour). Press it and its tabs show in a row under the tab bar, the pill joined to that row like a folder's tab; press it again to put the row away. Right-click the pill to rename it, pick one of 9 colours, add a tab, ungroup, move the group to a new window or close it; closed groups wait in **History → Tab groups** and reopen as a group. Drag the pill to move the whole group, drop a tab on the pill to add it, drag a tab between the tab bar and the group's row to take it out or put it in. A window with several tabs dragged onto another window's tab bar becomes a group there, and links opened from a grouped tab join its group. With vertical tabs a group is a folder. Groups are kept after a restart.
- **Several tabs at once**: the right-click menu of the picked tabs also reloads, pins, mutes, puts to sleep, moves to a new window or closes all of them.
- **Save image / GIF / video / audio in the type you want**: the right-click item now says what is under the pointer (image, GIF, animated image, video, audio) and a click still saves it as it comes. Its arrow lists the types it can be made into: images as PNG, JPEG, WebP, GIF, AVIF, BMP, TIFF, ICO (animated ones also as MP4 / WebM or their first frame), videos as MP4, WebM, MKV, MOV, an animated GIF / WebP, or their sound alone (MP3, M4A, Opus, OGG, WAV, FLAC). **Save page as…** also makes a single MHTML file, a PDF or a picture of the whole page.
- Fixes: pages that check the tab they opened no longer think there is an adblocker when the shield is off; puzzle captchas and canvas games can be dragged again with Fingerprinting protection on; a pinned tab moved from another window stays with the pinned tabs.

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
