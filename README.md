# janets-breakfast-house-pos
Point of Sale and Store Management System for Janet's Family Business

## Paano patakbuhin
1. Sa VS Code, i-install ang extension na "Live Server" (Ritwick Dey).
2. I-right-click ang `index.html` > Open with Live Server.
3. Sa unang gamit, gumawa ng Admin account. Idagdag ang cashier sa More > Users.

Gamitin palagi ang iisang address at browser. Magkakahiwalay ang data ng bawat address
(halimbawa, ang double-click sa file at ang Live Server ay magkaibang data).

## Database (IndexedDB `janets-pos`, version 2)
users, products, images, qrCodes, sales, logs, expenses, days. Pera ay naka-centavos.

## Limitasyon
- Isang device lang; walang sync. Pinapalitan ng restore ang data, hindi pinagsasama.
- Basic na proteksyon lang ang login dahil nasa browser ang lahat.
- Para ma-install sa phone, kailangang i-host sa HTTPS.
- Para sa cloud sync sa hinaharap: dumadaan ang data sa `js/database.js`.

Ang `app.js` at `style.css` sa root at ang `backup-old/` ay lumang version at hindi na ginagamit.
