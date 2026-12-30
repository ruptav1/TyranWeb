# Privacy policy

TyranWeb is a web browser: it connects to the websites you open, as any browser does. Apart from
that it sends nothing to its developer, has no telemetry or analytics, and needs no account. Your
settings, history, bookmarks and downloads stay on your computer (private history is encrypted).

Below is everything TyranWeb connects to without you opening a page, what it sends (your IP address
and a normal web request, unless said otherwise) and how to turn it off. Setting names are those of
the English interface.

Each profile's history, bookmarks, open tabs and window groups are stored encrypted (AES-256-GCM,
with a random key of that profile's own, itself wrapped with your Windows account's keys); cookies
are encrypted by Chromium. Bringing data over from another browser (Settings → Profiles) only reads
that browser's files on your computer; nothing is sent anywhere.

## On by default

| What | Where it connects | Turn it off |
|---|---|---|
| Update check | api.github.com (this repository's releases) | Settings → About → Check for new versions |
| Search suggestions: what you type in the address bar, while typing | The search engine you chose (Google, Bing, DuckDuckGo) | Settings → General → Suggestions while typing. Never in private tabs |
| Regional search translation | When you submit a search with a region selected and translation enabled, TyranWeb sends the phrases to translate and the target language to translate.googleapis.com. Your search engine receives the translated query, or the original if translation fails. | Turn off automatic translation in the region controls or return to the default region. Site filtering works independently. |
| Ad and tracker blocking filter lists, refreshed every few days | raw.githubusercontent.com (Ghostery's lists; with Brave's lists chosen also easylist.to, secure.fanboy.co.nz, malware-filter.gitlab.io) | Settings → Privacy → Ad blocking |
| Brave's tracking-parameter and redirect lists, refreshed every few days | raw.githubusercontent.com (brave/adblock-lists) | Settings → Privacy → the switches under Anti-tracking |
| Download scan | Nothing: Microsoft Defender on your computer scans the file | Settings → General → Scan downloaded files |

## Only when you use the feature

| Feature | Where it connects |
|---|---|
| Anime of the day on the new tab page (off by default: Settings → New tab page) | graphql.anilist.co |
| Weather on the new tab page (off by default: Settings → New tab page → Weather) | geocoding-api.open-meteo.com (the city name you search for) and api.open-meteo.com (the coordinates of the place you picked). Your location is never detected |
| Wallpapers you pick: Wallhaven gallery, video wallpaper store, Blue Archive, NIKKE, Azur Lane, Project SEKAI lobbies | wallhaven.cc; moewalls.com, motionbgs.com, wallpaperwaifu.com; schaledb.com, ba.svdex.moe, storage.sekai.best, raw.githubusercontent.com and the game data sites named in Settings; the Live2D and Spine players from cubism.live2d.com and unpkg.com |
| Background music from YouTube | youtube.com |
| Video downloader | github.com (yt-dlp, FFmpeg, downloaded once and kept up to date), then the site of the video |
| Change location (Tor) | dist.torproject.org (Tor, downloaded once), the Tor network, check.torproject.org (the address shown) |
| Brave's own ad blocking engine | static.rust-lang.org and registry.npmjs.org (to build it on your computer, once) |
| VirusTotal check of downloads (needs your own VirusTotal API key) | virustotal.com: the SHA-256 of each scanned file; a program or archive VirusTotal has never seen is uploaded unless Settings → General → Upload files VirusTotal doesn't know is set to No |
| Extensions from the Chrome Web Store | clients2.google.com (install and updates of the extensions you added) |
| Translate | translate.google.com, with the text or page you asked to translate |

## Contact

Questions or problems: [open an issue](https://github.com/ruptav1/TyranWeb/issues).
