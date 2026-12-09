# Phase 6C: Pagsasabay ng mga device (Supabase) - pagsubok

Petsa: 2026-12-09. Backend: Supabase Free plan (2 active projects, 500 MB database, 5 GB egress; napo-pause pagkalipas ng 1 linggong walang gamit; walang automatic backup). Walang binili.

## Awtomatikong pagsubok
- `tests/run.html`: 512 pumasa, 0 bumagsak. Kasama ang outbox, delta ng stock, numero ng transaksyon ng additional device, restore na nagdidiskonekta, ang buong Connect form, at "Sign in again". Gumagamit ang mga ito ng pretend na server, hindi ng totoong Supabase.

## Totoong pagsubok (sinabi ng user na pumasa; hindi ko nakita ang mga screen ng cellphone)
| Pagsubok | Resulta |
|---|---|
| Laptop (main) kumonekta sa totoong server at nag-upload | PASS, Waiting to send: 0 |
| Cellphone (POCO F8 Pro, additional device B) kumonekta at nag-download | PASS |
| Produkto na idinagdag sa laptop ay lumabas sa cellphone | PASS |
| Benta sa cellphone ay lumabas sa laptop History na may numerong `...-B001` | PASS |
| Benta sa cellphone habang offline, nag-sync pagbalik ng signal (`...-B002`) | PASS |
| Napalitan ang shop user sa Supabase; "Sign in again" sa laptop at cellphone, walang nawalang data | PASS (0 ang naghihintay sa dalawa) |

## Server (nasuri ko)
- Anonymous na kahilingan sa mga table: 401 permission denied.
- Isang account lang sa `pos_members` ang pinapayagan. Idempotent ang `pos_push` bawat op id.
- Walang secret/service_role key o database password sa code. Tanging ang publishable key ang nasa `js/sync.js`; ang seguridad ay nasa RLS.

## Mga problemang nakita at inayos habang sinusubukan
- Ang Connect form ay nagkaroon ng error na `form.get is not a function`: inayos at may test na.
- Ang mga radio button ay masyadong malaki: inayos sa `css/style.css`.
- Pagkatapos mabura at magawang muli ang shop user, "Invalid Refresh Token" ang lumabas: nagdagdag ng "Sign in again".

## Hindi pa nasusubukan / mga tapat na limitasyon
- Dalawang device na nag-confirm, nag-cancel o nag-refund ng iisang benta: bago ang mga ito, kumukuha muna ang device ng pinakabagong pagbabago (hanggang 4 na segundo), kaya matatanggihan ang ikalawa kapag online (may test). HINDI PA AYOS kung parehong offline ang dalawang device; maaaring dalawang beses mabawasan ang stock. Kailangan ng pagbabago sa database.js (protektado) at SQL migration, kaya ipinagpaliban. Iwasan: huwag gumalaw sa iisang benta sa dalawang device habang offline.
- Kapag hindi mase-save ang isang record sa pull (hal. dobleng pangalan ng ingredient), itinatago ito sa device at sinusubukan ulit sa bawat sync; may babala sa Settings. May test na (512 pumasa).
- Hindi sini-sync: users/login, larawan ng produkto, QR code, proofs, counters.
- Walang load test; hindi sinukat ang dami ng sabay-sabay na user. Walang rate limit sa server maliban sa mga default ng Supabase Auth.
- Dalawang device lang ang nasubukan (laptop at isang cellphone). Hindi nasubukan ang pag-migrate pabalik sa lumang version ng app: kapag version 8 na ang IndexedDB, hindi na ito mabubuksan ng lumang kopya.
- Walang automatic backup ang Free plan; mag-download pa rin ng backup araw-araw.
- Ang mga password na nakita sa mga screenshot habang sinusubukan ay napalitan na (shop account). Ang database password ng Supabase project ay dapat ding i-reset.
