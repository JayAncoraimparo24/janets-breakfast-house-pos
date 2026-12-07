# janets-breakfast-house-pos
Point of Sale and Store Management System for J's Kitchen (Home Cooking)

## Paano patakbuhin
1. Sa Windows, i-double-click ang `start-pos.bat`. Bubukas ang `http://localhost:8080`.
   Huwag isara ang itim na window habang ginagamit ang POS.
   (Puwede rin ang VS Code extension na "Live Server".)
2. Sa unang gamit, gumawa ng Admin account. Idagdag ang cashier sa More > Users.

Gamitin palagi ang iisang address at browser. Magkakahiwalay ang data ng bawat address.

## Database (IndexedDB `janets-pos`, version 7)
users, products, images, qrCodes, sales, logs, expenses, days, proofs, activity, refunds, counters, closings, ingredients, recipes, ingredientLogs. Pera ay naka-centavos.
- `activity`: talaan ng mga pagbabago (login/logout, orders, presyo, produkto, inventory, expenses, users, cancel, refund, backup). Admin lang, More > Activity log.
- `refunds`: hiwalay na record; hindi kailanman binabago o binubura ang orihinal na sale.
- `counters`: para sa transaction number na `JBH-YYYYMMDD-001`; may unique index din ang `sales.number`.
- `closings`: daily cash closing (More > Cash closing).
- Order status (Pending, Preparing, Served, Completed, Cancelled) ay hiwalay sa payment status ng sale.
- Reports > Export: CSV at PDF para sa sales, expenses, inventory at refunds.
Ang backup file ay version 6; tinatanggap pa rin ang version 2 hanggang 5. Sinusuri muna ang buong file bago palitan ang data, kaya hindi nasisira ang kasalukuyang data ng maling backup.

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

## Pagsubok
Patakbuhin ang `start-pos.bat`, buksan ang `http://localhost:8080/tests/run.html`. Gumagamit ito ng sariling test database, kaya hindi ginagalaw ang data ng shop.

## Limitasyon
- Isang device lang; walang sync. Pinapalitan ng restore ang data, hindi pinagsasama.
- Basic na proteksyon lang ang login dahil nasa browser ang lahat.
- Para ma-install sa phone, kailangang i-host sa HTTPS.
- Ang cost ay buong centavos kada unit; kung mas maliit sa 1 centavo kada unit, ilagay ang cost sa mas malaking unit (hal. kada kg).
- Ang offline mode (service worker) ay hindi pa nasusubukan sa totoong Chrome.
- Para sa cloud sync sa hinaharap: dumadaan ang data sa `js/database.js`.
