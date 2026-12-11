'use strict';
/* Checks the Phase 3 features against a real IndexedDB. Results are written to #out. */
DB.name = 'jbh-test-' + Date.now();
const lines = [];
let passed = 0, failed = 0;
const check = (ok, label) => { ok ? passed++ : failed++; lines.push((ok ? 'PASS ' : 'FAIL ') + label); $('out').textContent = lines.join('\n'); };
const same = (actual, expected, label) => check(JSON.stringify(actual) === JSON.stringify(expected), `${label} (got ${JSON.stringify(actual)}, want ${JSON.stringify(expected)})`);
const fails = async (fn, label) => { try { await fn(); check(false, label + ' (did not fail)'); } catch (e) { check(true, label + ': ' + e.message); } };
const admin = {id:'u1', name:'Admin', role:'admin', active:true}, cashier = {id:'u2', name:'Cashier', role:'cashier', active:true};
const nowIso = () => new Date().toISOString();

const makeSale = (over = {}) => ({id:newId('S'), date:nowIso(), paidAt:nowIso(), status:'paid', method:'Cash', orderType:'dine-in',
  items:[{productId:'p01', name:'Hungarian', qty:2, price:5000}, {productId:'p02', name:'Egg', qty:1, price:2000}], total:12000,
  userId:'u1', cashier:'Admin', received:12000, change:0, reference:'', ...over});
const save = async over => { const s = makeSale(over); await Payments.record(s, null); return s; };

