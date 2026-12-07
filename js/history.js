'use strict';
/* Order history with search, filters and sorting. Filtering is a pure function so it can be checked on its own. */
const History = {
  PAGE: 50,

  /* f: {text, from, to, status, method, cashier, refund, order}. Dates are local day keys. */
  filter(sales, refunds, f) {
    const text = (f.text || '').trim().toLowerCase();
    const list = sales.filter(s => {
      const day = dayKey(s.paidAt || s.date);
      if (text && !(Orders.numberOf(s).toLowerCase().includes(text) || s.id.toLowerCase().includes(text) || s.items.some(i => i.name.toLowerCase().includes(text)))) return false;
      if (f.from && day < f.from && dayKey(s.date) < f.from) return false;
      if (f.to && dayKey(s.date) > f.to && day > f.to) return false;
      if (f.status && Orders.statusOf(s) !== f.status) return false;
      if (f.method && s.method !== f.method) return false;
      if (f.cashier && s.cashier !== f.cashier) return false;
      if (f.refund && Refunds.summary(s, refunds).status !== f.refund) return false;
      return true;
    });
    const sign = f.order === 'oldest' ? 1 : -1;
    return list.sort((a, b) => sign * a.date.localeCompare(b.date));
  }
};

Views.history = async function (root) {
  const [sales, refunds] = await Promise.all([DB.all('sales'), DB.all('refunds')]);
  const cashiers = [...new Set(sales.map(s => s.cashier))].sort();
  const pick = (label, name, options) => `<label>${label}<select name="${name}"><option value="">All</option>${options.map(([v, l]) =>
    `<option value="${esc(v)}">${esc(l)}</option>`).join('')}</select></label>`;
  let shown = History.PAGE;

  root.innerHTML = `<h2>Transactions</h2><form class="panel stack" data-filters>
    ${field('Search number or product', 'text', '', 'type="search" maxlength="60"')}
    <div class="row"><label>From<input type="date" name="from"></label><label>To<input type="date" name="to"></label></div>
    <div class="row">${pick('Order status', 'status', Orders.STATUSES.map(v => [v, Orders.LABELS[v]]))}
      ${pick('Payment', 'method', Payments.METHODS.map(v => [v, v]))}
      ${pick('Cashier', 'cashier', cashiers.map(v => [v, v]))}
      ${pick('Refund', 'refund', Object.entries(Refunds.LABELS))}
      <label>Sort<select name="order"><option value="newest">Newest first</option><option value="oldest">Oldest first</option></select></label></div></form>
    <div class="panel" data-list></div><button data-act="more" hidden>Show more</button>`;
  const form = root.querySelector('[data-filters]');
  const draw = () => {
    const found = History.filter(sales, refunds, Object.fromEntries(new FormData(form)));
    root.querySelector('[data-list]').innerHTML = Receipts.rows(found.slice(0, shown), refunds);
    root.querySelector('[data-act=more]').hidden = found.length <= shown;
  };
  form.onsubmit = event => event.preventDefault();
  form.oninput = form.onchange = () => { shown = History.PAGE; draw(); };
  actions(root, {receipt: ({id}) => Receipts.show(id), more: () => { shown += History.PAGE; draw(); }});
  draw();
};
