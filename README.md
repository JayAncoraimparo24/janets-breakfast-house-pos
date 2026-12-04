# janets-breakfast-house-pos
Point of Sale and Store Management System for J's Kitchen (Home Cooking)

## Paano patakbuhin
1. Sa Windows, i-double-click ang `start-pos.bat`. Bubukas ang `http://localhost:8080`.
   Huwag isara ang itim na window habang ginagamit ang POS.
   (Puwede rin ang VS Code extension na "Live Server".)
2. Sa unang gamit, gumawa ng Admin account. Idagdag ang cashier sa More > Users.

Gamitin palagi ang iisang address at browser. Magkakahiwalay ang data ng bawat address.

## Database (IndexedDB `janets-pos`, version 3)
users, products, images, qrCodes, sales, logs, expenses, days, proofs. Pera ay naka-centavos.

## Limitasyon
- Isang device lang; walang sync. Pinapalitan ng restore ang data, hindi pinagsasama.
- Basic na proteksyon lang ang login dahil nasa browser ang lahat.
- Para ma-install sa phone, kailangang i-host sa HTTPS.
- Para sa cloud sync sa hinaharap: dumadaan ang data sa `js/database.js`.
