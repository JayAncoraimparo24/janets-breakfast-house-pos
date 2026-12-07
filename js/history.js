'use strict';
/* Order history with search, filters, sorting and a money summary. Filtering and summing are pure functions so they can be checked on their own. */
const History = {
  PAGE: 50,
  PRESETS: {today:'Today', yesterday:'Yesterday', week:'This week', month:'This month', all:'All dates'},
  saved: {}, /* filters are kept while the app stays open, so coming back from a receipt does not lose them */

  /* [from, to] day keys for a quick date button. 'all' gives empty dates. */
  presetRange(name, now = new Date()) {
    const key = dayKey(now);
    if (name === 'today') return [key, key];
    if (name === 'yesterday') { const d = new Date(now); d.setDate(d.getDate() - 1); return [dayKey(d), dayKey(d)]; }
    if (name === 'week' || name === 'month') return Reports.range(name, key);
    return ['', ''];
  },

  /* f: {text, from, to, status, pay, method, orderType, cashier, refund, order}. Dates are local day keys.
     status = order status, pay = payment status (paid, pending, cancelled). */
  filter(sales, refunds, f) {
    const text = (f.text || '').trim().toLowerCase();
    const list = sales.filter(s => {
      /* A sale is in a date range when the day it was ordered or the day it was paid falls inside it */
      const days = [dayKey(s.date), dayKey(s.paidAt || s.date)];
      if (text && !(Orders.numberOf(s).toLowerCase().includes(text) || s.id.toLowerCase().includes(text) || (s.cashier || '').toLowerCase().includes(text) ||
        (s.reference || '').toLowerCase().includes(text) || s.items.some(i => i.name.toLowerCase().includes(text)))) return false;
      if ((f.from || f.to) && !days.some(d => (!f.from || d >= f.from) && (!f.to || d <= f.to))) return false;
      if (f.status && Orders.statusOf(s) !== f.status) return false;
      if (f.pay && s.status !== f.pay) return false;
      if (f.method && s.method !== f.method) return false;
      if (f.orderType && s.orderType !== f.orderType) return false;
      if (f.cashier && s.cashier !== f.cashier) return false;
      if (f.refund && Refunds.summary(s, refunds).status !== f.refund) return false;
      return true;
    });
    const sign = f.order === 'oldest' ? 1 : -1;
    return list.sort((a, b) => sign * a.date.localeCompare(b.date));
  },

  /* Money for a list of sales. Each sale counts in exactly one group:
     paid, pending or cancelled. Cancelled sales never add money. Refunds only come from paid sales and
     are counted once, only for the sales in this list: net = paid - refunded. */
  summary(sales, refunds) {
    const out = {paid:0, paidCount:0, pending:0, pendingCount:0, cancelledCount:0, refunded:0, refundedCount:0, net:0, count:sales.length};
    sales.forEach(s => {
      if (s.status === 'paid') {
        out.paid += s.total; out.paidCount++;
        const r = Refunds.summary(s, refunds).refunded;
        if (r > 0) { out.refunded += r; out.refundedCount++; }
      } else if (s.status === 'pending') { out.pending += s.total; out.pendingCount++; }
      else if (s.status === 'cancelled') out.cancelledCount++;
    });
    out.net = out.paid - out.refunded;
    return out;
  },

  stat: (label, value, note = '') => `<div class="panel"><span class="muted">${esc(label)}</span><b>${value}</b>${note ? `<span class="muted">${esc(note)}</span>` : ''}</div>`
};

Views.history = async function (root) {
  const [sales, refunds] = await Promise.all([DB.all('sales'), DB.all('refunds')]);
  const cashiers = [...new Set(sales.map(s => s.cashier))].sort();
  const pick = (label, name, options) => `<label>${label}<select name="${name}"><option value="">All</option>${options.map(([v, l]) =>
    `<option value="${esc(v)}">${esc(l)}</option>`).join('')}</select></label>`;
  let shown = History.PAGE;

  root.innerHTML = `<h2>Transactions</h2><form class="panel stack" data-filters>
    ${field('Search number, product, cashier or reference', 'text', '', 'type="search" maxlength="60"')}
    <div class="row" data-presets>${Object.entries(History.PRESETS).map(([id, label]) => `<button type="button" data-act="preset" data-id="${id}">${label}</button>`).join('')}</div>
    <div class="row"><label>From<input type="date" name="from"></label><label>To<input type="date" name="to"></label></div>
    <div class="row">${pick('Payment', 'pay', [['paid', 'Paid'], ['pending', 'Pending'], ['cancelled', 'Cancelled']])}
      ${pick('Order status', 'status', Orders.STATUSES.map(v => [v, Orders.LABELS[v]]))}
      ${pick('Order type', 'orderType', [['dine-in', 'Dine-in'], ['takeout', 'Takeout']])}
      ${pick('Method', 'method', Payments.METHODS.map(v => [v, v]))}
      ${pick('Cashier', 'cashier', cashiers.map(v => [v, v]))}
      ${pick('Refund', 'refund', Object.entries(Refunds.LABELS))}
      <label>Sort<select name="order"><option value="newest">Newest first</option><option value="oldest">Oldest first</option></select></label></div>
    <div class="row between"><span class="muted" data-count role="status" aria-live="polite"></span><button type="button" data-act="clear">Clear filters</button></div></form>
    <div class="stats compact" data-summary role="group" aria-label="Summary of the transactions shown"></div>
    <div class="panel" data-list></div><button data-act="more" hidden>Show more</button>`;
  const form = root.querySelector('[data-filters]');
  /* Put back the filters from the last visit */
  Object.entries(History.saved).forEach(([name, value]) => { if (form.elements[name]) form.elements[name].value = value; });

  const draw = () => {
    const filters = Object.fromEntries(new FormData(form));
    History.saved = filters;
    const found = History.filter(sales, refunds, filters), s = History.summary(found, refunds);
    root.querySelector('[data-count]').textContent = `${found.length} of ${sales.length} transactions`;
    root.querySelector('[data-summary]').innerHTML =
      History.stat('Paid', peso(s.paid), `${s.paidCount} ${s.paidCount === 1 ? "sale" : "sales"}`) + History.stat('Pending', peso(s.pending), `${s.pendingCount} unpaid`) +
      History.stat('Cancelled', String(s.cancelledCount), 'not counted in sales') + History.stat('Refunded', peso(s.refunded), `${s.refundedCount} ${s.refundedCount === 1 ? "sale" : "sales"}`) +
      History.stat('Net sales', peso(s.net), 'paid minus refunds');
    root.querySelector('[data-list]').innerHTML = Receipts.rows(found.slice(0, shown), refunds);
    root.querySelector('[data-act=more]').hidden = found.length <= shown;
    /* Mark the quick date button that matches the dates now chosen */
    root.querySelectorAll('[data-act=preset]').forEach(b => {
      const [from, to] = History.presetRange(b.dataset.id);
      b.classList.toggle('on', (filters.from || '') === from && (filters.to || '') === to);
    });
  };
  form.onsubmit = event => event.preventDefault();
  form.oninput = form.onchange = () => { shown = History.PAGE; draw(); };
  actions(root, {
    receipt: ({id}) => Receipts.show(id),
    more: () => { shown += History.PAGE; draw(); },
    preset: ({id}) => { [form.elements.from.value, form.elements.to.value] = History.presetRange(id); shown = History.PAGE; draw(); },
    clear: () => { form.reset(); shown = History.PAGE; draw(); }
  });
  draw();
};
