# janets-breakfast-house-pos
Point of Sale and Store Management System for J's Kitchen (Home Cooking)

## Paano patakbuhin
1. Sa Windows, i-double-click ang `start-pos.bat`. Bubukas ang `http://localhost:8080`.
   Huwag isara ang itim na window habang ginagamit ang POS.
   (Puwede rin ang VS Code extension na "Live Server".)
2. Sa unang gamit, gumawa ng Admin account. Idagdag ang cashier sa More > Users.

Gamitin palagi ang iisang address at browser. Magkakahiwalay ang data ng bawat address.

## Database (IndexedDB `janets-pos`, version 8)
users, products, images, qrCodes, sales, logs, expenses, days, proofs, activity, refunds, counters, closings, ingredients, recipes, ingredientLogs. Pera ay naka-centavos.
Sa version 8 may dalawang lokal na store (`outbox`, `syncMeta`) na hindi kasama sa backup. Hindi na mabubuksan ng lumang kopya ng app ang database kapag naging version 8 na.
- `activity`: talaan ng mga pagbabago (login/logout, orders, presyo, produkto, inventory, expenses, users, cancel, refund, backup). Admin lang, More > Activity log.
- `refunds`: hiwalay na record; hindi kailanman binabago o binubura ang orihinal na sale.
- `counters`: para sa transaction number na `JBH-YYYYMMDD-001`; may unique index din ang `sales.number`.
- `closings`: daily cash closing (More > Cash closing).
- Order status (Pending, Preparing, Served, Completed, Cancelled) ay hiwalay sa payment status ng sale.
- Reports > Export: CSV at PDF para sa sales, expenses, inventory at refunds.
Ang backup file ay version 7; tinatanggap pa rin ang version 2 hanggang 6. Sinusuri muna ang buong file bago palitan ang data, kaya hindi nasisira ang kasalukuyang data ng maling backup.

## Ingredients, recipes at costing (More > Ingredients, Admin lang)
- **Ingredients**: pangalan (hindi nagdodoble kahit iba ang laki ng letra), unit (`kg`, `g`, `L`, `mL`, `pc`), stock, minimum stock at cost kada unit (buong centavos, hal. ₱50.00 kada kg). Hindi binubura ang ingredient; ina-archive lang.
- **Stock in / Stock out / Adjust**: i-tap ang ingredient. May dami, unit, dahilan, user at petsa ang bawat galaw, at nasa history ng ingredient at sa activity log. Puwedeng ibang unit na kapareho ng uri (hal. gramo para sa kg ingredient); iko-convert ito. Bawal ang negatibong stock at ang galaw na lalampas sa libreng stock. Cashier ay hindi puwedeng mag-galaw ng ingredient stock.
- **Recipe**: ang gamit ng isang serving ng produkto. Isang recipe bawat produkto. Ang produktong walang recipe ay hindi kailanman ginagalaw ang ingredient.
- **Costing**: gastos ng isang serving at breakdown kada ingredient. Kapag may ingredient na walang cost, may babala at "incomplete" ang kabuuan; hindi ito ginagawang zero.
- **Alerts**: Sufficient, Low (nasa minimum o mas mababa) o Out of stock. Libreng stock ang basehan: stock bawas ang naka-hold para sa pending payment.
- **Awtomatikong bawas** (produktong may recipe lang):
  - Bayad na agad: ibinabawas ang ingredient sa mismong sale, sa iisang transaction.
  - Pending QR payment: hina-hold ang ingredient. Kapag na-confirm ang bayad, nagiging bawas ito (isang beses lang). Kapag na-cancel, ni-release ang hold.
  - Cancel ng bayad nang sale: ibinabalik ang eksaktong ibinawas.
  - Refund: ibinabalik lang ang ingredient kapag naka-tick ang "Put the items back in stock", ayon sa dami ng na-refund.
  - Kulang ang ingredient: hindi matutuloy ang sale at walang magbabago. Sa POS, lalabas ang "Not enough ..." sa cart.
  - Ang gamit ng sale ay naka-save sa sale mismo, kaya tama ang pagbabalik kahit nabago na ang recipe. Ang mga lumang sale at pending sale bago ang feature na ito ay hindi ginagalaw.
- Hindi pa binabawasan ang ingredient sa personal consumption; gamitin ang Stock out.


