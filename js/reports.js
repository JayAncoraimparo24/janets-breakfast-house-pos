'use strict';
const Reports = {
  PERIODS: {day:'Daily', week:'Weekly', month:'Monthly'},

  /* [first day, last day] as local date keys. Weeks start on Monday. */
  range(period, key) {
    const start = new Date(key + 'T12:00:00'), end = new Date(start);
    if (period === 'week') {
      start.setDate(start.getDate() - (start.getDay() + 6) % 7);
      end.setTime(start.getTime());
      end.setDate(end.getDate() + 6);
    } else if (period === 'month') {
      start.setDate(1);
      end.setMonth(end.getMonth() + 1, 0);
    }
    return [dayKey(start), dayKey(end)];
  },
  inRange: (key, [from, to]) => key >= from && key <= to,

  /* Only paid sales count. They are dated by when payment was confirmed.
     Refunds are dated by when the money was returned and come off the net figures. */
  summary(sales, expenses, range, refunds = []) {
    const paid = sales.filter(s => s.status === 'paid' && Reports.inRange(dayKey(s.paidAt), range));
    const spent = expenses.filter(e => Reports.inRange(e.date, range)).reduce((t, e) => t + e.amount, 0);
    const refunded = refunds.filter(r => Reports.inRange(dayKey(r.date), range)).reduce((t, r) => t + r.amount, 0);
    const methods = Object.fromEntries(Payments.METHODS.map(m => [m, 0]));
    const sold = new Map();
    let total = 0;
    paid.forEach(s => {
      total += s.total;
      methods[s.method] = (methods[s.method] || 0) + s.total;
      /* Grouped by product id so a renamed product stays one entry and shows its latest name.
         Sales from the first version have no id and fall back to the name. */
      s.items.forEach(i => {
        const key = i.productId || 'name:' + i.name, line = sold.get(key) || {name:i.name, qty:0, revenue:0, at:''};
        line.qty += i.qty;
        line.revenue += i.qty * i.price;
        if (s.paidAt >= line.at) { line.name = i.name; line.at = s.paidAt; }
        sold.set(key, line);
      });
    });
    return {total, count:paid.length, methods, refunded, netSales:total - refunded, expenses:spent, net:total - refunded - spent,
      best:[...sold.values()].sort((a, b) => b.qty - a.qty).slice(0, 5).map(l => [l.name, l.qty, l.revenue])};
  },

  stat: (label, value) => `<div class="panel"><span class="muted">${esc(label)}</span><b>${esc(value)}</b></div>`,
  best: list => `<div class="panel">${list.map(([name, qty]) => `<div class="line"><span class="grow">${esc(name)}</span><span>${qty} sold</span></div>`).join('')
    || '<span class="muted">No sales yet.</span>'}</div>`
};

Views.reports = async function (root) {
  Auth.requireAdmin();
  const [sales, expenses, days, refunds] = await Promise.all([DB.all('sales'), DB.all('expenses'), DB.all('days'), DB.all('refunds')]);
  root.innerHTML = `<h2>Sales reports</h2><div class="row" style="margin-bottom:12px">
    <select aria-label="Period" style="width:auto">${Object.entries(Reports.PERIODS).map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}</select>
    <input type="date" aria-label="Date" value="${dayKey()}" style="width:auto"></div><div data-out></div>
    <h3>Export</h3><div class="panel stack"><label>Report<select data-kind>${[['sales','Sales'],['expenses','Expenses'],['inventory','Inventory'],['refunds','Refunds']]
      .map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}</select></label>
      <span class="muted">Uses the period and date chosen above.</span>
      <div class="row"><button data-act="export" data-id="csv">Download CSV</button><button data-act="export" data-id="pdf">Download PDF</button></div></div>`;
  const select = root.querySelector('select'), input = root.querySelector('input');
  const draw = () => {
    const range = Reports.range(select.value, input.value || dayKey());
    const r = Reports.summary(sales, expenses, range, refunds);
    const hours = days.filter(d => Reports.inRange(d.date, range)).sort((a, b) => a.date.localeCompare(b.date));
    root.querySelector('[data-out]').innerHTML = `<p class="muted">${range[0]} to ${range[1]}</p><div class="stats">
      ${Reports.stat('Total sales', peso(r.total))}${Reports.stat('Transactions', r.count)}
      ${Object.entries(r.methods).map(([m, v]) => Reports.stat(m + ' sales', peso(v))).join('')}
      ${Reports.stat('Refunds', peso(r.refunded))}${Reports.stat('Net sales', peso(r.netSales))}
      ${Reports.stat('Expenses', peso(r.expenses))}${Reports.stat('Estimated net income', peso(r.net))}</div>
      <p class="muted">Estimated net income = paid sales minus refunds minus recorded expenses.</p>
      <h3>Best sellers</h3>${Reports.best(r.best)}
      <h3>Store hours</h3><div class="panel">${hours.map(d => `<div class="line"><span class="grow">${esc(d.date)}</span>
        <span class="muted">${esc(d.open || '—')} to ${esc(d.close || '—')}</span></div>`).join('') || '<span class="muted">No hours recorded.</span>'}</div>`;
  };
  select.onchange = input.onchange = draw;
  actions(root, {export: ({id}) => Exports.save(root.querySelector('[data-kind]').value, id, select.value, input.value || dayKey())});
  draw();
};
