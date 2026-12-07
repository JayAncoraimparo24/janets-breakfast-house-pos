# janets-breakfast-house-pos
Point of Sale and Store Management System for J's Kitchen (Home Cooking)

## Paano patakbuhin
1. Sa Windows, i-double-click ang `start-pos.bat`. Bubukas ang `http://localhost:8080`.
   Huwag isara ang itim na window habang ginagamit ang POS.
   (Puwede rin ang VS Code extension na "Live Server".)
2. Sa unang gamit, gumawa ng Admin account. Idagdag ang cashier sa More > Users.

Gamitin palagi ang iisang address at browser. Magkakahiwalay ang data ng bawat address.

## Database (IndexedDB `janets-pos`, version 5)
users, products, images, qrCodes, sales, logs, expenses, days, proofs, activity, refunds, counters, closings. Pera ay naka-centavos.
- `activity`: talaan ng mga pagbabago (login/logout, orders, presyo, produkto, inventory, expenses, users, cancel, refund, backup). Admin lang, More > Activity log.
- `refunds`: hiwalay na record; hindi kailanman binabago o binubura ang orihinal na sale.
- `counters`: para sa transaction number na `JBH-YYYYMMDD-001`; may unique index din ang `sales.number`.
- `closings`: daily cash closing (More > Cash closing).
- Order status (Pending, Preparing, Served, Completed, Cancelled) ay hiwalay sa payment status ng sale.
- Reports > Export: CSV at PDF para sa sales, expenses, inventory at refunds.
Ang backup file ay version 4; tinatanggap pa rin ang version 2 at 3.

## Pagsubok
Patakbuhin ang `start-pos.bat`, buksan ang `http://localhost:8080/tests/run.html`. Gumagamit ito ng sariling test database, kaya hindi ginagalaw ang data ng shop.

## Limitasyon
- Isang device lang; walang sync. Pinapalitan ng restore ang data, hindi pinagsasama.
- Basic na proteksyon lang ang login dahil nasa browser ang lahat.
- Para ma-install sa phone, kailangang i-host sa HTTPS.
- Para sa cloud sync sa hinaharap: dumadaan ang data sa `js/database.js`.