## Seguridad at proteksyon ng database
- **Password**: PBKDF2 na 310,000 na ulit. Ang mga lumang account (150,000) ay awtomatikong ina-upgrade sa susunod nilang tamang login; walang kailangang mag-reset ng password. Kung may nabago sa account habang ina-upgrade, hindi ito ino-overwrite.
- **Patakaran sa password** (kapag gumagawa o nagpapalit lang): hindi bababa sa 8 karakter; kung isang uri lang ng karakter ang gamit, 12 pataas; hindi bababa sa 4 na magkakaibang karakter; bawal ang karaniwang password, ang pangalan ng shop, ang username, magkakasunod na titik/numero (abcdef, 123456, qwerty) at inuulit na pattern.
- **Login lockout kada account**: bawat 5 maling subok ay may paghihintay (1, 2, 3 ... hanggang 15 minuto). Hiwalay ang bilang ng bawat account; ang mga hindi umiiral na pangalan ay may iisang bilang at pareho ang mensahe, kaya hindi nahuhulaan kung anong username ang totoo. Nasa activity log ang maling login at ang lock, pero hindi kailanman ang password na tinype.
- **Admin lang** ang: produkto, ingredient, recipe, stock, cancel, refund, expenses, reports, export, users, activity log, settings, at ang paggawa o pag-restore ng backup. Sa loob mismo ng `Backup.create()` at `Backup.restore()` ay may bantay din.
- **Restore**: bago palitan ang data, ipinapakita ang bilang ngayon laban sa nasa backup. Ang lumang backup na walang password ay tinatanggap pa rin pero may babala at kailangang i-tick ang "I understand". Ang backup file ay version 7 na; tinatanggap pa rin ang version 2 hanggang 6.
- **Database**: kapag mas bago ang data sa device kaysa sa app, may malinaw na mensahe at walang binabago. Ang upgrade na hindi natapos ay kinakansela at buo ang lumang data. Sinusuri kung kumpleto ang mga store at index pagkabukas.
- **Settings > Check my data**: read-only na pagsusuri ng mga record at ng mga naka-hold na stock laban sa mga pending na sale. Nag-uulat lang; hindi ito nagbabago o nagbubura.

### Tapat na limitasyon ng seguridad sa browser
Lahat ng data ay nasa browser ng device na ito. Ang taong may DevTools o pisikal na access ay puwedeng basahin o baguhin ang data, burahin ang lockout, o palabasing Admin siya. Ang lockout, Admin-only at idle logout ay proteksyon laban sa aksidente at casual na paggamit, hindi laban sa taong teknikal. Ang tunay na proteksyon ay ang lock ng device, ang naka-password na backup, ang HTTPS at ang pag-iingat sa pisikal na access.

## Itsura, layout at accessibility (Phase 5)
- **Layout ayon sa laki ng screen**:
  - Phone (hanggang 767px): floating bottom menu, 2 column ng produkto, at "View order" na button.
  - Tablet (768 hanggang 1023px): mas malapad na bottom menu; ang produkto at ang order ay magkatabi.
  - Laptop (1024px pataas): menu sa kaliwa, mas malapad ang content, at mas malapad ang mga dialog.
  - Light at dark ay parehong gumagana.
- **Transactions (History)**:
  - Mga quick date button (Today, Yesterday, This week, This month, All dates) at petsa na From/To.
  - Search sa numero, produkto, cashier at reference.
  - Mga filter: payment status, order status, order type, method, cashier at refund. May Clear filters at bilang ng resulta.
  - Naaalala ang mga filter habang bukas ang app.
  - Ang sale ay kasama sa petsang pinili kapag ang araw ng order **o** ang araw ng bayad ay nasa loob ng range.
- **Summary ng History** (para sa mga transaksyong nakikita ayon sa filter):
  - Paid, Pending, Cancelled (bilang lang; hindi kasama sa benta), Refunded at Net sales (Paid minus Refunded).
  - Bawat sale ay nasa isang grupo lang, kaya walang double-count.
  - **Hindi ito laging kapareho ng Sales reports.** Ang History ay iniuugnay ang refund sa sale na nasa listahan; ang Reports ay ayon sa araw na ibinalik ang pera.
- **Accessibility**:
  - May "Skip to content" at aria-live para sa kabuuan ng order at sa bilang ng resulta ng filter.
  - Ang mga dialog ay may pamagat na nababasa ng screen reader, at bumabalik ang focus sa button na nagbukas nito.
  - Malinaw ang focus ring, at ang mga button at input ay hindi bababa sa 44px ang taas.
  - Sinuri ang kulay ng teksto sa light at dark (hindi bababa sa 4.5:1).
  - Ang mga walang laman na listahan ay may malinaw na mensahe, at may "Loading..." sa paglipat ng screen.

