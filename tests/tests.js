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
  check([...$('dlg').querySelectorAll('[data-do]')].map(b => b.dataset.do).join() === 'print,save,step,refund,cancel', 'pending order shows next-step, refund and cancel buttons');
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
  same(DB.db.version, 6, 'a version 5 database upgrades to version 6');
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
  const stockBeforeSale = (await DB.all('ingredients')).map(i => [i.id, i.stock]).sort().join();
  const recipeSale = await save({items:[{productId:'rp1', name:'Item rp1', qty:2, price:1000}], total:2000});
  same([(await prod('rp1')).stock, (await DB.all('ingredients')).map(i => [i.id, i.stock]).sort().join() === stockBeforeSale], [18, true],
    'selling a product with a recipe still takes product stock and does not touch ingredient stock yet');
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
  const older = JSON.parse(JSON.stringify(snapshot)); older.version = 4; delete older.ingredients; delete older.recipes;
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
}

main().catch(e => { failed++; lines.push('FAIL crashed: ' + (e.stack || e)); }).finally(() => {
  lines.push(`DONE passed=${passed} failed=${failed}`);
  $('out').textContent = lines.join('\n');
});
