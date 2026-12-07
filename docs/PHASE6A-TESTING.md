# Phase 6A: manual na pagsubok (Windows laptop at Android phone)

Layunin: patunayan sa totoong Chrome na gumagana ang service worker at ang pag-install. Nasubukan na ang laptop at phone (tingnan ang D).
Isulat ang resulta sa talahanayan sa dulo (PASS o FAIL at ang eksaktong mensahe).

**Bago magsimula:** kung may totoong data ng shop sa laptop, mag-backup muna (More > Settings & backup > Download backup).
Huwag maglagay ng totoong benta sa phone habang nagte-test: hiwalay ang data ng phone sa laptop at wala pang sync.

## A. Windows laptop, Chrome
1. Kunin ang branch na `feature/full-pos-system`, i-double-click ang `start-pos.bat`, at buksan ang `http://localhost:8080` sa **Chrome** (hindi incognito). Mag-reload nang isang beses.
2. **Service worker:** pindutin ang F12 > Application > Service workers. Dapat: `service-worker.js` na "activated and is running". Walang pulang error, at walang lumabas na "Offline mode could not be set up".
3. **Cache:** Application > Cache storage > `janets-pos-v25`. Dapat may `index.html`, `css/style.css` at mga `js/...`.
4. **Manifest:** Application > Manifest. Dapat walang error sa "Installability"; makikita ang pangalan, 4 na icon at 2 shortcut.
5. **Install:** More > Install app (o ang icon ng install sa address bar). Dapat bumukas ang sariling window na walang address bar, tama ang icon.
6. **Pagkatapos i-install:** More ay dapat magsabi ng "Running as an installed app". I-right-click ang icon sa taskbar at subukan ang "New sale" at "Transactions".
7. **Mabilis na offline check** (buong offline testing ay sa 6B): isara ang itim na window ng `start-pos.bat`, tapos buksan ulit ang naka-install na app. Dapat bumukas pa rin ang login screen.

## B. Android phone, Chrome (USB, walang kailangang i-publish)
1. Sa phone: Settings > About phone > pindutin ang "Build number" nang 7 beses, tapos buksan ang Developer options > **USB debugging**.
2. Ikabit ang phone sa laptop gamit ang USB, at pindutin ang "Allow" sa phone.
3. Sa laptop: patakbuhin ang `start-pos.bat`. Sa Chrome buksan ang `chrome://inspect/#devices` > Port forwarding > idagdag ang `8080` → `localhost:8080` > i-check ang "Enable port forwarding".
4. Sa phone, buksan sa Chrome: `http://localhost:8080`. Mag-reload nang isang beses.
5. **Service worker:** sa `chrome://inspect` sa laptop, i-click ang "inspect" sa tab ng phone > Application > Service workers.
6. **Install:** menu (⋮) > "Install app" o "Add to Home screen". Isulat kung alin ang lumabas.
7. Buksan mula sa home screen. Tingnan: walang address bar, hindi natatakpan ng notch ang header, tama ang icon (hindi putol sa bilog), gumagana ang POS at History, at hindi nagre-refresh kapag hinila pababa.
8. Pagkatapos: alisin ang port forwarding at i-off ang USB debugging.

Tandaan: sa `localhost` na naka-forward, maaaring **shortcut** lang at hindi buong install ang gawin ng Android. Para sa kumpletong pagsubok ng install, kailangan ang pampublikong HTTPS na preview (C).

## C. HTTPS preview (nagawa na)
Na-upload sa Cloudflare (drag and drop, hindi konektado sa GitHub): `https://blue-term-84b1.sugayvheejay189.workers.dev`. Kailangang i-upload ulit pagkatapos ng bawat pagbabago. Dahil inililipat ng Cloudflare ang `/index.html` sa `/`, ang `start_url` at mga shortcut ay `./` na. Ang offline na pagbukas sa phone ay gumana ayon sa user (B8).

Ang orihinal na paalala:
**Huwag gamitin ang GitHub Pages ng ibang repo para sa preview.** Pareho ang origin (`jayancoraimparo24.github.io`) ng live site, kaya magkakabahagi sila ng IndexedDB (`janets-pos`) at cache. Puwedeng magalaw ng preview ang data ng live site.

Kailangan ng **ibang domain**. Rekomendasyon: Cloudflare Pages na nakakonekta sa branch na `feature/full-pos-system` (may sariling `*.pages.dev` na address; i-verify ang kasalukuyang free plan). Walang build step; ang root ng repo ang output. Kailangan ang account mo at ang pag-push ng branch. Pampubliko ang address, pero walang data ng shop sa code.

## D. Mga resulta
Laptop: Windows 10, Chrome, `http://localhost:5500` (read-only na test server, hindi `start-pos.bat`). Hindi naitala ang bersyon ng Chrome.

| # | Pagsubok | Resulta | Tala |
|---|---|---|---|
| A2 | Service worker activated (laptop) | PASS | Screenshot: activated and running, kontrolado ang page, walang error sa Console |
| A3 | Cache `janets-pos-v25` | PASS | Screenshot: 32 entries |
| A4 | Manifest walang error | PASS | Screenshot. 2 warning na "Richer PWA install UI", hindi nakakaharang |
| A5 | Install sa laptop | PASS | Screenshot: mula sa icon sa address bar |
| A5b | "Install app" button sa More | HINDI PA NASUBUKAN | |
| A6 | Standalone at shortcuts | PASS | Screenshot: sariling window, "Transactions" at "New sale" (kahit dumaan sa login). Hindi nasuri ang tekstong "Running as an installed app" |
| A7 | Bumubukas kahit sarado ang server | PASS (sabi ng user) | Walang screenshot. Una itong naiulat na "Hindi bumukas"; hindi natukoy ang dahilan |
| B4 | Bumubukas sa phone | PASS (sabi ng user) | Sa HTTPS preview, hindi USB. Walang screenshot |
| B5 | Service worker activated (phone) | HINDI PA NASUBUKAN | |
| B6 | Install o Add to Home screen (alin) | PASS (sabi ng user) | Hindi naitala kung alin ang lumabas |
| B7 | Standalone, POS, History | PASS (sabi ng user) | Walang screenshot. Hindi partikular na nasuri ang notch at hugis ng icon |
| B8 | Bumubukas sa phone kahit airplane mode | PASS (sabi ng user) | Walang screenshot |
