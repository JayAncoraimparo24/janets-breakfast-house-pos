# Phase 6B: offline, at pagsusuri ng security

## Subukan sa phone (pagkatapos i-upload ang bagong `preview-upload`)
1. May internet: buksan ang app, isara, at buksan ulit (para makuha ang bagong bersyon).
2. I-airplane mode (patay ang WiFi). Dapat lumabas ang "Offline" sa itaas.
3. Magbenta ng isa at tandaan ang stock bago at pagkatapos.
4. Isara nang tuluyan ang app, buksan ulit habang offline. Dapat nandoon ang benta sa History at tama ang stock.
5. Ibalik ang internet. Dapat mawala ang "Offline".

| # | Pagsubok | Resulta |
|---|---|---|
| 1 | "Offline" na palatandaan | HINDI PA NASUBUKAN sa phone |
| 2 | Pagbenta habang offline | HINDI PA NASUBUKAN sa phone |
| 3 | Nandoon pa ang benta at tama ang stock pagkabukas ulit | HINDI PA NASUBUKAN sa phone |
| 4 | Mga security header sa link (`curl -I`) | PASS (2026-12-09): lumalabas ang 5 header, tugma ang 35 file |

## Security, traffic at rate limit (pagsusuri ng code at ng preview, 2026-12-09)
Hindi ito penetration test o load test.

- **Code**: walang nakitang API key o lihim; walang `eval`; ang mga tiningnang pangalan at tala na ipinapakita sa screen ay dumadaan sa `esc()`; may proteksyon ang CSV laban sa formula.
- **Headers**: walang security header ang preview noong sinuri. Idinagdag ang `_headers` (bawal i-frame, nosniff, no-referrer, HSTS).
- **HTTP**: sumasagot din ang preview sa `http://`. Gamitin palagi ang `https://`.
- **Rate limit**: ang login lockout (bawat 5 mali, may paghihintay) ay nasa device lang. Walang server, kaya walang rate limit sa server at wala ring hangganan ang bilang ng gumagamit.
- **Traffic**: static files lang sa Cloudflare. Ayon sa dashboard, walang singil ang requests sa ganitong Worker. Hindi nag-load test.
- **Pampubliko ang link**: kahit sino ay makakagawa ng sariling account sa sarili nilang device; hindi nila nakikita ang data ng iba.
- **Para sa 6D (shared database)**: dito na kailangan ang tunay na login, Row Level Security, rate limit sa server at pagsara ng bukas na sign-up.
