'use strict';
const Receipts = {
  text(sale) {
    const rows = sale.items.map(i => `${i.name}\n  ${i.qty} x ${peso(i.price)} = ${peso(i.qty * i.price)}`);
    return ["J'S KITCHEN", 'Home Cooking', ' ', `ID: ${sale.id}`, `Date: ${when(sale.date)}`, `Cashier: ${sale.cashier}`,
      `Order: ${sale.orderType}`, '--------------------------------', ...rows, '--------------------------------',
      `TOTAL: ${peso(sale.total)}`, `Payment: ${sale.method}`, `Status: ${sale.status.toUpperCase()}`,
      sale.received === null ? '' : `Received: ${peso(sale.received)}\nChange: ${peso(sale.change)}`,
      sale.reference ? `Reference: ${sale.reference}` : '', ' ', 'Salamat po!'].filter(Boolean).join('\n');
  },

  /* The logo carries the shop name, so the two name lines are left out below it */
  paper: text => `<img class="rlogo" src="assets/logo.png" alt="J's Kitchen"><pre class="receipt">${esc(text.split('\n').slice(3).join('\n'))}</pre>`,

  download(filename, content, type) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([content], {type}));
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  },

  async show(id) {
    const sale = await DB.get('sales', id);
    if (!sale) return toast('Sale not found.');
    const text = Receipts.text(sale);
    const proof = (await DB.get('proofs', id))?.blob;
    const proofPart = sale.method === 'Cash' ? '' : `<strong>Customer's payment receipt</strong>
      ${proof ? `<div class="pic qr">${Images.tag(proof, 'Payment receipt')}</div>` : '<span class="muted">No picture yet.</span>'}
      ${!proof || Auth.isAdmin() ? Images.proofButtons() : ''}`;
    modal('Receipt', `${Receipts.paper(text)}${proofPart}<div class="row">
      <button type="button" data-do="print">Print</button><button type="button" data-do="save">Save</button>
      ${sale.status === 'pending' ? '<button type="button" class="primary" data-do="confirm">Confirm payment</button>' : ''}
      ${sale.status !== 'cancelled' && Auth.isAdmin() ? '<button type="button" class="danger" data-do="cancel">Cancel sale</button>' : ''}</div>`,
      {onOpen: form => {
        Images.onProof(form, async blob => {
          await DB.put('proofs', {saleId:id, blob});
          Receipts.show(id);
        }, error => form.querySelector('.error').textContent = error.message);
        const run = {
          print: async () => {
            $('printArea').innerHTML = Receipts.paper(text);
            /* Wait for the logo, or it can be missing on paper */
            await $('printArea').querySelector('img')?.decode().catch(() => {});
            window.print();
          },
          save: () => Receipts.download(`receipt-${sale.id}.txt`, text, 'text/plain'),
          confirm: async () => {
            if (!window.confirm(`Was ${peso(sale.total)} really received via ${sale.method}?`)) return;
            await Payments.confirm(sale.id);
            await App.render();
            Receipts.show(sale.id);
          },
          cancel: async () => {
            if (!window.confirm('Cancel this sale? Stock will be returned. Refund the customer yourself if they paid.')) return;
            await Payments.cancel(sale.id);
            await App.render();
            Receipts.show(sale.id);
          }
        };
        form.querySelectorAll('[data-do]').forEach(button => button.onclick = async () => {
          button.disabled = true;
          try { await run[button.dataset.do](); }
          catch (error) { form.querySelector('.error').textContent = error.message; }
          button.disabled = false;
        });
      }});
  },

  rows: sales => sales.map(s => `<button class="line" data-act="receipt" data-id="${esc(s.id)}">
    <span class="grow">${esc(s.items.map(i => `${i.qty}× ${i.name}`).join(', '))}
    <br><span class="muted">${esc(when(s.date))} · ${esc(s.cashier)} · ${esc(s.method)} · ${esc(s.orderType)}</span>
    <br><span class="muted">${esc(s.id)}</span></span>
    <span><strong>${peso(s.total)}</strong><br><span class="${s.status === 'paid' ? 'muted' : s.status === 'pending' ? 'warn' : 'bad'}">${esc(s.status)}</span></span></button>`).join('')
    || '<span class="muted">No transactions.</span>'
};

Views.history = async function (root) {
  const sales = (await DB.all('sales')).sort((a, b) => b.date.localeCompare(a.date));
  root.innerHTML = `<h2>Transactions</h2><div class="row" style="margin-bottom:10px">
    <label>Date (blank = latest 100)<input type="date"></label></div><div class="panel" data-list></div>`;
  const input = root.querySelector('input');
  const draw = () => root.querySelector('[data-list]').innerHTML =
    Receipts.rows(input.value ? sales.filter(s => dayKey(s.date) === input.value) : sales.slice(0, 100));
  input.onchange = draw;
  draw();
  actions(root, {receipt: ({id}) => Receipts.show(id)});
};