async function main() {
  await DB.open();
  App.user = admin;
  await DB.put('products', {id:'p01', name:'Hungarian', category:'', price:5000, stock:1000, minStock:null, available:true, archived:false});
  await DB.put('products', {id:'p02', name:'Egg', category:'', price:2000, stock:1000, minStock:null, available:true, archived:false});

  /* D. Transaction numbers */
  const many = await Promise.all(Array.from({length:15}, () => save()));
  const numbers = many.map(s => s.number);
  check(numbers.every(n => /^JBH-\d{8}-\d{3}$/.test(n)), 'numbers use JBH-YYYYMMDD-001 format');
  same(new Set(numbers).size, 15, '15 sales saved at the same time got 15 different numbers');
  check(numbers.some(n => n.endsWith('-001')) && numbers.some(n => n.endsWith('-015')), 'sequence runs 001 to 015');
  await fails(() => DB.tx(['sales'], s => { s('sales').add({...makeSale(), number:numbers[0]}); }), 'database refuses a duplicate transaction number');
  same((await DB.get('products', 'p01')).stock, 1000 - 15 * 2, 'stock was taken once per sale');

  /* B. Order status */
  const a = await save({items:[{productId:'p01', name:'Hungarian', qty:2, price:5000}], total:10000});
  same(Orders.statusOf(await DB.get('sales', a.id)), 'pending', 'new order starts as pending');
  await fails(() => Orders.move(a.id, 'served'), 'pending cannot jump to served');
  await fails(() => Orders.move(a.id, 'cancelled'), 'status change to cancelled must use Cancel sale');
  await Orders.move(a.id, 'preparing'); await Orders.move(a.id, 'served');
  await fails(() => Orders.move(a.id, 'preparing'), 'served cannot go back to preparing');
  await Orders.move(a.id, 'completed');
  same(Orders.statusOf(await DB.get('sales', a.id)), 'completed', 'served moves to completed');
  await fails(() => Orders.move(a.id, 'completed'), 'completed is final');
  await fails(() => Payments.cancel(a.id, 'mistake'), 'completed order cannot be cancelled');
  const unpaid = await save({status:'pending', paidAt:null, method:'GCash', received:null, change:null});
  await Orders.move(unpaid.id, 'preparing'); await Orders.move(unpaid.id, 'served');
  await fails(() => Orders.move(unpaid.id, 'completed'), 'unpaid order cannot be completed');
  await Payments.confirm(unpaid.id); await Orders.move(unpaid.id, 'completed');
  same(Orders.statusOf(await DB.get('sales', unpaid.id)), 'completed', 'completes after payment is confirmed');
  const cx = await save();
  await fails(() => Payments.cancel(cx.id, '  '), 'cancel needs a reason');
  await Payments.cancel(cx.id, 'customer left');
  const cxSaved = await DB.get('sales', cx.id);
  same([cxSaved.status, Orders.statusOf(cxSaved), cxSaved.cancelReason], ['cancelled', 'cancelled', 'customer left'], 'cancelled sale keeps status and reason');
  await fails(() => Orders.move(cx.id, 'preparing'), 'cancelled order cannot move');
  same(Orders.statusOf({status:'paid'}), 'completed', 'old paid sales count as completed');

  /* C. Refunds */
  await DB.put('products', {id:'p01', name:'Hungarian', category:'', price:5000, stock:10, minStock:null, available:true, archived:false});
  const r = await save({items:[{productId:'p01', name:'Hungarian', qty:2, price:5000}], total:10000});
  same((await DB.get('products', 'p01')).stock, 8, 'paid sale takes stock');
  await fails(() => Refunds.create(r.id, {amount:0, reason:'x', method:'Cash'}), 'refund amount must be above zero');
  await fails(() => Refunds.create(r.id, {amount:100, reason:'', method:'Cash'}), 'refund needs a reason');
  await fails(() => Refunds.create(r.id, {amount:20000, reason:'x', method:'Cash'}), 'refund cannot exceed the sale');
  await fails(() => Refunds.create(r.id, {amount:100, reason:'x', method:'Bitcoin'}), 'refund method must be valid');
  const part = await Refunds.create(r.id, {amount:5000, reason:'one item cold', method:'GCash', items:[{productId:'p01', qty:1}], restock:true});
  same([part.number, part.method, (await DB.get('products', 'p01')).stock], [r.number, 'GCash', 9], 'partial refund recorded and item returned to stock');
  await fails(() => Refunds.create(r.id, {amount:5000, reason:'x', method:'Cash', items:[{productId:'p01', qty:2}]}), 'cannot refund more items than were sold');
  same(Refunds.summary(await DB.get('sales', r.id), await DB.all('refunds')).status, 'partial', 'refund status is partial');
  await fails(() => Refunds.create(r.id, {amount:5001, reason:'x', method:'Cash'}), 'cannot refund more than what is left');
  await fails(() => Payments.cancel(r.id, 'oops'), 'sale with a refund cannot be cancelled');
  App.user = cashier;
  await fails(() => Refunds.create(r.id, {amount:100, reason:'x', method:'Cash'}), 'cashier cannot refund');
  App.user = admin;
  await Refunds.create(r.id, {amount:5000, reason:'rest', method:'Cash'});
  const rs = await DB.get('sales', r.id);
  same([Refunds.summary(rs, await DB.all('refunds')).status, rs.total, rs.status], ['full', 10000, 'paid'], 'full refund leaves the original sale unchanged');
  await fails(() => Refunds.create(r.id, {amount:1, reason:'x', method:'Cash'}), 'nothing left after a full refund');
  await fails(() => Refunds.create(cx.id, {amount:100, reason:'x', method:'Cash'}), 'cancelled sale cannot be refunded');

  /* Reports with refunds */
  const today = dayKey(), range = [today, today];
  const all = {sales:await DB.all('sales'), refunds:await DB.all('refunds'), expenses:[], products:await DB.all('products'), logs:await DB.all('logs')};
  const sum = Reports.summary(all.sales, [], range, all.refunds);
  const paidTotal = all.sales.filter(s => s.status === 'paid').reduce((t, s) => t + s.total, 0);
  same([sum.total, sum.refunded, sum.netSales], [paidTotal, 10000, paidTotal - 10000], 'report subtracts refunds from sales');

  /* A. History filters */
  const f = o => History.filter(all.sales, all.refunds, o).map(s => s.id);
  same(f({text:r.number}), [r.id], 'search by transaction number');
  check(f({text:'hungarian'}).length > 0 && f({text:'zzz'}).length === 0, 'search by product name');
  same(f({refund:'full'}), [r.id], 'filter by refund status');
  same(f({status:'cancelled'}), [cx.id], 'filter by order status');
  same(f({method:'GCash'}), [unpaid.id], 'filter by payment method');
  same(f({cashier:'Nobody'}), [], 'filter by cashier');
  check(f({from:today, to:today}).length === all.sales.length, 'date range includes today');
  same(f({from:'2000-01-01', to:'2000-01-02'}), [], 'date range excludes other days');
  const newest = History.filter(all.sales, all.refunds, {order:'newest'}), oldest = History.filter(all.sales, all.refunds, {order:'oldest'});
  check(newest[0].date >= newest[newest.length - 1].date && oldest[0].date <= oldest[oldest.length - 1].date, 'sort newest and oldest');

  /* Phase 5A: more filters, date presets and the money summary */
  const hs = (o = {}) => makeSale({orderType:'dine-in', items:[{productId:'p01', name:'Egg', qty:1, price:o.total || 1000}], ...o});
  const hPaid = hs({id:'h1', date:'2032-05-10T09:00:00', paidAt:'2032-05-10T09:00:00', total:10000, method:'Cash', cashier:'Ana', status:'paid', number:'H-1'});
  const hPaid2 = hs({id:'h2', date:'2032-05-11T09:00:00', paidAt:'2032-05-11T09:00:00', total:6000, method:'GCash', cashier:'Ben', status:'paid', orderType:'takeout', reference:'REF99', number:'H-2'});
  const hPend = hs({id:'h3', date:'2032-05-11T10:00:00', paidAt:undefined, total:4000, method:'GCash', cashier:'Ana', status:'pending', number:'H-3'});
  const hCanc = hs({id:'h4', date:'2032-05-11T11:00:00', paidAt:undefined, total:9000, method:'Cash', cashier:'Ben', status:'cancelled', orderStatus:'cancelled', number:'H-4'});
  const hSales = [hPaid, hPaid2, hPend, hCanc];
  const hRef = [{id:'hr1', saleId:'h1', amount:2500, date:'2032-05-12T09:00:00', items:[]}, {id:'hr2', saleId:'h2', amount:6000, date:'2032-05-12T09:00:00', items:[]}];
  const hf = o => History.filter(hSales, hRef, o).map(s => s.id).sort();
  same(hf({pay:'paid'}), ['h1', 'h2'], 'filter by payment status paid');
  same(hf({pay:'pending'}), ['h3'], 'filter by payment status pending');
  same(hf({pay:'cancelled'}), ['h4'], 'filter by payment status cancelled');
  same(hf({orderType:'takeout'}), ['h2'], 'filter by order type');
  same(hf({text:'ref99'}), ['h2'], 'search by reference');
  same(hf({text:'ben'}), ['h2', 'h4'], 'search by cashier');
  same(hf({pay:'paid', cashier:'Ana', method:'Cash'}), ['h1'], 'filters combine');
  same(hf({from:'2032-05-11', to:'2032-05-11'}), ['h2', 'h3', 'h4'], 'date range is inclusive on both ends');
  same(hf({from:'2032-05-12'}), [], 'nothing after the last day');
  const late = {...hPend, id:'h5', date:'2032-05-01T09:00:00', paidAt:'2032-05-20T09:00:00', status:'paid'};
  same(History.filter([late], [], {from:'2032-05-05', to:'2032-05-15'}).length, 0, 'sale ordered before and paid after the range is not in it');
  same(History.filter([late], [], {from:'2032-05-20', to:'2032-05-20'}).length, 1, 'sale is found by the day it was paid');
  same(History.presetRange('today', new Date('2032-05-12T12:00:00')), ['2032-05-12', '2032-05-12'], 'preset today');
  same(History.presetRange('yesterday', new Date('2032-05-01T12:00:00')), ['2032-04-30', '2032-04-30'], 'preset yesterday crosses the month');
  same(History.presetRange('week', new Date('2032-05-12T12:00:00')), ['2032-05-10', '2032-05-16'], 'preset week starts Monday');
  same(History.presetRange('month', new Date('2032-05-12T12:00:00')), ['2032-05-01', '2032-05-31'], 'preset month');
  same(History.presetRange('all'), ['', ''], 'preset all dates clears the range');
  const hsum = History.summary(hSales, hRef);
  same([hsum.paid, hsum.pending, hsum.cancelledCount, hsum.refunded, hsum.net], [16000, 4000, 1, 8500, 7500], 'summary keeps paid, pending, cancelled and refunds apart');
  same([hsum.paidCount, hsum.pendingCount, hsum.refundedCount, hsum.count], [2, 1, 2, 4], 'summary counts');
  same(History.summary([hCanc, hPend], hRef).net, 0, 'cancelled and pending sales add nothing to net sales');
  same(History.summary([hPaid2], hRef).net, 0, 'a fully refunded sale nets to zero, not below');
  same(History.summary([], []).net, 0, 'summary of nothing');

  /* Phase 5C: dialog accessibility and empty states */
  const opener = document.createElement('button');
  document.body.append(opener); opener.focus();
  modal('Accessible title', '<input name="x" aria-label="x">', {onSubmit: async () => {}});
  const dlgBox2 = $('dlg');
  same([dlgBox2.getAttribute('aria-labelledby'), document.getElementById('dlgTitle')?.textContent], ['dlgTitle', 'Accessible title'], 'dialog is labelled by its title');
  check(dlgBox2.open && dlgBox2.contains(document.activeElement), 'focus moves into the dialog when it opens');
  modal('Second dialog', '', {});
  dlgBox2.close();
  await new Promise(r => setTimeout(r, 60));
  check(document.activeElement === opener, 'focus returns to the button that opened the dialog');
  opener.remove();
  check(Receipts.rows([], []).includes('class="empty"') && Receipts.rows([], []).includes('No transactions found'), 'empty history says what to do');
  check(!!ICONS.down, 'icons still load');

  /* Phase 6A: installable app */
  const fetchFresh = url => fetch(url, {cache:'no-store'});
  const app = await (await fetchFresh('../manifest.json')).json();
  same([app.id, app.start_url, app.scope, app.display], ['./', './', './', 'standalone'], 'manifest has id, start page, scope and standalone display');
  check(!!app.name && !!app.short_name && app.short_name.length <= 14 && !!app.description, 'manifest has names and a description');
  const sizeOf = src => new Promise(resolve => { const img = new Image(); img.onload = () => resolve(`${img.naturalWidth}x${img.naturalHeight}`); img.onerror = () => resolve('missing'); img.src = '../' + src; });
  for (const entry of app.icons) same(await sizeOf(entry.src), entry.sizes, `icon ${entry.src} exists at ${entry.sizes}`);
  same(['192x192', '512x512'].map(size => ['any', 'maskable'].every(purpose => app.icons.some(i => i.sizes === size && i.purpose === purpose))), [true, true], 'plain and maskable icons at 192 and 512');
  check(app.shortcuts.every(s => s.url.startsWith('./#')), 'shortcuts open pages inside the app');
  const html = await (await fetchFresh('../index.html')).text();
  check(html.includes('rel="manifest"') && html.includes('rel="apple-touch-icon"') && html.includes('viewport-fit=cover'), 'page links the manifest and phone icons');
  check(html.includes("default-src 'self'"), 'content security policy is unchanged');
  const css = await (await fetchFresh('../css/style.css')).text(), appCode = await (await fetchFresh('../js/app.js')).text();
  check(css.includes('body:has(#topbar[hidden]) .skip{display:none}'), 'skip link is hidden on the login screen');
  check(appCode.includes('App.wanted') && app.shortcuts.every(s => appCode.includes(`'${s.url.split('#')[1]}'`)), 'every app shortcut is remembered through the login');

  /* Phase 6B: offline. The service worker is run here with pretend browser parts. */
  const swCode = await (await fetchFresh('../service-worker.js')).text();
  const listeners = {}, asked = [], added = [];
  const fakeCaches = {
    open: async () => ({addAll: async list => { added.push(...list.map(r => r.url)); }, put: async () => {}}),
    match: async key => { asked.push(typeof key === 'string' ? key : key.url); return 'saved copy'; }
  };
  new Function('self', 'caches', 'fetch', 'location', 'Request', swCode)(
    {addEventListener: (name, fn) => { listeners[name] = fn; }, skipWaiting: async () => {}},
    fakeCaches, () => Promise.reject(new Error('offline')), {origin:'https://pos.test'}, function (url) { return {url}; });
  let installing; listeners.install({waitUntil: p => { installing = p; }}); await installing;
  check(swCode.includes("'janets-pos-v29'"), 'offline cache has the new version');

  /* The app asks the browser to keep its data before it opens the database */
  const persistCode = await (await fetchFresh('../js/app.js')).text();
  check(persistCode.includes('storage?.persist?.()') && persistCode.indexOf('storage?.persist?.()') < persistCode.indexOf('await DB.open()'), 'storage protection is requested before the database opens');
  same(persistCode.split('storage?.persist?.()').length - 1, 1, 'storage protection is requested once');
  check(added.includes('./') && !added.includes('index.html') && app.icons.every(i => added.includes(i.src)), 'offline copy keeps the start page and every app icon');
  check((await Promise.all(added.map(f => fetchFresh('../' + f)))).every(r => r.ok), 'every file saved for offline use exists');
  const offlineOpen = async (path, mode) => {
    let answer;
    listeners.fetch({request:{method:'GET', mode, url:'https://pos.test' + path}, waitUntil: () => {}, respondWith: p => { answer = p; }});
    await answer;
    return asked.pop();
  };
  same(await offlineOpen('/index.html', 'navigate'), './', 'offline /index.html opens the saved start page');
  same(await offlineOpen('/js/app.js', 'no-cors'), 'https://pos.test/js/app.js', 'offline files come from their own saved copy');
  check(html.includes('id="net" role="status"') && appCode.includes("addEventListener('offline'") && css.includes('#net:empty'), 'the app shows when it is offline');

  /* G. Cash closing */
  const day = '2031-03-05', at = day + 'T09:00:00';
  const iso = new Date(at).toISOString();
  const cash = makeSale({id:'c1', date:iso, paidAt:iso, total:10000}), gc = makeSale({id:'c2', date:iso, paidAt:iso, method:'GCash', total:7000});
  const expenses = [{id:'e1', date:day, amount:1500, category:'Rice', user:'Admin'}, {id:'e2', date:day, amount:900, category:'Eggs', source:'Cash', user:'Admin'}, {id:'e3', date:day, amount:5000, category:'Other', source:'Other', user:'Admin'}];
  const refundsDay = [{id:'r1', saleId:'c1', number:'JBH-X1', reason:'test', user:'Admin', date:iso, amount:2000, method:'Cash', items:[]}, {id:'r2', saleId:'c2', number:'JBH-X2', reason:'test', user:'Admin', date:iso, amount:1000, method:'GCash', items:[]}];
  const fig = Closing.figures(day, {sales:[cash, gc], refunds:refundsDay, expenses});
  same([fig.cashSales, fig.nonCash.GCash, fig.nonCashTotal, fig.cashRefunds, fig.cashExpenses], [10000, 7000, 7000, 2000, 2400], 'closing figures');
  same(Closing.expected(5000, fig), 5000 + 10000 - 2000 - 2400, 'expected cash = start + cash sales - cash refunds - cash expenses');
  await DB.tx(['sales','refunds','expenses'], s => { s('sales').put(cash); s('sales').put(gc); refundsDay.forEach(x => s('refunds').put(x)); expenses.forEach(x => s('expenses').put(x)); });
  const closed = await Closing.close({date:day, startingCash:5000, actualCash:12000, notes:'ok'});
  same([closed.expected, closed.variance, Closing.describe(closed.variance)], [10600, 1400, 'Over ₱14.00'], 'closing saved with overage');
  const short = Closing.describe(-250);
  same(short, 'Short ₱2.50', 'shortage text');
  App.user = cashier;
  await fails(() => Closing.close({date:day, startingCash:0, actualCash:0}), 'cashier cannot replace an existing closing');
  App.user = admin;
  same((await Closing.close({date:day, startingCash:5000, actualCash:10600})).variance, 0, 'admin can close again');

  /* E. Exports */
  const data = {sales:[cash, {...gc, id:'c3', cashier:'=HYPERLINK("x")'}], refunds:refundsDay.map(x => ({...x, number:'JBH-X', reason:'a, "b"', user:'Admin'})), expenses, products:await DB.all('products'), logs:await DB.all('logs')};
  const rep = Exports.sales(data, [day, day], 'Daily');
  const csv = Exports.csv(rep);
  check(csv.startsWith('﻿') && csv.includes('Gross sales,170.00') && csv.includes('Net sales,'), 'csv has BOM and 2-decimal money');
  check(csv.includes("'=HYPERLINK"), 'csv blocks formulas');
  check(Exports.csv(Exports.refunds(data, [day, day], 'Daily')).includes('"a, ""b"""'), 'csv quotes commas and quotes');
  check(Exports.csv(Exports.expenses(data, [day, day], 'Daily')).includes('Total,,,,,'), 'expenses csv has a total');
  check(Exports.csv(Exports.inventory(data, [today, today], 'Daily')).includes('Stock now'), 'inventory csv');
  const big = {title:'Big', subtitle:'many rows', sections:[{heading:'Rows', columns:['No', 'Name', 'Amount'], rows:Array.from({length:200}, (_, i) => [i, 'Item (x) \\ ₱ ' + i, Exports.money(i * 100)])}]};
  const bytes = Exports.pdf(big), text = Array.from(bytes, b => String.fromCharCode(b)).join('');
  const pages = Number(/\/Count (\d+)/.exec(text)[1]);
  const xrefAt = Number(/startxref\n(\d+)/.exec(text)[1]);
  check(text.startsWith('%PDF-1.4') && text.trimEnd().endsWith('%%EOF') && pages > 1, `pdf has header, trailer and ${pages} pages`);
  check(text.slice(xrefAt, xrefAt + 4) === 'xref', 'pdf startxref points to the xref table');
  const entries = [...text.slice(xrefAt).matchAll(/(\d{10}) 00000 n /g)].map(m => Number(m[1]));
  check(entries.length > 4 && entries.every((o, i) => text.slice(o, o + 12).startsWith(`${i + 1} 0 obj`)), 'every pdf xref offset points to its object');
  check([...text.matchAll(/\/Length (\d+) >>\nstream\n/g)].every(m => { const from = m.index + m[0].length; return text.slice(from + Number(m[1]), from + Number(m[1]) + 10) === '\nendstream'; }), 'pdf stream lengths are exact');
  check(text.includes('PHP 19.00') && text.includes('Item \\(x\\) \\\\ PHP  5'), 'pdf shows PHP amounts and escapes text');
  check(Exports.pdf(Exports.sales(data, [day, day], 'Daily')).length > 500, 'sales pdf builds');

  /* F. Audit log */
  await Inventory.setStock('p02', 7, 'count');
  await Inventory.consume('p02', 1, 'staff meal');
  App.render = async () => {}; /* app.js is not loaded in the test page */
  Auth.logout('Logged out'); App.user = admin;
  await new Promise(res => setTimeout(res, 200));
  const actions = new Set((await DB.all('activity')).map(x => x.action));
  ['Order created','Order status','Sale cancelled','Refund','Cash closing','Cash closing replaced','Payment confirmed','Inventory adjusted','Logged out'].forEach(name =>
    check(actions.has(name), `audit log has "${name}"`));
  check((await DB.all('activity')).every(x => x.user && x.date && x.id), 'audit entries carry user and date');

  /* Backup and restore */
  await DB.put('users', {id:'u1', name:'Admin', role:'admin', salt:'s', hash:'h', active:true});
  const backup = await Backup.create();
  same(backup.version, Backup.VERSION, 'backup uses the new version');
  const parsed = Backup.parse(JSON.stringify(backup));
  ['refunds','counters','closings','activity'].forEach(n => same(parsed.data[n].length, backup[n].length, `backup keeps ${n}`));
  const old = JSON.parse(JSON.stringify(backup)); old.version = 2; ['refunds','counters','closings','activity'].forEach(n => delete old[n]);
  check(Backup.parse(JSON.stringify(old)).data.refunds.length === 0, 'version 2 backups still restore');
  const dup = JSON.parse(JSON.stringify(backup)); dup.sales[1].number = dup.sales[0].number;
  await fails(() => Backup.parse(JSON.stringify(dup)), 'backup with duplicate numbers is refused');
  const bad = JSON.parse(JSON.stringify(backup)); bad.refunds[0].amount = -5;
  await fails(() => Backup.parse(JSON.stringify(bad)), 'backup with a bad refund is refused');
  const before = {sales:(await DB.all('sales')).length, refunds:(await DB.all('refunds')).length, counters:(await DB.all('counters')).length};
  await Backup.restore(parsed.data);
  same({sales:(await DB.all('sales')).length, refunds:(await DB.all('refunds')).length, counters:(await DB.all('counters')).length}, before, 'restore brings back the same records');
  const after = await save();
  check(!numbers.includes(after.number), 'numbers continue after a restore without repeating');

  /* Screens */
  const root = $('view');
  for (const [name, expect] of [['history', 'Transactions'], ['closing', 'Cash closing'], ['reports', 'Download PDF'], ['activity', 'Activity log'], ['dashboard', 'Total sales'], ['expenses', 'Expenses']]) {
    try { await Views[name](root); check(root.textContent.includes(expect), `${name} screen shows "${expect}"`); }
    catch (e) { check(false, `${name} screen: ${e.message}`); }
  }
  await Views.history(root);
  const form = root.querySelector('[data-filters]');
  form.elements.method.value = 'GCash'; form.dispatchEvent(new Event('change'));
  const gcashRows = [...root.querySelectorAll('[data-list] .line')];
  check(gcashRows.length === 2 && gcashRows.every(row => row.textContent.includes('GCash')), 'history screen filters when a choice changes');
  await Receipts.show(r.id);
  const dlg = $('dlg').textContent;
  check(dlg.includes(r.number) && dlg.includes('Fully refunded') && dlg.includes('one item cold') && !dlg.includes('Cancel sale'), 'receipt shows number, refund history and hides cancel');
  const open = await save();
  await Receipts.show(open.id);
  check([...$('dlg').querySelectorAll('[data-do]')].map(b => b.dataset.do).join() === 'print,bluetooth,rawbt,save,step,refund,cancel', 'pending order shows printing, next-step, refund and cancel buttons');
  $('dlg').querySelector('[data-do=step]').click();
  await new Promise(res => setTimeout(res, 400));
  same(Orders.statusOf(await DB.get('sales', open.id)), 'preparing', 'step button moves the order to preparing');

  /* Pending payments hold stock */
  App.user = admin;
  const put = (id, stock) => DB.put('products', {id, name:'Item ' + id, category:'', price:1000, stock, minStock:null, available:true, archived:false});
  const prod = id => DB.get('products', id);
  const hold = (id, qty, over = {}) => save({status:'pending', paidAt:null, method:'GCash', received:null, change:null,
    items:[{productId:id, name:'Item ' + id, qty, price:1000}], total:qty * 1000, ...over});
  const seq = sale => Number(sale.number.slice(-3));

  await put('q01', 10);
  const heldA = await hold('q01', 4);
  let q = await prod('q01');
  same([q.stock, q.reserved, Products.free(q), heldA.reserved], [10, 4, 6, true], 'pending payment holds its items without changing the shelf count');
  same((await DB.all('logs')).filter(l => l.productId === 'q01' && l.type === 'reserve').length, 1, 'the hold is written to the stock history');
  const heldB = await hold('q01', 6);
  q = await prod('q01');
  same([q.stock, q.reserved, Products.free(q)], [10, 10, 0], 'a second pending payment can use the rest of the stock');
  check(Products.isOut(q) && !Products.canSell(q), 'a fully held product shows as out of stock in the POS');
  const salesBefore = (await DB.all('sales')).length;
  await fails(() => hold('q01', 1), 'a third pending payment cannot take held stock');
  await fails(() => save({items:[{productId:'q01', name:'Item q01', qty:1, price:1000}], total:1000}), 'a cash sale cannot take held stock');
  await fails(() => Inventory.consume('q01', 1, 'staff'), 'personal consumption cannot take held stock');
  await fails(() => Inventory.setStock('q01', 9, 'count'), 'stock cannot be set below the held amount');
  same([(await DB.all('sales')).length, (await prod('q01')).reserved], [salesBefore, 10], 'failed attempts leave no sale and no extra hold');

  await Payments.confirm(heldA.id);
  q = await prod('q01');
  const confirmedA = await DB.get('sales', heldA.id);
  same([q.stock, q.reserved, confirmedA.status, confirmedA.reserved], [6, 6, 'paid', false], 'confirming turns the hold into a sale (stock taken once)');
  await fails(() => Payments.confirm(heldA.id), 'a confirmed sale cannot be confirmed again');
  same([(await prod('q01')).stock, (await prod('q01')).reserved], [6, 6], 'stock is unchanged after the repeated confirm');
  same((await DB.all('logs')).filter(l => l.productId === 'q01' && l.type === 'sale' && l.note === heldA.number).map(l => [l.before, l.after, l.qty]), [[10, 6, 4]], 'one sale entry for the confirmed order');

  await Payments.cancel(heldB.id, 'customer left');
  q = await prod('q01');
  same([q.stock, q.reserved, Products.free(q), (await DB.get('sales', heldB.id)).reserved], [6, 0, 6, false], 'cancelling a pending payment releases its hold');
  await fails(() => Payments.cancel(heldB.id, 'again'), 'a cancelled sale cannot release stock twice');
  same((await prod('q01')).reserved, 0, 'stock is unchanged after the repeated cancel');
  check((await DB.all('logs')).some(l => l.productId === 'q01' && l.type === 'release' && l.qty === 6), 'the release is written to the stock history');
  await hold('q01', 6);
  same((await prod('q01')).reserved, 6, 'released stock can be held again');

  await put('q02', 10);
  const lastOk = await hold('q02', 1);
  const race = await Promise.allSettled(Array.from({length:5}, () => hold('q02', 3)));
  const winners = race.filter(r => r.status === 'fulfilled').map(r => r.value);
  q = await prod('q02');
  same([winners.length, q.reserved, q.stock], [3, 10, 10], 'five pending payments of 3 compete for 9 free: three win, two are refused');
  const nums = winners.map(seq).sort((x, y) => x - y);
  check(nums.every((n, i) => n === seq(lastOk) + 1 + i), 'refused attempts did not use up transaction numbers');

  await put('q03', 5);
  const oldPending = n => makeSale({status:'pending', paidAt:null, method:'GCash', received:null, change:null, number:n,
    items:[{productId:'q03', name:'Item q03', qty:2, price:1000}], total:2000});
  const legacy = oldPending('JBH-LEGACY-1'), legacy2 = oldPending('JBH-LEGACY-2');
  await DB.tx(['sales'], s => { s('sales').add(legacy); s('sales').add(legacy2); }); /* saved before holds existed: no reserved flag */
  await Payments.confirm(legacy.id);
  q = await prod('q03');
  same([q.stock, q.reserved || 0], [3, 0], 'a pending sale saved before holds existed still takes its stock when confirmed');
  await Payments.cancel(legacy2.id, 'test');
  q = await prod('q03');
  same([q.stock, q.reserved || 0], [3, 0], 'cancelling a pending sale saved before holds existed changes no stock');

  await put('q04', null);
  const untracked = await hold('q04', 50);
  q = await prod('q04');
  check(q.stock === null && !q.reserved && untracked.reserved === true, 'a product without tracked stock holds nothing');
  await Payments.confirm(untracked.id);
  same([(await DB.get('sales', untracked.id)).status, (await prod('q04')).stock], ['paid', null], 'untracked product still confirms normally');

  const everySale = await DB.all('sales'), everyProduct = await DB.all('products'), expectedHeld = {};
  everySale.filter(x => x.status === 'pending' && x.reserved).forEach(x => x.items.forEach(i => { expectedHeld[i.productId] = (expectedHeld[i.productId] || 0) + i.qty; }));
  same(everyProduct.filter(p => (p.reserved || 0) !== (expectedHeld[p.id] || 0)).map(p => p.id), [], 'held amounts always equal the pending sales that hold them');

  const heldBackup = Backup.parse(JSON.stringify(await Backup.create()));
  same(heldBackup.data.products.find(p => p.id === 'q02').reserved, 10, 'backup keeps held stock');
  const tooMuch = JSON.parse(JSON.stringify(await Backup.create()));
  tooMuch.products.find(p => p.id === 'q02').reserved = 99;
  await fails(() => Backup.parse(JSON.stringify(tooMuch)), 'backup that holds more than the stock is refused');

  /* Best sellers are grouped by product id */
  const timeToday = time => new Date(`${today}T${time}`).toISOString();
  const paidSale = (id, time, items, over = {}) => ({id, number:id, date:timeToday(time), paidAt:timeToday(time), status:'paid', method:'Cash', items,
    total:items.reduce((t, i) => t + i.qty * i.price, 0), ...over});
  const bestSales = [
    paidSale('b1', '08:00:00', [{productId:'r01', name:'Hungarian', qty:2, price:5000}]),
    paidSale('b2', '09:00:00', [{productId:'r01', name:'Hungarian Special', qty:3, price:6000}, {productId:'r02', name:'Egg', qty:1, price:2000}]),
    paidSale('b3', '10:00:00', [{productId:'', name:'Old Dish', qty:1, price:3000}]),
    paidSale('b4', '10:30:00', [{name:'Old Dish', qty:1, price:3000}]),
    paidSale('b5', '11:00:00', [{productId:'r02', name:'Egg', qty:99, price:2000}], {status:'pending', paidAt:null}),
    paidSale('b6', '11:30:00', [{productId:'r02', name:'Egg', qty:99, price:2000}], {status:'cancelled'})
  ];
  const bestSummary = Reports.summary(bestSales, [], [today, today]);
  same(bestSummary.best, [['Hungarian Special', 5, 28000], ['Old Dish', 2, 6000], ['Egg', 1, 2000]],
    'a renamed product is one entry with combined quantity, its latest name and correct revenue; pending and cancelled sales are left out');
  same([bestSummary.total, bestSummary.count], [36000, 4], 'sales totals are unchanged by the grouping');
  const bestHtml = Reports.best(bestSummary.best);
  check((bestHtml.match(/Hungarian/g) || []).length === 1 && bestHtml.includes('5 sold'), 'the best sellers list shows the renamed product once');
  const twoEggs = Reports.summary([paidSale('b7', '08:00:00', [{productId:'r02', name:'Egg', qty:1, price:100}, {productId:'r03', name:'Egg', qty:1, price:100}])], [], [today, today]);
  same(twoEggs.best.length, 2, 'two different products with the same name stay separate');
  const manyItems = Array.from({length:7}, (_, i) => ({productId:'m' + i, name:'M' + i, qty:i + 1, price:100}));
  same(Reports.summary([paidSale('b8', '08:00:00', manyItems)], [], [today, today]).best.map(b => b[0]), ['M6', 'M5', 'M4', 'M3', 'M2'], 'best sellers keep the top five, highest first');

  /* Phase 4A: database v6 migration. A real version 5 database is built by hand, then opened by the app code. */
  const oldName = 'jbh-test-v5-' + Date.now();
  const v5Stores = [['users','id'], ['products','id'], ['images','productId'], ['qrCodes','method'], ['sales','id'], ['logs','id'], ['expenses','id'],
    ['days','date'], ['proofs','saleId'], ['activity','id'], ['refunds','id'], ['counters','key'], ['closings','date']];
  const v5Data = {
    users:[{id:'mu1', name:'Mig Admin', role:'admin', salt:'s', hash:'h', active:true}],
    products:[{id:'mp1', name:'Mig Item', category:'Meals', price:1000, stock:10, reserved:4, minStock:2, available:true, archived:false}],
    sales:[{id:'ms1', number:'JBH-20300101-001', date:nowIso(), paidAt:null, status:'pending', reserved:true, method:'GCash', orderType:'dine-in', cashier:'Mig Admin',
      items:[{productId:'mp1', name:'Mig Item', qty:4, price:1000}], total:4000, received:null, change:null}],
    activity:[{id:'ma1', date:nowIso(), action:'Order created', detail:'x', userId:'mu1', user:'Mig Admin'}],
    counters:[{key:'JBH-20300101', value:1}],
    expenses:[{id:'me1', date:'2030-01-01', category:'Rice', amount:5000, user:'Mig Admin'}]
  };
  await new Promise((resolve, reject) => {
    const open = indexedDB.open(oldName, 5);
    open.onupgradeneeded = () => {
      v5Stores.forEach(([name, key]) => open.result.createObjectStore(name, {keyPath:key}));
      open.transaction.objectStore('sales').createIndex('number', 'number', {unique:true});
    };
    open.onsuccess = () => {
      const t = open.result.transaction(Object.keys(v5Data), 'readwrite');
      Object.entries(v5Data).forEach(([name, rows]) => rows.forEach(row => t.objectStore(name).put(row)));
      t.oncomplete = () => { open.result.close(); resolve(); };
      t.onerror = () => reject(t.error);
    };
    open.onerror = () => reject(open.error);
  });
  const mainDb = DB.db, mainName = DB.name;
  const openOld = async () => { DB.name = oldName; await DB.open(); };
  const countsOf = async () => Object.fromEntries(await Promise.all(Object.keys(v5Data).map(async n => [n, (await DB.all(n)).length])));
  await openOld();
  same(DB.db.version, DB.VERSION, 'a version 5 database upgrades to the current version');
  check(DB.stores.every(n => DB.db.objectStoreNames.contains(n)), 'every store exists after the upgrade');
  same(await countsOf(), {users:1, products:1, sales:1, activity:1, counters:1, expenses:1}, 'no existing record is lost or added by the upgrade');
  const migrated = await DB.get('products', 'mp1');
  same([migrated.name, migrated.stock, migrated.reserved, migrated.category], ['Mig Item', 10, 4, 'Meals'], 'products and held stock are untouched by the upgrade');
  same([(await DB.get('sales', 'ms1')).reserved, (await DB.get('sales', 'ms1')).number], [true, 'JBH-20300101-001'], 'pending sale and its hold survive the upgrade');
  same([(await DB.all('ingredients')).length, (await DB.all('recipes')).length], [0, 0], 'the new stores start empty');
  const idx = (store, name) => DB.db.transaction(store).objectStore(store).indexNames.contains(name);
  check(idx('ingredients', 'nameKey') && idx('recipes', 'ingredientIds') && idx('sales', 'number'), 'new indexes exist and the sales number index is kept');
  DB.db.close();
  await openOld();
  same(await countsOf(), {users:1, products:1, sales:1, activity:1, counters:1, expenses:1}, 'opening the upgraded database again changes nothing');
  DB.db.close();
  DB.db = mainDb; DB.name = mainName;
  indexedDB.deleteDatabase(oldName);

  /* Ingredients */
  App.user = admin;
  const rice = await Ingredients.save({name:'  Rice ', unit:'kg', stock:5, minStock:1, cost:6000});
  same([rice.name, rice.nameKey, rice.unit, rice.stock, rice.minStock, rice.cost, rice.archived], ['Rice', 'rice', 'kg', 5, 1, 6000, false], 'ingredient is saved with a clean name');
  const eggs = await Ingredients.save({name:'Eggs', unit:'pc', stock:30, minStock:null, cost:null});
  const oil = await Ingredients.save({name:'Cooking oil', unit:'L', stock:2.5, minStock:0.5, cost:null});
  same([eggs.cost, oil.stock], [null, 2.5], 'cost can be left empty and stock can have decimals');
  await fails(() => Ingredients.save({name:' rice', unit:'kg', stock:1}), 'duplicate ingredient name is refused');
  await fails(() => Ingredients.save({name:'RICE  ', unit:'g', stock:1}), 'duplicate name ignores capital letters and spaces');
  await fails(() => DB.tx(['ingredients'], s => { s('ingredients').add({...rice, id:'ing-other'}); }), 'the database itself refuses a duplicate ingredient name');
  for (const [label, bad] of [['empty name', {name:'  ', unit:'kg', stock:1}], ['unknown unit', {name:'Salt', unit:'lb', stock:1}],
    ['negative stock', {name:'Salt', unit:'kg', stock:-1}], ['too many decimals', {name:'Salt', unit:'kg', stock:1.2345}],
    ['stock that is not a number', {name:'Salt', unit:'kg', stock:NaN}], ['missing stock', {name:'Salt', unit:'kg'}],
    ['negative minimum', {name:'Salt', unit:'kg', stock:1, minStock:-2}], ['cost with centavo fractions', {name:'Salt', unit:'kg', stock:1, cost:1.5}],
    ['negative cost', {name:'Salt', unit:'kg', stock:1, cost:-100}], ['very long name', {name:'x'.repeat(61), unit:'kg', stock:1}]])
    await fails(() => Ingredients.save(bad), `invalid ingredient refused: ${label}`);
  same((await DB.all('ingredients')).length, 3, 'refused ingredients were not saved');
  const edited = await Ingredients.save({id:rice.id, name:'Rice', unit:'kg', stock:999, minStock:2, cost:6500});
  same([edited.stock, edited.minStock, edited.cost, edited.id], [5, 2, 6500, rice.id], 'editing keeps the id and never changes stock');
  await fails(() => Ingredients.save({id:'nope', name:'Ghost', unit:'kg', stock:1}), 'editing a missing ingredient is refused');
  App.user = cashier;
  await fails(() => Ingredients.save({name:'Salt', unit:'kg', stock:1}), 'cashier cannot add ingredients');
  App.user = admin;
  const ingActions = (await DB.all('activity')).map(a => a.action);
  check(ingActions.includes('Ingredient added') && ingActions.includes('Ingredient edited'), 'ingredient changes are written to the activity log');

  /* Recipes */
  await put('rp1', 20); await put('rp2', 20);
  check((await DB.get('recipes', 'rp1')) === undefined, 'a product starts without a recipe');
  const recipe = await Recipes.save('rp1', [{ingredientId:rice.id, qty:0.125}, {ingredientId:eggs.id, qty:2}]);
  same([recipe.lines.map(l => [l.qty, l.unit]), recipe.ingredientIds.length], [[[0.125, 'kg'], [2, 'pc']], 2], 'recipe keeps quantities and takes the unit from the ingredient');
  same(Recipes.problem(await DB.get('recipes', 'rp1'), new Map((await DB.all('ingredients')).map(i => [i.id, i]))), '', 'a saved recipe passes the consistency check');
  const lineOf = (ingredientId, qty) => ({ingredientId, qty});
  await fails(() => Recipes.save('missing', [lineOf(rice.id, 1)]), 'recipe for a missing product is refused');
  await fails(() => Recipes.save('rp2', []), 'recipe without ingredients is refused');
  await fails(() => Recipes.save('rp2', [lineOf('nope', 1)]), 'recipe with an unknown ingredient is refused');
  await fails(() => Recipes.save('rp2', [lineOf(rice.id, 1), lineOf(rice.id, 2)]), 'same ingredient twice is refused');
  for (const qty of [0, -1, 1.2345, NaN, '2', 1e7]) await fails(() => Recipes.save('rp2', [lineOf(rice.id, qty)]), `invalid recipe quantity refused: ${String(qty)}`);
  check((await DB.get('recipes', 'rp2')) === undefined, 'refused recipes were not saved');
  await fails(() => Ingredients.save({id:rice.id, name:'Rice', unit:'g', stock:0}), 'unit cannot change while a recipe uses the ingredient');
  const salt = await Ingredients.save({name:'Salt', unit:'kg', stock:1});
  same((await Ingredients.save({id:salt.id, name:'Salt', unit:'g', stock:0})).unit, 'g', 'unit can change when no recipe uses the ingredient');
  const archivedOne = await Ingredients.save({id:salt.id, name:'Salt', unit:'g', archived:true});
  await fails(() => Recipes.save('rp2', [lineOf(archivedOne.id, 1)]), 'archived ingredient cannot be added to a recipe');
  check((await Recipes.save('rp1', [lineOf(rice.id, 0.2)])).lines.length === 1, 'a recipe can be edited');
  App.user = cashier;
  await fails(() => Recipes.save('rp2', [lineOf(rice.id, 1)]), 'cashier cannot save recipes');
  await fails(() => Recipes.remove('rp1'), 'cashier cannot remove recipes');
  App.user = admin;

  const recipeSale = await save({items:[{productId:'rp1', name:'Item rp1', qty:2, price:1000}], total:2000});
  same([(await prod('rp1')).stock, (await DB.get('ingredients', rice.id)).stock], [18, 4.6],
    'selling a product with a recipe takes product stock and its ingredients (2 x 0.2 kg rice)');
  const plain = await save({items:[{productId:'rp2', name:'Item rp2', qty:1, price:1000}], total:1000});
  same((await prod('rp2')).stock, 19, 'a product without a recipe sells exactly as before');
  await Recipes.remove('rp1');
  check((await DB.get('recipes', 'rp1')) === undefined && (await prod('rp1')) !== undefined, 'removing a recipe leaves the product');
  await fails(() => Recipes.remove('rp1'), 'removing a recipe twice is refused');
  await Recipes.save('rp1', [lineOf(eggs.id, 3)]);
  await Products.remove('rp1');
  check((await DB.get('recipes', 'rp1')) === undefined, 'deleting a product also removes its recipe');
  const badRecipe = {productId:'rp2', lines:[{ingredientId:rice.id, qty:1, unit:'g'}], ingredientIds:[rice.id]};
  check(Recipes.problem(badRecipe, new Map([[rice.id, rice]])) !== '', 'consistency check catches a unit that does not match the ingredient');

  /* Backup and restore with ingredients and recipes */
  await Recipes.save('rp2', [lineOf(rice.id, 0.25), lineOf(oil.id, 0.05)]);
  const snapshot = await Backup.create();
  same([snapshot.version, snapshot.ingredients.length, snapshot.recipes.length], [Backup.VERSION, 4, 1], 'backup contains ingredients and recipes');
  const goodBackup = Backup.parse(JSON.stringify(snapshot));
  same([goodBackup.data.ingredients.length, goodBackup.data.recipes.length], [4, 1], 'backup with ingredients and recipes passes validation');
  same(goodBackup.data.products.find(p => p.id === 'q02').reserved, 10, 'held stock is kept in the backup');
  const older = JSON.parse(JSON.stringify(snapshot)); older.version = 4; ['ingredients','recipes','ingredientLogs'].forEach(n => delete older[n]);
  older.sales.forEach(x => { delete x.ingredientUse; delete x.ingredientState; });
  same([Backup.parse(JSON.stringify(older)).data.ingredients.length, Backup.parse(JSON.stringify(older)).data.recipes.length], [0, 0], 'version 4 backups (before ingredients) still restore');
  const tamper = (label, change) => { const copy = JSON.parse(JSON.stringify(snapshot)); change(copy); return fails(() => Backup.parse(JSON.stringify(copy)), `backup refused: ${label}`); };
  await tamper('recipe uses an unknown ingredient', b => { b.recipes[0].lines[0].ingredientId = 'ghost'; });
  await tamper('recipe for a missing product', b => { b.recipes[0].productId = 'ghost'; });
  await tamper('recipe unit differs from the ingredient', b => { b.recipes[0].lines[0].unit = 'g'; });
  await tamper('recipe with a bad quantity', b => { b.recipes[0].lines[0].qty = -1; });
  await tamper('recipe list does not match its lines', b => { b.recipes[0].ingredientIds = ['ghost']; });
  await tamper('two recipes for one product', b => { b.recipes.push(JSON.parse(JSON.stringify(b.recipes[0]))); });
  await tamper('ingredient with negative stock', b => { b.ingredients[0].stock = -1; });
  await tamper('ingredient with an unknown unit', b => { b.ingredients[0].unit = 'lb'; });
  await tamper('duplicate ingredient names', b => { const copy = {...b.ingredients[0], id:'ing-copy'}; b.ingredients.push(copy); });
  await tamper('duplicate ingredient ids', b => { b.ingredients.push({...b.ingredients[0]}); });
  await tamper('ingredient name that does not match its key', b => { b.ingredients[0].nameKey = 'something else'; });

  /* A restore that fails halfway must leave the current data exactly as it was */
  const stores = ['sales', 'products', 'ingredients', 'recipes', 'users', 'activity', 'refunds'];
  const state = async () => JSON.stringify(await Promise.all(stores.map(async n => (await DB.all(n)).sort((a, b) => String(a.id || a.productId).localeCompare(String(b.id || b.productId))))));
  const beforeRestore = await state();
  const broken = Backup.parse(JSON.stringify(snapshot)).data;
  broken.ingredients = [broken.ingredients[0], {...broken.ingredients[0], id:'ing-dup'}]; /* skips validation on purpose: the database must still refuse it */
  await fails(() => Backup.restore(broken), 'a restore the database rejects fails as a whole');
  check(await state() === beforeRestore, 'a failed restore leaves every existing record untouched');

  /* A good restore brings back the backed-up state, held stock included */
  await Ingredients.save({name:'Tinapa', unit:'pc', stock:4});
  await Backup.restore(goodBackup.data);
  const restored = await DB.all('ingredients');
  same([restored.length, (await DB.all('recipes')).length, restored.some(i => i.name === 'Tinapa')], [4, 1, false], 'restore returns ingredients and recipes to the backed-up state');
  same([(await prod('q02')).reserved, (await DB.all('sales')).filter(x => x.status === 'pending' && x.reserved).length > 0], [10, true], 'restore keeps held stock and pending holds');
  const afterRestore = await Recipes.save('rp2', [lineOf(rice.id, 0.3)]);
  check(afterRestore.lines[0].qty === 0.3, 'recipes can be edited after a restore');

  /* ===== Phase 4B: ingredient stock, costing, alerts and automatic deduction ===== */
  const ing = id => DB.get('ingredients', id);
  const logsOf = async id => (await DB.all('ingredientLogs')).filter(l => l.ingredientId === id);
  const move = (i, type, qty, unit, reason = 'test') => IngredientStock.move({ingredientId:i.id, type, qty, unit:unit || i.unit, reason});
  const setStock = (i, n) => move(i, 'adjust', n);
  const sell = (items, over = {}) => save({items:items.map(([id, n]) => ({productId:id, name:'Item ' + id, qty:n, price:1000})), total:items.reduce((t, [, n]) => t + n * 1000, 0), ...over});
  const pend = items => sell(items, {status:'pending', paidAt:null, method:'GCash', received:null, change:null});
  const snap = async () => JSON.stringify(await Promise.all(['products','ingredients','ingredientLogs','sales','counters','activity'].map(async n =>
    (await DB.all(n)).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))))));
  App.user = admin;
  const flour = await Ingredients.save({name:'Flour', unit:'kg', stock:10, minStock:2, cost:5000});
  const sugar = await Ingredients.save({name:'Sugar', unit:'g', stock:500, minStock:100, cost:10});
  const milk = await Ingredients.save({name:'Milk', unit:'L', stock:3, minStock:1, cost:8000});
  const pepper = await Ingredients.save({name:'Pepper', unit:'pc', stock:0, minStock:null, cost:null});

  /* Units */
  same([Units.convert(250, 'g', 'kg'), Units.convert(1.5, 'kg', 'g'), Units.convert(500, 'mL', 'L'), Units.convert(2, 'L', 'mL'), Units.convert(0.3, 'kg', 'g')],
    [0.25, 1500, 0.5, 2000, 300], 'kg/g and L/mL convert both ways');
  await fails(async () => Units.convert(1, 'kg', 'L'), 'weight cannot be converted to volume');
  await fails(async () => Units.convert(1, 'pc', 'g'), 'pieces cannot be converted to weight');
  await fails(async () => Units.convert(1, 'lb', 'kg'), 'unknown unit is refused');
  await fails(async () => Units.convert(0.5, 'g', 'kg'), 'a result with more than 3 decimals is refused, not rounded');
  same([Units.compatibleWith('kg'), Units.compatibleWith('mL'), Units.compatibleWith('pc')], [['kg','g'], ['L','mL'], ['pc']], 'units that can be entered for an ingredient');

  /* Stock in, stock out and adjustments */
  same((await logsOf(flour.id)).map(l => [l.type, l.qty, l.after]), [['initial', 10, 10]], 'starting stock is the first stock record');
  same((await move(flour, 'in', 2, 'kg', 'delivery')).stock, 12, 'stock in adds to the stock');
  same((await move(flour, 'in', 500, 'g')).stock, 12.5, 'stock in can be entered in grams for a kg ingredient');
  same((await move(flour, 'out', 2.5, 'kg', 'spilled')).stock, 10, 'stock out takes from the stock');
  const sampleLog = (await logsOf(flour.id)).find(l => l.type === 'out');
  same([sampleLog.qty, sampleLog.before, sampleLog.after, sampleLog.reason, sampleLog.user, sampleLog.unit, typeof sampleLog.date], [2.5, 12.5, 10, 'spilled', 'Admin', 'kg', 'string'],
    'a stock record keeps quantity, unit, before, after, reason, user and date');
  const adjusted = await setStock(flour, 8);
  const adjustLog = (await logsOf(flour.id)).find(l => l.type === 'adjust');
  same([adjusted.stock, adjustLog.qty, adjustLog.before, adjustLog.after], [8, 2, 10, 8], 'adjust sets the counted stock and records the difference');
  const countBefore = (await logsOf(flour.id)).length;
  await setStock(flour, 8);
  same((await logsOf(flour.id)).length, countBefore, 'adjusting to the same number records nothing');
  const flourLogs = await logsOf(flour.id);
  check(flourLogs.length === 5 && flourLogs.every(l => IngredientStock.logProblem(l) === ''), 'stock history has every movement and each record adds up');
  check((await DB.all('activity')).filter(a => a.action === 'Ingredient stock').length >= 4, 'stock changes are written to the activity log');
  const beforeBad = await snap();
  await fails(() => move(flour, 'out', 50, 'kg', 'too much'), 'stock out cannot make stock negative');
  await fails(() => move(flour, 'out', 8000.001, 'g', 'too much'), 'stock out in another unit cannot make stock negative either');
  await fails(() => move(flour, 'out', 1, 'kg', ''), 'stock out needs a reason');
  await fails(() => move(flour, 'adjust', 3, 'kg', ''), 'an adjustment needs a reason');
  await fails(() => move(flour, 'out', 0, 'kg'), 'quantity must be more than zero');
  await fails(() => move(flour, 'in', -1, 'kg'), 'a negative quantity is refused');
  await fails(() => move(flour, 'adjust', -1, 'kg'), 'a negative count is refused');
  await fails(() => move(flour, 'in', NaN, 'kg'), 'a quantity that is not a number is refused');
  await fails(() => IngredientStock.move({ingredientId:flour.id, type:'in', qty:'5', unit:'kg'}), 'a quantity given as text is refused');
  await fails(() => move(flour, 'in', 1, 'L'), 'stock in with an incompatible unit is refused');
  await fails(() => move(flour, 'in', 0.5, 'g'), 'stock in that is too precise for the unit is refused');
  await fails(() => move(flour, 'in', 2e6, 'kg'), 'an impossible quantity is refused');
  await fails(() => move({id:'nope', unit:'kg'}, 'in', 1), 'stock in for a missing ingredient is refused');
  await fails(() => IngredientStock.move({ingredientId:flour.id, type:'steal', qty:1, unit:'kg', reason:'x'}), 'an unknown movement type is refused');
  check(await snap() === beforeBad, 'refused movements change no stock, history or activity');
  App.user = cashier;
  await fails(() => move(flour, 'in', 1, 'kg'), 'cashier cannot stock in');
  await fails(() => move(flour, 'out', 1, 'kg'), 'cashier cannot stock out');
  await fails(() => setStock(flour, 1), 'cashier cannot adjust stock');
  App.user = admin;
  check(await snap() === beforeBad, 'cashier attempts changed nothing');

  /* Costing */
  same([Costing.line(flour, 250, 'g'), Costing.line(flour, 0.5, 'kg'), Costing.line(sugar, 2, 'kg'), Costing.line(milk, 250, 'mL')], [1250, 2500, 20000, 2000],
    'ingredient cost is worked out across kg/g and L/mL');
  same(Costing.line(pepper, 3, 'pc'), null, 'an ingredient without a cost gives no cost, not zero');
  await fails(async () => Costing.line(flour, 1, 'L'), 'costing with an incompatible unit is refused');
  same([Costing.per(flour, 'g'), Costing.per(sugar, 'kg'), Costing.per(pepper, 'pc')], [5, 10000, null], 'cost per another unit');
  await put('dp1', 50); await put('dp2', 50); await put('dp3', 50); await put('dp5', 50);
  await Recipes.save('dp1', [lineOf(flour.id, 0.25), lineOf(sugar.id, 50)]);
  await Recipes.save('dp2', [lineOf(flour.id, 0.1)]);
  await Recipes.save('dp5', [lineOf(flour.id, 0.1), lineOf(pepper.id, 2)]);
  const byId = new Map((await DB.all('ingredients')).map(i => [i.id, i]));
  const cost1 = Costing.recipe(await DB.get('recipes', 'dp1'), byId);
  same([cost1.total, cost1.lines.map(l => l.cost), cost1.complete, cost1.missing], [1750, [1250, 500], true, []], 'recipe cost per serving with a breakdown per ingredient');
  const cost5 = Costing.recipe(await DB.get('recipes', 'dp5'), byId);
  same([cost5.total, cost5.complete, cost5.missing], [500, false, ['Pepper']], 'a recipe with an ingredient without cost is reported as incomplete');
  const wrongUnit = Costing.recipe({productId:'x', lines:[{ingredientId:flour.id, qty:1, unit:'L'}]}, byId);
  const ghost = Costing.recipe({productId:'x', lines:[{ingredientId:'ghost', qty:1, unit:'kg'}]}, byId);
  same([wrongUnit.complete, wrongUnit.invalid, ghost.complete], [false, ['Flour'], false], 'recipe costing refuses incompatible units and missing ingredients');

  /* Low-stock and out-of-stock alerts */
  await setStock(flour, 10);
  same([IngredientStock.status(await ing(flour.id)), IngredientStock.status(await ing(pepper.id))], ['ok', 'out'], 'enough stock is sufficient and zero stock is out');
  await setStock(flour, 2);
  same(IngredientStock.status(await ing(flour.id)), 'low', 'stock at the minimum is low');
  await move(flour, 'in', 1, 'kg');
  same(IngredientStock.status(await ing(flour.id)), 'ok', 'a stock in clears the low alert');
  await setStock(flour, 0);
  same(IngredientStock.status(await ing(flour.id)), 'out', 'stock out to zero shows out of stock');
  await setStock(flour, 10);
  same(IngredientStock.alerts(await DB.all('ingredients')).map(i => i.name), ['Pepper'], 'only low or out ingredients are listed as alerts');
  same(Object.values(IngredientStock.STATUS_LABELS), ['Sufficient', 'Low', 'Out of stock'], 'the three statuses have different names');

  /* Automatic deduction */
  await setStock(sugar, 500);
  const stocks = async () => [(await ing(flour.id)).stock, (await ing(sugar.id)).stock];
  const saleA = await sell([['dp1', 2], ['dp3', 1]]);
  same(await stocks(), [9.5, 400], 'a paid sale takes ingredients for the quantity sold');
  const savedA = await DB.get('sales', saleA.id);
  same([savedA.ingredientState, savedA.ingredientUse.length, savedA.ingredientUse[0].perServing], ['used', 2, 0.25], 'the sale remembers what it used');
  same((await prod('dp3')).stock, 49, 'the product without a recipe still sells normally');
  const sugarSaleLog = (await logsOf(sugar.id)).find(l => l.type === 'sale');
  same([sugarSaleLog.qty, sugarSaleLog.number, sugarSaleLog.saleId], [100, saleA.number, saleA.id], 'the ingredient record names the sale');
  const stocksBefore = await stocks(), logCount = (await DB.all('ingredientLogs')).length;
  await sell([['dp3', 3]]);
  same([await stocks(), (await DB.all('ingredientLogs')).length], [stocksBefore, logCount], 'a product without a recipe never touches ingredients');
  await DB.put('recipes', {productId:'dp3', lines:[{ingredientId:flour.id, qty:1, unit:'g'}], ingredientIds:[flour.id]});
  await sell([['dp3', 1]]);
  same(await stocks(), stocksBefore, 'a recipe that is not valid is not deducted');
  await DB.remove('recipes', 'dp3');
  const saleB = await sell([['dp1', 1], ['dp2', 2]]);
  same([(await ing(flour.id)).stock, (await DB.get('sales', saleB.id)).ingredientUse.length], [9.05, 3], 'products sharing an ingredient are added up');
  same((await DB.all('ingredientLogs')).filter(l => l.saleId === saleB.id && l.ingredientId === flour.id).length, 1, 'one record per ingredient for a sale');
  /* Cancelling gives back exactly what was taken, even if the recipe was edited meanwhile */
  await Recipes.save('dp1', [lineOf(flour.id, 1), lineOf(sugar.id, 50)]);
  await setStock(flour, 9.5); await setStock(sugar, 400);
  await Payments.cancel(saleA.id, 'customer left');
  same(await stocks(), [10, 500], 'a cancelled paid sale returns the ingredients it took, not what the edited recipe says');
  same([(await DB.get('sales', saleA.id)).ingredientState, (await logsOf(flour.id)).filter(l => l.type === 'cancel').length], ['returned', 1], 'the cancelled sale is marked as returned');
  await fails(() => Payments.cancel(saleA.id, 'again'), 'a sale cannot be cancelled twice');
  same(await stocks(), [10, 500], 'cancelling twice does not return ingredients twice');
  await Recipes.save('dp1', [lineOf(flour.id, 0.25), lineOf(sugar.id, 50)]);

  /* Not enough ingredients: the whole sale is refused and nothing changes */
  await setStock(flour, 10);
  const beforeShort = await snap();
  await fails(() => sell([['dp1', 50]]), 'a sale needing more ingredients than free is refused');
  await fails(() => sell([['dp1', 1], ['dp5', 1]]), 'one product short of an ingredient refuses the whole sale');
  check(await snap() === beforeShort, 'a refused sale leaves ingredients, products, history, sales and numbers exactly as they were');
  const usedNumbers = (await DB.all('sales')).filter(x => x.number && x.number.startsWith('JBH-' + dayKey().replaceAll('-', ''))).map(x => Number(x.number.slice(-3)));
  const nextNumber = await sell([['dp3', 1]]);
  same(Number(nextNumber.number.slice(-3)) - Math.max(...usedNumbers), 1, 'a refused sale does not use up a transaction number');

  /* Pending QR payments */
  await setStock(flour, 10); await setStock(sugar, 500); await put('dp1', 50);
  const pendA = await pend([['dp1', 4]]);
  const heldFlour = await ing(flour.id);
  same([heldFlour.stock, heldFlour.reserved, IngredientStock.free(heldFlour), (await DB.get('sales', pendA.id)).ingredientState], [10, 1, 9, 'held'], 'a pending payment holds ingredients without changing the shelf count');
  same((await logsOf(flour.id)).filter(l => l.type === 'reserve').length, 1, 'the hold is recorded');
  await fails(() => pend([['dp1', 40]]), 'a pending payment cannot hold more than is free');
  same((await ing(flour.id)).reserved, 1, 'a refused hold changes nothing');
  await fails(() => sell([['dp1', 40]]), 'a paid sale cannot use ingredients that are held');
  await fails(() => move(flour, 'out', 9.5, 'kg'), 'stock out cannot use held ingredients');
  await fails(() => setStock(flour, 0.5), 'stock cannot be adjusted below the held amount');
  same(IngredientStock.status({...heldFlour, stock:1, reserved:1}), 'out', 'held ingredients count as not free for the alerts');
  await Payments.confirm(pendA.id);
  same([(await ing(flour.id)).stock, (await ing(flour.id)).reserved, (await DB.get('sales', pendA.id)).ingredientState], [9, 0, 'used'], 'confirming turns the hold into a deduction');
  await fails(() => Payments.confirm(pendA.id), 'a sale cannot be confirmed twice');
  same((await ing(flour.id)).stock, 9, 'confirming twice does not take ingredients twice');
  same((await logsOf(flour.id)).filter(l => l.type === 'sale' && l.saleId === pendA.id).length, 1, 'only one deduction is recorded for the sale');
  const pendB = await pend([['dp1', 4]]);
  await Payments.cancel(pendB.id, 'never paid');
  same([(await ing(flour.id)).stock, (await ing(flour.id)).reserved, (await DB.get('sales', pendB.id)).ingredientState], [9, 0, 'released'], 'cancelling a pending payment releases the hold');
  await fails(() => Payments.cancel(pendB.id, 'again'), 'a pending payment cannot be cancelled twice');
  await fails(() => Payments.confirm(pendB.id), 'a cancelled pending payment cannot be confirmed');
  same([(await ing(flour.id)).stock, (await ing(flour.id)).reserved], [9, 0], 'nothing is released or deducted twice');
  /* A pending sale from before ingredients were tracked has no saved use and is left alone */
  await DB.put('products', {id:'dp1', name:'Item dp1', category:'', price:1000, stock:50, reserved:2, minStock:null, available:true, archived:false});
  const preTrackSale = {...makeSale({status:'pending', paidAt:null, method:'GCash', items:[{productId:'dp1', name:'Item dp1', qty:2, price:1000}], total:2000}), number:'JBH-20990101-001', reserved:true};
  await DB.put('sales', preTrackSale);
  await Payments.confirm(preTrackSale.id);
  same([(await ing(flour.id)).stock, (await prod('dp1')).stock, (await DB.get('sales', preTrackSale.id)).ingredientState], [9, 48, undefined], 'an old pending sale is confirmed without touching ingredients');

  /* Refunds */
  await setStock(flour, 10); await setStock(sugar, 500); await put('dp1', 50);
  const rf = await sell([['dp1', 4]]);
  same(await stocks(), [9, 300], 'sale for the refund tests');
  const give = (n, restock) => Refunds.create(rf.id, {amount:n * 1000, reason:'test', method:'Cash', items:[{productId:'dp1', qty:n}], restock});
  const r1 = await give(1, true);
  same([await stocks(), r1.ingredientsReturned.map(x => x.qty)], [[9.25, 350], [0.25, 50]], 'a refund with the items put back returns their ingredients');
  same((await logsOf(flour.id)).filter(l => l.type === 'refund').length, 1, 'the refund is recorded in the stock history');
  const r2 = await give(1, false);
  same([await stocks(), r2.ingredientsReturned], [[9.25, 350], undefined], 'a refund without "put back" returns no ingredients');
  await give(2, true);
  same(await stocks(), [9.75, 450], 'a later refund returns only its own ingredients');
  const beforeOver = await snap();
  await fails(() => give(1, true), 'refunding more than was sold is refused');
  check(await snap() === beforeOver, 'a refused refund returns nothing');
  await fails(() => Payments.cancel(rf.id, 'late'), 'a refunded sale cannot be cancelled, so ingredients cannot come back twice');
  same(await stocks(), [9.75, 450], 'ingredients are never returned twice for one sale');
  const legacyRefund = await Refunds.create(preTrackSale.id, {amount:1000, reason:'test', method:'Cash', items:[{productId:'dp1', qty:1}], restock:true});
  same([await stocks(), legacyRefund.ingredientsReturned], [[9.75, 450], undefined], 'refunding an old sale returns no ingredients');

  /* Concurrent sales cannot use the same ingredients */
  await setStock(flour, 1); await setStock(sugar, 500); await put('dp1', 50);
  const results = await Promise.allSettled(Array.from({length:6}, () => sell([['dp1', 1]])));
  const won = results.filter(r => r.status === 'fulfilled').length;
  same([won, (await ing(flour.id)).stock, (await ing(sugar.id)).stock, (await prod('dp1')).stock], [4, 0, 300, 46], 'six sales at once share 1 kg of flour: only four can be made');
  check(results.filter(r => r.status === 'rejected').every(r => /Not enough Flour/.test(r.reason.message)), 'the others are refused because of the missing ingredient');
  const mixed = await Promise.allSettled([sell([['dp1', 1]]), pend([['dp1', 1]]), sell([['dp3', 1]])]);
  same(mixed.map(r => r.status), ['rejected', 'rejected', 'fulfilled'], 'sales needing an empty ingredient fail while others still go through');
  same(IngredientStock.free(await ing(flour.id)), 0, 'ingredients never go below zero');

  /* Stock history stays consistent after everything above */
  const everyLog = await DB.all('ingredientLogs');
  check(everyLog.every(l => IngredientStock.logProblem(l) === ''), 'every stock record adds up');
  for (const i of await DB.all('ingredients')) {
    const own = everyLog.filter(l => l.ingredientId === i.id && l.type !== 'reserve' && l.type !== 'release');
    const delta = own.reduce((t, l) => Units.round3(t + (l.after - l.before)), 0);
    check(Units.round3(delta) === i.stock || !own.length, `history of ${i.name} adds up to its stock (${delta} vs ${i.stock})`);
  }

  /* Cart check used by the POS screen */
  await setStock(flour, 0.3);
  const recipeMap = new Map((await DB.all('recipes')).map(r => [r.productId, r])), ingMap = new Map((await DB.all('ingredients')).map(i => [i.id, i]));
  same([...IngredientStock.shortages([{productId:'dp1', qty:1}, {productId:'dp2', qty:1}], recipeMap, ingMap).keys()].sort(), ['dp1', 'dp2'], 'the cart check flags every product that needs an ingredient that is short');
  same(IngredientStock.shortages([{productId:'dp3', qty:5}], recipeMap, ingMap).size, 0, 'the cart check ignores products without a recipe');
  await setStock(flour, 10);

  /* Screens */
  const box = document.createElement('div');
  await Views.ingredients(box);
  check(box.textContent.includes('Flour') && box.textContent.includes('Alerts') && box.textContent.includes('per serving'), 'the Ingredients screen shows stock, alerts and recipe costs');
  const posBox = document.createElement('div');
  await Views.pos(posBox);
  check(posBox.querySelector('[data-grid]') !== null, 'the POS screen still opens');

  /* Backup and restore with stock history */
  const full = await Backup.create();
  same([full.version, full.ingredientLogs.length > 0, full.sales.some(x => x.ingredientUse)], [Backup.VERSION, true, true], 'backup includes stock history and what sales used');
  const parsedFull = Backup.parse(JSON.stringify(full)).data;
  same([parsedFull.ingredientLogs.length, parsedFull.sales.filter(x => x.ingredientUse).length], [full.ingredientLogs.length, full.sales.filter(x => x.ingredientUse).length], 'a backup with stock history passes validation');
  const v5 = JSON.parse(JSON.stringify(full)); v5.version = 5; delete v5.ingredientLogs;
  v5.sales.forEach(x => { delete x.ingredientUse; delete x.ingredientState; }); v5.refunds.forEach(x => delete x.ingredientsReturned);
  same(Backup.parse(JSON.stringify(v5)).data.ingredientLogs.length, 0, 'version 5 backups (before stock history) still restore');
  const badBackup = (label, change) => { const copy = JSON.parse(JSON.stringify(full)); change(copy); return fails(() => Backup.parse(JSON.stringify(copy)), `backup refused: ${label}`); };
  await badBackup('stock record with an unknown type', b => { b.ingredientLogs[0].type = 'teleport'; });
  await badBackup('stock record that does not add up', b => { b.ingredientLogs[0].after += 1; });
  await badBackup('stock record with a negative amount', b => { b.ingredientLogs[0].qty = -1; });
  await badBackup('stock record without a date', b => { delete b.ingredientLogs[0].date; });
  await badBackup('stock record for a missing ingredient', b => { b.ingredientLogs[0].ingredientId = 'ghost'; });
  await badBackup('stock record with an unknown unit', b => { b.ingredientLogs[0].unit = 'lb'; });
  await badBackup('two stock records with one id', b => { b.ingredientLogs.push({...b.ingredientLogs[0]}); });
  await badBackup('stock records that are not a list', b => { b.ingredientLogs = {}; });
  await badBackup('held stock above the stock', b => { b.ingredients[0].reserved = b.ingredients[0].stock + 1; });
  await badBackup('sale with ingredient use but no state', b => { delete b.sales.find(x => x.ingredientUse).ingredientState; });
  await badBackup('sale with an unknown ingredient state', b => { b.sales.find(x => x.ingredientUse).ingredientState = 'maybe'; });
  await badBackup('sale that used an ingredient that is missing', b => { b.sales.find(x => x.ingredientUse).ingredientUse[0].ingredientId = 'ghost'; });
  await badBackup('sale with a negative ingredient amount', b => { b.sales.find(x => x.ingredientUse).ingredientUse[0].qty = -1; });
  await badBackup('refund that returned an ingredient that is missing', b => { b.refunds.find(x => x.ingredientsReturned).ingredientsReturned[0].ingredientId = 'ghost'; });
  const safe = await snap();
  const broken4b = Backup.parse(JSON.stringify(full)).data;
  broken4b.ingredients = [broken4b.ingredients[0], {...broken4b.ingredients[0], id:'ing-dup'}];
  await fails(() => Backup.restore(broken4b), 'a restore the database rejects fails as a whole');
  check(await snap() === safe, 'a failed restore leaves ingredients, stock history and sales untouched');
  /* A good restore brings back the backed-up stock and history, and deduction keeps working */
  const savedFlour = (await ing(flour.id)).stock, savedLogs = (await DB.all('ingredientLogs')).length;
  await setStock(flour, 3);
  await sell([['dp2', 1]]);
  await Backup.restore(Backup.parse(JSON.stringify(full)).data);
  same([(await ing(flour.id)).stock, (await DB.all('ingredientLogs')).length], [savedFlour, savedLogs], 'restore returns ingredient stock and history to the backed-up state');
  const afterBackup = await sell([['dp2', 1]]);
  same([(await ing(flour.id)).stock, (await DB.get('sales', afterBackup.id)).ingredientState], [Units.round3(savedFlour - 0.1), 'used'], 'sales still deduct ingredients after a restore');

  /* Database migration from version 6: ingredients that already have stock get one opening record */
  const v6Name = 'jbh-test-v6-' + Date.now();
  const v6Stores = [...v5Stores, ['ingredients','id'], ['recipes','productId']];
  await new Promise((resolve, reject) => {
    const open = indexedDB.open(v6Name, 6);
    open.onupgradeneeded = () => {
      v6Stores.forEach(([name, key]) => open.result.createObjectStore(name, {keyPath:key}));
      open.transaction.objectStore('sales').createIndex('number', 'number', {unique:true});
      open.transaction.objectStore('ingredients').createIndex('nameKey', 'nameKey', {unique:true});
      open.transaction.objectStore('recipes').createIndex('ingredientIds', 'ingredientIds', {multiEntry:true});
    };
    open.onsuccess = () => {
      const t = open.result.transaction(['users','ingredients','recipes','products'], 'readwrite');
      t.objectStore('users').put({id:'mu1', name:'Mig Admin', role:'admin', salt:'s', hash:'h', active:true});
      t.objectStore('products').put({id:'mp1', name:'Mig Item', category:'', price:1000, stock:10, minStock:null, available:true, archived:false});
      t.objectStore('ingredients').put({id:'mi1', name:'Old Rice', nameKey:'old rice', unit:'kg', stock:5, minStock:1, cost:6000, archived:false, updatedAt:'2030-01-01T00:00:00.000Z'});
      t.objectStore('ingredients').put({id:'mi2', name:'Old Salt', nameKey:'old salt', unit:'g', stock:0, minStock:null, cost:null, archived:false, updatedAt:'2030-01-01T00:00:00.000Z'});
      t.objectStore('recipes').put({productId:'mp1', lines:[{ingredientId:'mi1', qty:0.2, unit:'kg'}], ingredientIds:['mi1'], updatedAt:'2030-01-01T00:00:00.000Z', updatedBy:'Mig Admin'});
      t.oncomplete = () => { open.result.close(); resolve(); };
      t.onerror = () => reject(t.error);
    };
    open.onerror = () => reject(open.error);
  });
  const keepDb = DB.db, keepName = DB.name;
  DB.name = v6Name; await DB.open();
  const migratedLogs = await DB.all('ingredientLogs');
  same([DB.db.version, migratedLogs.length, migratedLogs[0] && [migratedLogs[0].ingredientId, migratedLogs[0].type, migratedLogs[0].qty, migratedLogs[0].before, migratedLogs[0].after]],
    [DB.VERSION, 1, ['mi1', 'initial', 5, 0, 5]], 'a version 6 database upgrades and gets an opening record only for ingredients that have stock');
  check(migratedLogs.every(l => IngredientStock.logProblem(l) === ''), 'the opening record is valid');
  const migratedRice = await DB.get('ingredients', 'mi1');
  same([migratedRice.stock, migratedRice.cost, (await DB.all('recipes')).length, (await DB.all('products')).length, (await DB.all('users')).length], [5, 6000, 1, 1, 1], 'ingredients, recipes, products and users are untouched by the upgrade');
  DB.db.close();
  await DB.open();
  same((await DB.all('ingredientLogs')).length, 1, 'opening the upgraded database again adds nothing');
  DB.db.close();
  DB.db = keepDb; DB.name = keepName;
  indexedDB.deleteDatabase(v6Name);

  /* ===== Phase 4C: security and database protection ===== */
  App.user = admin;
  const failText = async fn => { try { await fn(); return ''; } catch (e) { return e.message; } };
  const policy = (pw, name = 'Someone') => { try { Auth.checkPassword(name, pw); return ''; } catch (e) { return e.message; } };

  /* Password rules */
  const refusedPasswords = [['Ab1!xyZ', 'only 7 characters'], ['12345678', 'numbers only'], ['aaaaaaaa', 'one repeated character'], ['abc1abc1', 'a short repeated pattern'],
    ['purplebanan', 'one kind of character and under 12'], ['Password1', 'a common password with a number'], ['qwerty123', 'a common password'], ['Janet!2026ab', 'has the shop name'],
    ['MyKitchen#99', 'has the word kitchen'], ['Abcdef#9xK', 'a run of letters'], ['987654Zq!', 'a run of numbers'], ['Xqwerty!9', 'a keyboard row'], ['abcdabcdabcd', 'a repeated pattern'], ['Zzzzzz#19', 'the same letter again and again']];
  for (const [pw, why] of refusedPasswords) check(policy(pw) !== '', `password refused: ${why}`);
  check(policy('Maricel#2026x', 'Maricel') !== '', 'password refused: contains the username');
  check(policy('rosa-7Zq!kf', 'Rosario Santos') === '', 'a short username part does not block a good password');
  for (const pw of ['Tr0ub4dor&3', 'purplebananas', 'kapeng-barako-2026', 'Salamat#Po9x', 'Maayos na umaga 7'])
    same(policy(pw), '', `password accepted: ${pw.replace(/./g, (c, i) => i < 3 ? c : '*')}`);

  /* Password hashes: new accounts, old accounts, and upgrading without forcing anything */
  const goodPw = 'Maayos-na-Umaga-91';
  const fresh = await Auth.makeUser('Nora New', goodPw, 'cashier');
  same([fresh.iterations, await Auth.verify(fresh, goodPw), await Auth.verify(fresh, goodPw + 'x')], [310000, true, false], 'a new account uses 310,000 iterations and verifies');
  await DB.put('users', fresh);
  const oldSalt = Auth.hex(crypto.getRandomValues(new Uint8Array(16)));
  const oldAccount = {id:'u-legacy', name:'Lena Legacy', role:'admin', salt:oldSalt, hash:await Auth.hash(goodPw, oldSalt, 150000), active:true};
  await DB.put('users', oldAccount);
  same([await Auth.verify(oldAccount, goodPw), await Auth.verify(oldAccount, 'wrong-Pass-1'), Auth.iterationsOf(oldAccount)], [true, false, 150000], 'an old account without a count still verifies with 150,000');
  await DB.put('users', {id:'u-off', name:'Pia Disabled', role:'cashier', salt:'a', hash:'b', active:false});
  localStorage.removeItem(Auth.GUARD_KEY);
  const wrongTry = 'WrongPass#123';
  const wrongForOld = await failText(() => Auth.login('Lena Legacy', wrongTry));
  const afterWrong = await DB.get('users', 'u-legacy');
  same([wrongForOld, afterWrong.hash === oldAccount.hash, afterWrong.iterations], ['Wrong username or password.', true, undefined], 'a wrong password does not change or upgrade the account');
  const upgraded = await Auth.login('lena legacy', goodPw);
  const savedUpgrade = await DB.get('users', 'u-legacy');
  same([upgraded.iterations, savedUpgrade.iterations, savedUpgrade.salt !== oldSalt, savedUpgrade.hash !== oldAccount.hash, await Auth.verify(savedUpgrade, goodPw)], [310000, 310000, true, true, true],
    'the right password logs in and quietly upgrades an old account');
  same([savedUpgrade.id, savedUpgrade.name, savedUpgrade.role, savedUpgrade.active], ['u-legacy', 'Lena Legacy', 'admin', true], 'the upgrade keeps the rest of the account as it was');
  check((await DB.all('activity')).some(a => a.action === 'Password security upgraded' && a.userId === 'u-legacy'), 'the upgrade is written to the activity log');
  same((await Auth.login('Lena Legacy', goodPw)).hash, savedUpgrade.hash, 'logging in again does not change an upgraded account');
  const newBefore = (await DB.get('users', fresh.id)).hash;
  await Auth.login('Nora New', goodPw);
  same((await DB.get('users', fresh.id)).hash, newBefore, 'a new account is not rewritten at login');
  same(await failText(() => Auth.login('Pia Disabled', 'anything-Goes-1')), 'Wrong username or password.', 'a disabled account cannot log in');
  /* Two logins at the same moment, and an account changed while it was being upgraded */
  const raceSalt = Auth.hex(crypto.getRandomValues(new Uint8Array(16)));
  await DB.put('users', {id:'u-race', name:'Rey Race', role:'cashier', salt:raceSalt, hash:await Auth.hash(goodPw, raceSalt, 150000), active:true});
  const both = await Promise.allSettled([Auth.login('Rey Race', goodPw), Auth.login('Rey Race', goodPw)]);
  const raced = await DB.get('users', 'u-race');
  same([both.map(r => r.status), raced.iterations, await Auth.verify(raced, goodPw)], [['fulfilled', 'fulfilled'], 310000, true], 'two logins at once both work and leave a valid upgraded account');
  const snapshotOld = {id:'u-race2', name:'Ron Race', role:'cashier', salt:'oldsalt', hash:await Auth.hash(goodPw, 'oldsalt', 150000), active:true};
  const changedMeanwhile = {...snapshotOld, salt:'resetsalt', hash:await Auth.hash('Another-Pass-55', 'resetsalt'), iterations:310000};
  await DB.put('users', changedMeanwhile);
  const back = await Auth.upgradeHash(snapshotOld, goodPw);
  same([(await DB.get('users', 'u-race2')).hash === changedMeanwhile.hash, back === snapshotOld], [true, true], 'an account changed while it was being upgraded is not overwritten');
  await DB.put('users', {...snapshotOld, id:'u-race3', name:'Rio Race'});
  await DB.remove('users', 'u-race3');
  same((await Auth.upgradeHash({...snapshotOld, id:'u-race3'}, goodPw)).id, 'u-race3', 'an account deleted while it was being upgraded is not brought back');
  check((await DB.get('users', 'u-race3')) === undefined, 'nothing was written for the deleted account');

  /* Failed logins are counted for each account on its own */
  localStorage.removeItem(Auth.GUARD_KEY);
  const lockedText = /^Too many tries\. Wait \d+ seconds\.$/;
  for (let i = 0; i < 4; i++) await failText(() => Auth.login('Lena Legacy', wrongTry));
  same(await failText(() => Auth.login('Lena Legacy', goodPw)) === '', true, 'four wrong tries do not lock an account');
  same(Auth.readGuard()['lena legacy'], undefined, 'a right password clears that account\'s count');
  for (let i = 0; i < 5; i++) await failText(() => Auth.login('Lena Legacy', wrongTry));
  const lenaLocked = await failText(() => Auth.login('Lena Legacy', goodPw));
  check(lockedText.test(lenaLocked), 'the fifth wrong try locks the account, even for the right password: ' + lenaLocked);
  same((await Auth.login('Nora New', goodPw)).name, 'Nora New', 'another account can still log in while one is locked');
  same(await failText(() => Auth.login('Nora New', wrongTry)), 'Wrong username or password.', 'a wrong try on another account is counted on its own');
  same([Auth.readGuard()['nora new'].tries, Auth.readGuard()['lena legacy'].tries], [1, 5], 'each account has its own count');
  for (let i = 0; i < 5; i++) await failText(() => Auth.login('Nobody Here', wrongTry));
  check(lockedText.test(await failText(() => Auth.login('Nobody Here', wrongTry))), 'unknown names are locked after repeated tries, with the same message as a real account');
  same(await failText(() => Auth.login('Nobody Else', wrongTry)).then(t => lockedText.test(t)), true, 'every unknown name shares one count');
  const logins = (await DB.all('activity')).filter(a => a.action === 'Failed login' || a.action === 'Account locked');
  check(logins.length > 0 && logins.every(a => !a.detail.includes(wrongTry)), 'the activity log records failed logins but never the password that was typed');
  check((await DB.all('activity')).some(a => a.action === 'Account locked' && a.user === 'Lena Legacy'), 'a locked account is written to the activity log');
  const lockEntry = Auth.readGuard()['lena legacy'];
  localStorage.setItem(Auth.GUARD_KEY, JSON.stringify({...Auth.readGuard(), 'lena legacy':{...lockEntry, until:Date.now() - 1000}}));
  same((await Auth.login('Lena Legacy', goodPw)).name, 'Lena Legacy', 'an account works again when its wait is over');
  same(Auth.readGuard()['lena legacy'], undefined, 'a right password after the wait clears the count');
  localStorage.setItem(Auth.GUARD_KEY, JSON.stringify({'nora new':{tries:9, until:0}}));
  await failText(() => Auth.login('Nora New', wrongTry));
  const longer = Auth.readGuard()['nora new'];
  check(longer.tries === 10 && longer.until - Date.now() > 110000 && longer.until - Date.now() <= 120000, 'the tenth wrong try locks for two minutes');
  localStorage.setItem(Auth.GUARD_KEY, JSON.stringify({'nora new':{tries:149, until:0}}));
  await failText(() => Auth.login('Nora New', wrongTry));
  check(Auth.readGuard()['nora new'].until - Date.now() <= 15 * 60 * 1000 + 1000, 'a lock never lasts more than 15 minutes');
  localStorage.setItem(Auth.GUARD_KEY, '{not json');
  same(Auth.readGuard(), {}, 'a damaged lock record is ignored instead of crashing');
  localStorage.setItem(Auth.GUARD_KEY, '[1,2]');
  same(Auth.readGuard(), {}, 'a lock record of the wrong shape is ignored');
  localStorage.removeItem(Auth.GUARD_KEY);
  for (let i = 0; i < 30; i++) Auth.failed('name-' + i);
  check(Object.keys(Auth.readGuard()).length <= Auth.MAX_GUARDS, 'the list of counted names stays short');
  localStorage.removeItem(Auth.GUARD_KEY);

  /* Only two accounts may be active in a backup, so the helper accounts above are switched off first */
  for (const u of await DB.all('users')) if (u.active && u.id !== 'u-legacy' && u.id !== fresh.id) await DB.put('users', {...u, active:false});

  /* Admin only: every protected action must refuse a cashier, and the cashier's own work must still work */
  const crew = await Auth.login('Nora New', goodPw);
  await Closing.close({date:'2031-02-04', startingCash:0, actualCash:0, notes:''});
  const adminOnly = [
    ['delete a product', () => Products.remove('p01')], ['open the product form', () => Products.form(null)],
    ['Products screen', () => Views.products(document.createElement('div'))], ['Users screen', () => Views.users(document.createElement('div'))],
    ['Activity log screen', () => Views.activity(document.createElement('div'))], ['Reports screen', () => Views.reports(document.createElement('div'))],
    ['Expenses screen', () => Views.expenses(document.createElement('div'))], ['Settings screen', () => Views.settings(document.createElement('div'))],
    ['Ingredients screen', () => Views.ingredients(document.createElement('div'))], ['set product stock', () => Inventory.setStock('p01', 5, '')],
    ['save an ingredient', () => Ingredients.save({name:'Salt Test', unit:'kg', stock:1})], ['save a recipe', () => Recipes.save('p01', [{ingredientId:'x', qty:1}])],
    ['remove a recipe', () => Recipes.remove('p01')], ['move ingredient stock', () => IngredientStock.move({ingredientId:'x', type:'in', qty:1, unit:'kg'})],
    ['cancel a sale', () => Payments.cancel('x', 'no')], ['refund a sale', () => Refunds.create('x', {amount:100, reason:'no', method:'Cash'})],
    ['open the refund form', () => Refunds.form({id:'x', items:[], total:0}, [])], ['export a report', () => Exports.save('sales', 'csv', 'day', dayKey())],
    ['make a backup', () => Backup.create()], ['restore a backup', () => Backup.restore({})], ['check the database', () => Backup.check()],
    ['replace a cash closing', () => Closing.close({date:'2031-02-04', startingCash:0, actualCash:100, notes:''})]];
  App.user = crew;
  const beforeAudit = await snap();
  for (const [label, fn] of adminOnly) same(await failText(fn), 'Admin access only.', `cashier refused: ${label}`);
  check(await snap() === beforeAudit, 'nothing changed while the cashier tried every admin action');
  const sold = await sell([['dp3', 1]]);
  check(sold.number !== undefined, 'cashier can still make a sale');
  const waiting = await pend([['dp3', 1]]);
  same((await Payments.confirm(waiting.id)).status, 'paid', 'cashier can still confirm a payment');
  same((await Orders.move(sold.id, 'preparing')).orderStatus, 'preparing', 'cashier can still move an order along');
  await Inventory.consume('dp3', 1, 'staff meal');
  check(true, 'cashier can still record personal consumption');
  same((await Closing.close({date:'2031-02-05', startingCash:0, actualCash:0, notes:''})).date, '2031-02-05', 'cashier can still close a new day');
  for (const view of ['pos', 'history', 'dashboard', 'inventory', 'closing']) same(await failText(() => Views[view](document.createElement('div'))), '', `cashier can still open the ${view} screen`);
  App.user = admin;
  for (const [label, fn] of adminOnly.filter(([name]) => ['Products screen', 'Users screen', 'Activity log screen', 'Reports screen', 'Expenses screen', 'Settings screen', 'Ingredients screen', 'make a backup', 'check the database', 'cancel a sale', 'save a recipe', 'move ingredient stock'].includes(name)))
    check(!/Admin access only/.test(await failText(fn)), `admin is allowed: ${label}`);

  /* Backups: password hash counts, version, summary, and the warning for files with no password */
  const withHashes = await Backup.create();
  same([withHashes.version, withHashes.users.find(u => u.id === 'u-legacy').iterations, withHashes.users.find(u => u.id === 'u-off').iterations], [7, 310000, undefined], 'the backup keeps each account\'s hash count');
  check(Backup.parse(JSON.stringify(withHashes)).data.users.some(u => u.id === 'u-off'), 'a backup with old and new accounts passes validation');
  const hashBad = (label, value) => { const copy = JSON.parse(JSON.stringify(withHashes)); copy.users[0].iterations = value; return fails(() => Backup.parse(JSON.stringify(copy)), `backup refused: ${label}`); };
  await hashBad('a hash count of 1', 1); await hashBad('a huge hash count', 2e9); await hashBad('a hash count given as text', '310000'); await hashBad('a hash count of zero', 0);
  const oldFormat = JSON.parse(JSON.stringify(withHashes)); oldFormat.version = 6; oldFormat.users.forEach(u => delete u.iterations);
  same(Backup.parse(JSON.stringify(oldFormat)).data.users.every(u => u.iterations === undefined), true, 'a version 6 backup without hash counts still restores');
  const tooNew = JSON.parse(JSON.stringify(withHashes)); tooNew.version = Backup.VERSION + 1;
  await fails(() => Promise.resolve().then(() => Backup.parse(JSON.stringify(tooNew))), 'a backup from a newer version of the app is refused');
  const rows = Backup.summary({users:2, products:15, sales:9}, {users:[{}], products:[{}, {}], sales:[]});
  same([rows.find(r => r[0] === 'Users'), rows.find(r => r[0] === 'Products'), rows.find(r => r[0] === 'Sales'), rows.find(r => r[0] === 'Refunds')], [['Users', 2, 1], ['Products', 15, 2], ['Sales', 9, 0], ['Refunds', 0, 0]], 'the restore summary compares what is here with what is in the file');
  const liveCounts = await Backup.counts();
  same([liveCounts.users, liveCounts.sales], [(await DB.all('users')).length, (await DB.all('sales')).length], 'the summary counts what is on this device');
  const plainBackup = JSON.stringify(withHashes), locked = await Backup.lock(plainBackup, 'Backup-Pass-Word-1');
  same([Backup.isLocked(plainBackup), Backup.isLocked(locked)], [false, true], 'a file with no password is told apart from a locked one');
  /* The restore screen itself */
  const dlgBox = $('dlg'), settingsBox = document.createElement('div'), pause = ms => new Promise(r => setTimeout(r, ms));
  await Views.settings(settingsBox);
  const chooseFile = async content => {
    const dt = new DataTransfer(); dt.items.add(new File([content], 'backup.json', {type:'application/json'}));
    const input = settingsBox.querySelector('[data-restore]'); input.files = dt.files;
    await input.onchange({target:input}); await pause(300);
  };
  const usersBefore = (await DB.all('users')).length;
  await chooseFile(plainBackup);
  const warnText = dlgBox.innerText;
  check(/no password/i.test(warnText) && /I understand/.test(warnText) && /Users/.test(warnText) && /Now/.test(warnText), 'a file with no password shows the warning and the comparison before restoring');
  dlgBox.querySelector('[data-submit]').click(); await pause(300);
  check(/Tick the box/.test(dlgBox.innerText) && dlgBox.open && (await DB.all('users')).length === usersBefore, 'a file with no password cannot be restored without ticking the box');
  dlgBox.querySelector('[name=understand]').checked = true;
  dlgBox.querySelector('[data-submit]').click(); await pause(1500);
  check(App.user === null && (await DB.get('users', 'u-legacy')) !== undefined, 'after the box is ticked the restore goes ahead and logs everyone out');
  check((await DB.all('activity')).some(a => a.action === 'Backup restored' && /no password/.test(a.detail)), 'the restore of a file with no password is written to the activity log');
  App.user = admin; Auth.touch();
  await chooseFile(locked);
  check(/Backup password/.test(dlgBox.innerText), 'a locked backup asks for its password first');
  dlgBox.querySelector('[name=password]').value = 'Backup-Pass-Word-1'; dlgBox.querySelector('[data-submit]').click(); await pause(2500);
  check(/Replace all data/.test(dlgBox.innerText) && !/no password/i.test(dlgBox.innerText) && !dlgBox.querySelector('[name=understand]'), 'a locked backup shows the comparison without the warning');
  dlgBox.close();
  check((await DB.get('users', 'u-legacy')) !== undefined, 'closing the dialog restores nothing');
  await chooseFile('{"not":"a backup"}');
  check(!dlgBox.open || !/Replace all data/.test(dlgBox.innerText), 'a damaged file never reaches the restore step');
  if (dlgBox.open) dlgBox.close();
  App.user = admin;
  same(await failText(() => { App.user = crew; return Backup.restore(Backup.parse(plainBackup).data); }), 'Admin access only.', 'restore refuses a cashier even when called directly');
  App.user = admin;

  /* Database protection. Each case uses its own database, so the test data and real data are never touched. */
  const keyOf = {images:'productId', qrCodes:'method', days:'date', proofs:'saleId', counters:'key', closings:'date', recipes:'productId'};
  const rawDb = (name, version, stores, {indexes = true, seed = {}} = {}) => new Promise((resolve, reject) => {
    const open = indexedDB.open(name, version);
    open.onupgradeneeded = () => {
      stores.forEach(n => open.result.createObjectStore(n, {keyPath:keyOf[n] || 'id'}));
      if (indexes) {
        open.transaction.objectStore('sales').createIndex('number', 'number', {unique:true});
        if (stores.includes('ingredients')) open.transaction.objectStore('ingredients').createIndex('nameKey', 'nameKey', {unique:true});
        if (stores.includes('recipes')) open.transaction.objectStore('recipes').createIndex('ingredientIds', 'ingredientIds', {multiEntry:true});
      }
    };
    open.onsuccess = () => {
      const t = open.result.transaction(Object.keys(seed).length ? Object.keys(seed) : [stores[0]], 'readwrite');
      Object.entries(seed).forEach(([store, records]) => records.forEach(r => t.objectStore(store).put(r)));
      t.oncomplete = () => { open.result.close(); resolve(); };
      t.onerror = () => reject(t.error);
    };
    open.onerror = () => reject(open.error);
  });
  const countRaw = (name, store) => new Promise((resolve, reject) => {
    const open = indexedDB.open(name);
    open.onsuccess = () => { const r = open.result.transaction(store).objectStore(store).count(); r.onsuccess = () => { const out = [open.result.version, r.result]; open.result.close(); resolve(out); }; };
    open.onerror = () => reject(open.error);
  });
  const safeDb = DB.db, safeName = DB.name, stamp = Date.now();
  const tryOpen = async name => { DB.name = name; const text = await failText(() => DB.open()); const stillSame = DB.db === safeDb; DB.name = safeName; return {text, stillSame}; };
  /* A newer copy of the data than this app understands */
  await rawDb('jbh-4c-new-' + stamp, DB.VERSION + 1, DB.stores, {seed:{products:[{id:'keep1', name:'Kept', price:100}]}});
  const newer = await tryOpen('jbh-4c-new-' + stamp);
  check(/newer data/.test(newer.text) && /Nothing was changed/.test(newer.text) && newer.stillSame, 'a database newer than the app is refused with a clear message: ' + newer.text);
  same(await countRaw('jbh-4c-new-' + stamp, 'products'), [DB.VERSION + 1, 1], 'a newer database is left exactly as it was');
  const friendlyCheck = await (async () => { DB.name = 'jbh-4c-new-' + stamp; try { await DB.open(); return null; } catch (e) { return e.friendly; } finally { DB.name = safeName; } })();
  same(friendlyCheck, true, 'the start screen can show that message as written');
  /* An upgrade that cannot finish leaves the old data alone */
  const stuckStores = v6Stores.map(([n]) => n);
  await rawDb('jbh-4c-stuck-' + stamp, 6, stuckStores, {indexes:false, seed:{ingredients:[
    {id:'i1', name:'Rice', nameKey:'rice', unit:'kg', stock:1, minStock:null, cost:null, archived:false},
    {id:'i2', name:'Rice ', nameKey:'rice', unit:'kg', stock:2, minStock:null, cost:null, archived:false}]}});
  const stuck = await tryOpen('jbh-4c-stuck-' + stamp);
  check(/could not be completed/.test(stuck.text) && /not changed/.test(stuck.text) && stuck.stillSame, 'an upgrade that cannot finish is cancelled with a clear message: ' + stuck.text);
  same(await countRaw('jbh-4c-stuck-' + stamp, 'ingredients'), [6, 2], 'the failed upgrade left the old version and every record in place');
  /* A database with a missing store or index */
  await rawDb('jbh-4c-index-' + stamp, DB.VERSION, DB.stores, {indexes:false});
  const noIndex = await tryOpen('jbh-4c-index-' + stamp);
  check(/incomplete/.test(noIndex.text) && /sales\.number/.test(noIndex.text) && noIndex.stillSame, 'a database missing its unique indexes is refused: ' + noIndex.text);
  await rawDb('jbh-4c-store-' + stamp, DB.VERSION, DB.stores.filter(n => n !== 'ingredientLogs'));
  const noStore = await tryOpen('jbh-4c-store-' + stamp);
  check(/incomplete/.test(noStore.text) && /ingredientLogs/.test(noStore.text), 'a database missing a store is refused: ' + noStore.text);
  for (const n of ['new', 'stuck', 'index', 'store']) indexedDB.deleteDatabase(`jbh-4c-${n}-${stamp}`);
  same(DB.db === safeDb && DB.name === safeName, true, 'the main test database was never replaced by a refused one');
  /* The database check only reports */
  const checkName = 'jbh-4c-check-' + stamp;
  DB.name = checkName; await DB.open();
  await DB.put('users', {id:'ua', name:'Check Admin', role:'admin', salt:'s', hash:'h', active:true});
  same(await Backup.check(), [], 'a healthy database has no problems');
  await DB.put('products', {id:'bad1', name:'Held Wrongly', category:'', price:100, stock:5, reserved:3, minStock:null, available:true, archived:false});
  await DB.put('products', {id:'bad2', name:'Damaged', category:'', price:'free', stock:5, minStock:null, available:true, archived:false});
  await DB.put('ingredients', {id:'ib', name:'Held Salt', nameKey:'held salt', unit:'kg', stock:5, reserved:2, minStock:null, cost:null, archived:false});
  const problemsBefore = JSON.stringify([await DB.all('products'), await DB.all('ingredients')]);
  const found = await Backup.check();
  check(found.some(t => /Held Wrongly: 3 held/.test(t)) && found.some(t => /Held Salt: 2 kg held/.test(t)) && found.some(t => /not valid/.test(t)), 'the check lists damaged records and holds that no pending sale explains: ' + found.join(' | '));
  same(JSON.stringify([await DB.all('products'), await DB.all('ingredients')]), problemsBefore, 'the check changed and deleted nothing');
  DB.db.close(); DB.db = safeDb; DB.name = safeName;
  indexedDB.deleteDatabase(checkName);
  same(DB.db === safeDb, true, 'back on the main test database');

  /* Phase 6C: sharing between devices, with a pretend server */
  DB.syncOn = false; DB.device = '';
  await DB.tx(DB.localStores, s => DB.localStores.forEach(n => s(n).clear()));
  await DB.put('products', {id:'sy1', name:'Synced', price:100, stock:10});
  same(await Sync.pending(), 0, 'nothing is queued while not connected');
  await Sync.save({key:'link', cursor:0, letter:'B', token:'t', refresh:'r', expires:Date.now() + 60000});
  await Sync.load();
  await DB.tx(['products'], async s => { const p = await DB.req(s('products').get('sy1')); p.stock -= 3; s('products').put(p); });
  const queued = await DB.all('outbox');
  same([queued.length, queued[0].delta.stock, queued[0].data.stock], [1, -3, 7], 'a change is queued with the amount of stock used');
  await DB.tx(['products'], s => { s('products').put({id:'sy2', name:'No', stock:1}); throw new Error('stop'); }).catch(() => {});
  same(await Sync.pending(), 1, 'a cancelled save queues nothing');
  let number;
  await DB.tx(['counters'], async s => { number = await Orders.nextNumber(s); });
  check(/^JBH-\d{8}-B\d{3}$/.test(number), 'an additional device has its own transaction numbers');
  const sent = [];
  Sync.fetch = async (url, options) => {
    if (options.body) sent.push(...JSON.parse(options.body).ops);
    const rows = url.includes('seq=gt.0') ? [{store:'products', id:'sy1', seq:5, data:{id:'sy1', name:'Synced', price:100, stock:4}}, {store:'users', id:'x', seq:6, data:{id:'x'}}] : [];
    return {ok:true, text:async () => JSON.stringify(options.body ? null : rows)};
  };
  await Sync.run();
  same([sent.filter(op => op.store !== 'users').length, await Sync.pending(), (await DB.get('products', 'sy1')).stock, (await Sync.link()).cursor, Sync.error], [1, 0, 4, 6, ''], 'changes are sent and the shared result is saved');
  check(!(await DB.get('users', 'x')), 'logins are never taken from the cloud');
  Sync.fetch = async () => { throw new Error('no network'); };
  await DB.put('products', {id:'sy1', name:'Synced', price:100, stock:2});
  await Sync.run();
  same([await Sync.pending(), Sync.error], [1, 'no network'], 'a failed send keeps the change for later');
  await Sync.disconnect();
  same([DB.syncOn, DB.device, await Sync.pending()], [false, '', 0], 'disconnecting empties the queue');

  /* The Connect form itself, filled in and pressed like a person would */
  const pretend = [], realUser = App.user, realRender = App.render;
  App.user = {id:'sa', name:'Admin', role:'admin', active:true};
  App.render = async () => {};
  Sync.fetch = async (url, options) => {
    pretend.push(url);
    const reply = url.includes('grant_type=password') ? {access_token:'a', refresh_token:'b', expires_in:3600} : options.body ? null : [];
    return {ok:true, text:async () => JSON.stringify(reply)};
  };
  Sync.dialog();
  const connectForm = $('dlg').querySelector('form');
  connectForm.elements.email.value = 'shop@example.com';
  connectForm.elements.password.value = 'pretend-password';
  connectForm.requestSubmit();
  for (let i = 0; i < 100 && ($('dlg').open || Sync.running); i++) await new Promise(r => setTimeout(r, 100));
  same([$('dlg').querySelector('.error')?.textContent || '', DB.syncOn, DB.device, await Sync.pending(), pretend.some(u => u.includes('pos_push'))], ['', true, '', 0, true], 'the Connect button connects the main device and uploads its data');
  await Sync.disconnect();
  /* admin and screen stubs stay until the end of this group */

  /* The shop account is replaced: the device signs in again and keeps its place and waiting changes */
  const okServer = async (url, options) => ({ok:true, text:async () => JSON.stringify(url.includes('grant_type=password') ? {access_token:'a2', refresh_token:'b2', expires_in:3600} : options.body ? null : [])});
  Sync.fetch = okServer;
  await Sync.connect({email:'shop@example.com', password:'pretend-password', main:true});
  const oldLink = await Sync.link();
  oldLink.expires = 0; oldLink.cursor = 7;
  await Sync.save(oldLink);
  Sync.fetch = async url => url.includes('grant_type=refresh_token')
    ? {ok:false, status:400, text:async () => JSON.stringify({error_description:'Invalid Refresh Token: Refresh Token Not Found'})}
    : okServer(url, {});
  await Sync.run();
  const expiredState = [Sync.expired, /sign in again/.test(Sync.error)];
  Sync.fetch = okServer;
  Sync.signin();
  const againForm = $('dlg').querySelector('form');
  againForm.elements.email.value = 'shop@example.com';
  againForm.elements.password.value = 'new-pretend-password';
  againForm.requestSubmit();
  for (let i = 0; i < 100 && ($('dlg').open || Sync.running); i++) await new Promise(r => setTimeout(r, 100));
  const newLink = await Sync.link();
  same([expiredState, Sync.expired, Sync.error, newLink.cursor >= 7, newLink.letter], [[true, true], false, '', true, ''], 'a device whose shop sign-in expired signs in again and keeps its place');
  await Sync.disconnect();

  /* A shared record this device cannot save is kept and tried again, never lost */
  let serverRows = [];
  Sync.fetch = async (url, options) => ({ok:true, text:async () => JSON.stringify(
    url.includes('grant_type=password') ? {access_token:'a3', refresh_token:'b3', expires_in:3600}
    : url.includes('seq=gt') ? serverRows : options.body ? null : [])});
  await Sync.connect({email:'shop@example.com', password:'pretend-password', main:true});
  await Ingredients.save({name:'Six Rice', unit:'kg', stock:1});
  const sixRice = (await DB.all('ingredients')).find(i => i.name === 'Six Rice');
  serverRows = [{store:'ingredients', id:'ing-6e-copy', data:{...sixRice, id:'ing-6e-copy'}, deleted:false, seq:1}];
  await Sync.run();
  const kept = (await DB.get('syncMeta', 'skipped'))?.rows.length;
  const firstError = Sync.error;
  await DB.tx(['ingredients'], s => { s('ingredients').delete(sixRice.id); }, {local:true});
  serverRows = [];
  await Sync.run();
  same([kept, /Could not save 1/.test(firstError), (await DB.get('syncMeta', 'skipped')).rows.length, !!(await DB.get('ingredients', 'ing-6e-copy')), Sync.error], [1, true, 0, true, ''], 'a shared record that could not be saved is kept and saved on the next sync');
  await DB.tx(['ingredients'], s => { s('ingredients').delete('ing-6e-copy'); }, {local:true});
  await Sync.disconnect();

  /* An order that another device already confirmed cannot be confirmed again here */
  let saleRows = [];
  Sync.fetch = async (url, options) => ({ok:true, text:async () => JSON.stringify(
    url.includes('grant_type=password') ? {access_token:'a4', refresh_token:'b4', expires_in:3600}
    : url.includes('seq=gt') ? saleRows : options.body ? null : [])});
  await Sync.connect({email:'shop@example.com', password:'pretend-password', main:true});
  const pendingSale = {...makeSale(), id:'sale-6e', number:'JBH-6E-TEST', status:'pending', reserved:false};
  await DB.tx(['sales'], s => { s('sales').add(pendingSale); }, {local:true});
  saleRows = [{store:'sales', id:'sale-6e', data:{...pendingSale, status:'paid'}, deleted:false, seq:9}];
  await fails(() => Payments.confirm('sale-6e'), 'a sale another device already confirmed cannot be confirmed again here');
  same((await DB.get('sales', 'sale-6e')).status, 'paid', 'the other device result is taken in before confirming');
  await DB.tx(['sales'], s => { s('sales').delete('sale-6e'); }, {local:true});
  await Sync.disconnect();

  /* Sales forecast: reads data only, counts sales like Reports */
  const fcPaidOn = (day, total) => ({status:'paid', paidAt:day + 'T10:00:00', total, method:'Cash', items:[]});
  const fcTrend = Array.from({length:20}, (_, i) => fcPaidOn(Forecast.addDays('2026-03-01', i), 1000 + 100 * i));
  const fcLine = Forecast.predict(fcTrend, [], '2026-03-21');
  same([fcLine.ready, fcLine.slope, Math.round(fcLine.r2 * 1000) / 1000, fcLine.forecast.length, fcLine.forecast[0].date, fcLine.forecast[0].net],
    [true, 100, 1, 7, '2026-03-21', 3000], 'a straight sales trend is forecast exactly');
  same(Forecast.predict(fcTrend.slice(0, 10), [], '2026-03-11').ready, false, 'a forecast is not made from less than 14 days of history');
  const fcMixed = [...fcTrend, {...fcPaidOn('2026-03-05', 99999), status:'cancelled'}, {...fcPaidOn('2026-03-06', 99999), status:'pending'}];
  same(Forecast.daily(fcMixed, [], '2026-03-20'), Forecast.daily(fcTrend, [], '2026-03-20'), 'cancelled and pending sales are not counted in the forecast');
  const fcRefunded = Forecast.daily(fcTrend, [{date:'2026-03-05T12:00:00', amount:300}], '2026-03-20').find(d => d.date === '2026-03-05').net;
  same(fcRefunded, 1000 + 100 * 4 - 300, 'refunds come off the day they were returned');
  same(Forecast.daily([fcPaidOn('2026-03-01', 500), fcPaidOn('2026-03-04', 700)], [], '2026-03-04').map(d => d.net), [500, 0, 0, 700], 'days without sales count as zero');
  const fcFalling = Array.from({length:20}, (_, i) => fcPaidOn(Forecast.addDays('2026-03-01', i), 3000 - 140 * i));
  const fcDown = Forecast.predict(fcFalling, [], '2026-03-21');
  same([fcDown.forecast.every(d => d.net >= 0), fcDown.forecast[6].net, fcDown.slope], [true, 0, -140], 'a falling trend never forecasts below zero');
  const fcRange = ['2026-03-05', '2026-03-12'], fcRefundList = [{date:'2026-03-07T09:00:00', amount:250}];
  same(Forecast.daily(fcMixed, fcRefundList, '2026-03-20').filter(d => Reports.inRange(d.date, fcRange)).reduce((t, d) => t + d.net, 0),
    Reports.summary(fcMixed, [], fcRange, fcRefundList).netSales, 'the daily figures add up to the Reports net sales');
  const insightsRoot = document.createElement('div');
  await Views.insights(insightsRoot);
  check(insightsRoot.textContent.includes('Sales forecast'), 'the forecast page opens for an Admin');
  const adminNow = App.user;
  App.user = {id:'cs', name:'Cashier', role:'cashier', active:true};
  await fails(() => Views.insights(document.createElement('div')), 'a cashier cannot open the forecast page');
  App.user = adminNow;

  /* Assistant: fixed questions, answered from local data */
  same(Assistant.INTENTS.map(i => Assistant.pick(i.ask)?.id), Assistant.INTENTS.map(i => i.id), 'every suggested question is understood');
  same([Assistant.pick('magkano ang benta ngayon?')?.id, Assistant.pick('gastos ngayon')?.id, Assistant.pick('hello'), Assistant.pick('kulang na stock')?.id],
    ['sales', 'expenses', null, 'stock'], 'questions in Tagalog and unknown questions are handled');
  same([Assistant.when('sales yesterday', '2026-03-21'), Assistant.when('best this month', '2026-03-21').period, Assistant.when('benta', '2026-03-21').label],
    [{period:'day', key:'2026-03-20', label:'yesterday'}, 'month', 'today'], 'the period in a question is understood');
  const aData = {sales:[fcPaidOn('2026-03-10', 1500), {...fcPaidOn('2026-03-10', 500), items:[{productId:'p1', name:'Egg', qty:3, price:100}]},
      {...fcPaidOn('2026-03-10', 900), status:'pending', number:'JBH-A-001'}], expenses:[{date:'2026-03-10', amount:400}], refunds:[],
    products:[{id:'a', name:'Rice', available:true, stock:0, reserved:0, minStock:2, archived:false}, {id:'b', name:'Old', available:true, stock:0, reserved:0, minStock:2, archived:true}],
    ingredients:[]};
  const askOn = (id, text = 'x') => Assistant.compose(Assistant.INTENTS.find(i => i.id === id), Assistant.when(text, '2026-03-10'), aData, '2026-03-10');
  same(askOn('sales')[0], `Sales today: ${peso(2000)} from 2 paid order(s).`, 'sales are counted like Reports');
  same(askOn('profit')[0], `Estimated net income today: ${peso(1600)}.`, 'profit is sales minus expenses');
  same(askOn('best')[1], '1. Egg: 3 sold', 'the best seller is listed');
  same(askOn('stock'), ['Rice: Out of stock'], 'stock alerts skip archived products');
  same(askOn('pending')[0], `1 unpaid order(s), ${peso(900)} in all:`, 'unpaid orders are listed');
  same((await Assistant.answer('hello'))[0].startsWith('I can answer questions about'), true, 'an unknown question gets a short help message');
  same((await Assistant.answer('How much did we sell today?'))[0].startsWith('Sales today:'), true, 'the assistant answers from the real data');
  const bothAnswers = (await Assistant.answer('magkano benta ngayon o gastos ngayon')).join(' | ');
  check(bothAnswers.includes('Sales today') && bothAnswers.includes('Recorded expenses today'), 'a question about two things gets both answers');
  same([Assistant.pickAll('What are the best sellers this week?').map(i => i.id), Assistant.pickAll('What is our estimated profit this week?').map(i => i.id)],
    [['best'], ['profit']], 'only whole words count, so sellers is not sell');
  const assistantRoot = document.createElement('div');
  await Views.assistant(assistantRoot);
  assistantRoot.querySelector('[data-act="ask"]').click();
  await new Promise(r => setTimeout(r, 300));
  check(assistantRoot.querySelectorAll('[data-act="ask"]').length === 7 && assistantRoot.querySelector('[data-log]').textContent.includes('Forecast the next 7 days'), 'tapping a question shows the answer');
  const adminAsk = App.user;
  App.user = {id:'cs', name:'Cashier', role:'cashier', active:true};
  await fails(() => Assistant.answer('sales'), 'a cashier cannot use the assistant');
  App.user = adminAsk;

  /* Logins are saved to the shop cloud and can be restored on a device that lost its data */
  const acctA = {id:'u-acct-a', name:'Owner', role:'admin', active:true, salt:'s1', hash:'h1', iterations:310000};
  const acctB = {id:'u-acct-b', name:'Crew', role:'cashier', active:true, salt:'s2', hash:'h2'};
  const acctJob = Sync.accountsToSend([acctA, acctB], '');
  same([acctJob.ops.length, acctJob.ops[0].store, acctJob.ops.map(o => o.key).sort()], [2, 'users', ['u-acct-a', 'u-acct-b']], 'every login is queued for the cloud');
  same(Sync.accountsToSend([acctA, acctB], acctJob.key), null, 'unchanged logins are not sent again');
  same(Sync.accountsToSend([], ''), null, 'nothing is sent when there are no logins');
  check(Sync.accountsToSend([acctA, {...acctB, hash:'h3'}], acctJob.key) !== null, 'a changed password is sent again');
  const acctRows = [{id:'u-acct-a', data:acctA, deleted:false}, {id:'u-acct-b', data:acctB, deleted:false}, {id:'u-acct-c', data:{...acctB, id:'u-acct-c', name:'crew'}, deleted:false},
    {id:'u-acct-d', data:{...acctB, id:'u-acct-d', name:'Gone'}, deleted:true}, {id:'u-acct-e', data:{id:'u-acct-e', name:'NoHash', role:'admin'}, deleted:false},
    {id:'u-acct-f', data:{...acctB, id:'u-acct-f', name:'Odd', role:'root'}, deleted:false}];
  same(Sync.mergeAccounts([], acctRows).map(u => u.id), ['u-acct-a', 'u-acct-b'], 'restore skips deleted, incomplete, unknown-role and same-name logins');
  same(Sync.mergeAccounts([acctA], acctRows).map(u => u.id), ['u-acct-b'], 'restore never replaces a login this device already has');
  const acctApi = Sync.api, acctToken = Sync.token, acctCalls = [];
  Sync.token = async () => 'tok';
  Sync.api = async (path, options = {}) => {
    acctCalls.push(path);
    if (path.includes('/auth/v1/token')) return {access_token:'tok', refresh_token:'ref', expires_in:3600, user:{id:'x'}};
    if (path.includes('pos_push')) return null;
    return [{id:'u-acct-b', data:acctB, deleted:false}, {id:'u-acct-bad', data:{id:'u-acct-bad', name:'Bad'}, deleted:false}];
  };
  try {
    await DB.remove('syncMeta', 'accountsSent');
    await Sync.sendAccounts({token:'tok'});
    const acctSent1 = acctCalls.filter(p => p.includes('pos_push')).length;
    await Sync.sendAccounts({token:'tok'});
    same([acctSent1, acctCalls.filter(p => p.includes('pos_push')).length], [1, 1], 'logins are sent once and not again until they change');
    same(await Sync.restoreAccounts({email:'a@b.c', password:'x'}), 1, 'one valid login is restored from the cloud');
    check((await DB.get('users', 'u-acct-b'))?.hash === 'h2', 'the restored login keeps its saved password hash');
    Sync.api = async path => path.includes('/auth/v1/token') ? {access_token:'tok', refresh_token:'ref', expires_in:3600, user:{id:'x'}} : [];
    await fails(() => Sync.restoreAccounts({email:'a@b.c', password:'x'}), 'restoring with no saved logins says so');
  } finally {
    Sync.api = acctApi; Sync.token = acctToken;
    await DB.remove('users', 'u-acct-b'); await DB.remove('syncMeta', 'accountsSent');
  }
  const acctSyncCode = await (await fetchFresh('../js/sync.js')).text(), acctAuthCode = await (await fetchFresh('../js/auth.js')).text();
  check(/try \{ await Sync\.sendAccounts\(link\); \} catch/.test(acctSyncCode), 'a problem saving logins never stops the shop data sync');
  check(acctAuthCode.includes('data-restore') && acctAuthCode.includes('Sync.restoreDialog'), 'the Create Admin screen offers to restore logins');

  /* Bluetooth receipt printing: text becomes printer bytes, sent in small pieces */
  same(Printer.ascii('Total ₱1,250.00 é\nok'), 'Total P1,250.00 ?\nok', 'the peso sign and symbols become plain letters');
  const prnBytes = Printer.bytes('Hi\nYou', 2);
  same([...prnBytes], [0x1b, 0x40, 0x48, 0x69, 0x0a, 0x59, 0x6f, 0x75, 0x0a, 0x0a], 'printer bytes: reset, the text, then empty lines');
  same(Printer.chunks(new Uint8Array(250), 100).map(c => c.length), [100, 100, 50], 'data is cut into small pieces');
  same(atob(Printer.rawbtLink(Uint8Array.from([0x1b, 0x40, 0x41])).replace('rawbt:base64,', '')).split('').map(c => c.charCodeAt(0)), [0x1b, 0x40, 0x41], 'the RawBT link carries the same bytes');
  const prnReceipt = Receipts.text({items:[{name:'Egg', qty:2, price:2500}], total:5000, date:new Date().toISOString(), cashier:'Admin', orderType:'dine-in', method:'Cash', status:'paid', id:'x', received:5000, change:0});
  check(Printer.bytes(prnReceipt).every(b => b === 0x0a || (b >= 0x20 && b <= 0x7e) || b === 0x1b || b === 0x40), 'a real receipt becomes only printable characters');
  /* A pretend Bluetooth printer */
  const prnWrites = [], prnReal = Object.getOwnPropertyDescriptor(navigator, 'bluetooth'), prnDelay = Printer.DELAY;
  Printer.DELAY = 0; Printer.link = null;
  try {
    Object.defineProperty(navigator, 'bluetooth', {configurable:true, value:undefined});
    await fails(() => Printer.print('x'), 'a browser without Bluetooth says so');
    const prnChar = {properties:{writeWithoutResponse:true}, writeValueWithoutResponse: async part => prnWrites.push(part.length)};
    const prnDevice = {gatt:{connected:true, connect: async () => ({getPrimaryServices: async () => [{getCharacteristics: async () => [{properties:{read:true}}, prnChar]}]})}};
    Object.defineProperty(navigator, 'bluetooth', {configurable:true, value:{requestDevice: async () => prnDevice}});
    await Printer.print('A'.repeat(240));
    same(prnWrites, [100, 100, 46], 'the receipt reaches the printer in pieces');
    await Printer.print('B');
    same(prnWrites.length, 4, 'the printer connection is reused');
    Printer.link = null;
    Object.defineProperty(navigator, 'bluetooth', {configurable:true, value:{requestDevice: async () => { const e = new Error('cancelled'); e.name = 'NotFoundError'; throw e; }}});
    await fails(() => Printer.print('x'), 'choosing no printer is reported');
    const prnNone = {gatt:{connected:true, connect: async () => ({getPrimaryServices: async () => [{getCharacteristics: async () => [{properties:{read:true}}]}]})}};
    Object.defineProperty(navigator, 'bluetooth', {configurable:true, value:{requestDevice: async () => prnNone}});
    await fails(() => Printer.print('x'), 'a printer that cannot be written to is explained');
  } finally {
    if (prnReal) Object.defineProperty(navigator, 'bluetooth', prnReal); else delete navigator.bluetooth;
    Printer.DELAY = prnDelay; Printer.link = null;
  }
  App.user = realUser; App.render = realRender;
}

main().catch(e => { failed++; lines.push('FAIL crashed: ' + (e.stack || e)); }).finally(() => {
  lines.push(`DONE passed=${passed} failed=${failed}`);
  $('out').textContent = lines.join('\n');
});