## Pag-install bilang app (Phase 6A)
- Sa Chrome: More > "Install app" (lumalabas kapag inaalok ng browser), o ang menu ng browser > "Install app" / "Add to Home screen". Kailangan ng `localhost` o HTTPS.
- May shortcut na "New sale" at "Transactions", at may icon na hindi napuputol sa Android.
- Hiwalay ang data ng bawat device hangga't hindi ikinokonekta (Phase 6C).

## Offline (Phase 6B)
- Naka-save sa device ang benta at stock, kaya puwedeng magbenta nang walang internet. Lumalabas ang "Offline" sa itaas.
- Hindi nito nache-check kung pumasok ang GCash o ibang bayad; tingnan pa rin sa mismong app ng bayad bago i-confirm.
- Pagsubok at pagsusuri ng security: `docs/PHASE6B-TESTING.md`.

## Pagsasabay ng mga device (Phase 6C, Supabase)
- More > Settings & backup > "Share with other devices". Admin lang ang puwedeng mag-connect. Isang shop account sa Supabase (Free plan) ang ginagamit; ang tanging nasa app ay ang publishable key. Hindi kailanman inilalagay sa app ang secret/service_role key o ang database password.
- **Main device** (laptop) ang unang kumokonekta at nag-a-upload ng data; ayaw nitong mag-connect kung may laman na ang cloud. Pinapanatili nito ang `JBH-YYYYMMDD-001`. Ang **Additional device** (cellphone) ay BUMUBURA muna sa sarili nitong products/sales bago mag-download, at nakakakuha ng letra (`JBH-YYYYMMDD-B001`) kaya walang nagbabanggaan na numero.
- Naka-save muna sa device ang bawat pagbabago (outbox, kaya puwede offline) at ipinapadala kapag may internet. Ang stock ay "delta" (dagdag/bawas), kaya hindi nagpapalitan ng stock ang dalawang device; kapag naging negatibo, may babala at dapat bilangin ng Admin.
- Sa server: tanging ang mga account sa `pos_members` ang nakakabasa o nakakasulat (RLS); walang access ang anonymous. Ang `pos_push` ay idempotent bawat op id at ordered ang `seq`. Ang SQL ay nasa `supabase/setup.sql`.
- Kapag napalitan o na-expire ang shop account: lumalabas ang "Sign in again" (Sync now) at hindi nawawala ang data o ang mga naghihintay na pagbabago.
- Hindi sini-sync: login accounts (users), larawan ng produkto, QR codes, proofs, counters. Ang pag-restore ng backup ay nagdidiskonekta sa device para hindi mapalitan ang cloud nang hindi sinasadya.
- Pagsubok at mga tapat na limitasyon: `docs/PHASE6C-TESTING.md`.

## Pagsubok
Patakbuhin ang `start-pos.bat`, buksan ang `http://localhost:8080/tests/run.html`. Gumagamit ito ng sariling test database, kaya hindi ginagalaw ang data ng shop.

## Limitasyon
- Hiwalay ang data ng bawat device maliban kung ikinonekta sa Phase 6C. Pinapalitan ng restore ang data, hindi pinagsasama.
- Basic na proteksyon lang ang login dahil nasa browser ang lahat.
- Para ma-install sa phone, kailangang i-host sa HTTPS.
- Ang cost ay buong centavos kada unit; kung mas maliit sa 1 centavo kada unit, ilagay ang cost sa mas malaking unit (hal. kada kg).
- Ang service worker at pag-install ay nasubukan sa totoong Chrome sa laptop at (ayon sa user) sa phone; ang offline na pagbebenta ay hindi pa nasusubukan nang buo (tingnan ang `docs/PHASE6A-TESTING.md`). Network-first ang service worker, kaya ang offline na kopya ay ang huling na-load habang online.
- Ang layout at accessibility ay sinuri sa isang emulated na browser (375, 768, 1024 at 1440px) at sa sariling script. Hindi pa ito nasusubukan sa totoong phone o tablet, sa screen reader (NVDA, VoiceOver, TalkBack), o sa Lighthouse o axe.
- Para sa cloud sync sa hinaharap: dumadaan ang data sa `js/database.js`.
