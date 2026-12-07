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
}

main().catch(e => { failed++; lines.push('FAIL crashed: ' + (e.stack || e)); }).finally(() => {
  lines.push(`DONE passed=${passed} failed=${failed}`);
  $('out').textContent = lines.join('\n');
});
