'use strict';
const Receipts = {
  text(sale, refunds = []) {
    const rows = sale.items.map(i => `${i.name}\n  ${i.qty} x ${peso(i.price)} = ${peso(i.qty * i.price)}`);
    const refunded = refunds.reduce((sum, r) => sum + r.amount, 0);
    return ["J'S KITCHEN", 'Home Cooking', ' ', `No: ${Orders.numberOf(sale)}`, `Date: ${when(sale.date)}`, `Cashier: ${sale.cashier}`,
      `Order: ${sale.orderType}`, '--------------------------------', ...rows, '--------------------------------',
      `TOTAL: ${peso(sale.total)}`, `Payment: ${sale.method}`, `Status: ${sale.status.toUpperCase()}`, sale.cancelReason ? `Reason: ${sale.cancelReason}` : '',
      refunded ? `Refunded: ${peso(refunded)}` : '',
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

  /* Order status steps, refunds and payment details shown under the receipt */
  details(sale, refunds) {
    const info = Refunds.summary(sale, refunds);
    const history = (sale.statusHistory || []).map(h => `${Orders.LABELS[h.status] || h.status} · ${when(h.at)} · ${h.by}`);
    return `<div class="panel stack"><div class="row between"><span>Order status</span><strong>${esc(Orders.LABELS[Orders.statusOf(sale)])}</strong></div>
      ${history.length ? `<span class="muted">${history.map(esc).join('<br>')}</span>` : ''}
      <div class="row between"><span>Refund status</span><strong>${esc(Refunds.LABELS[info.status])}</strong></div>
      ${info.refunds.map(r => `<div class="line"><span class="grow">${peso(r.amount)} via ${esc(r.method)}
        <br><span class="muted">${esc(when(r.date))} · ${esc(r.user)} · ${esc(r.reason)}${r.items.length ? ' · ' + esc(r.items.map(i => `${i.qty}x ${i.name}`).join(', ')) : ''}${r.restocked ? ' · back in stock' : ''}</span></span></div>`).join('')}
      ${sale.cancelReason ? `<span class="muted">Cancelled by ${esc(sale.cancelledBy || '')}: ${esc(sale.cancelReason)}</span>` : ''}</div>`;
  },

  async show(id) {
    const sale = await DB.get('sales', id);
    if (!sale) return toast('Sale not found.');
    const refunds = (await DB.all('refunds')).filter(r => r.saleId === id);
    const text = Receipts.text(sale, refunds);
    const proof = (await DB.get('proofs', id))?.blob;
    const proofPart = sale.method === 'Cash' ? '' : `<strong>Customer's payment receipt</strong>
      ${proof ? `<div class="pic qr">${Images.tag(proof, 'Payment receipt')}</div>` : '<span class="muted">No picture yet.</span>'}
      ${!proof || Auth.isAdmin() ? Images.proofButtons() : ''}`;
    const status = Orders.statusOf(sale);
    const step = Orders.NEXT[status].find(next => next !== 'cancelled');
    const canRefund = Auth.isAdmin() && sale.status === 'paid' && Refunds.summary(sale, refunds).remaining > 0;
    modal(`Receipt · ${Orders.numberOf(sale)}`, `${Receipts.paper(text)}${Receipts.details(sale, refunds)}${proofPart}
      ${step === 'completed' && sale.status !== 'paid' ? '<span class="muted">Confirm the payment to complete this order.</span>' : ''}<div class="row">
      <button type="button" data-do="print">Print</button><button type="button" data-do="bluetooth">Bluetooth printer</button><button type="button" data-do="rawbt">RawBT</button><button type="button" data-do="save">Save</button>
      ${sale.status === 'pending' && status !== 'cancelled' ? '<button type="button" class="primary" data-do="confirm">Confirm payment</button>' : ''}
      ${step && !(step === 'completed' && sale.status !== 'paid') ? `<button type="button" class="primary" data-do="step">Mark ${Orders.LABELS[step].toLowerCase()}</button>` : ''}
      ${canRefund ? '<button type="button" data-do="refund">Refund</button>' : ''}
      ${Orders.canMove(status, 'cancelled') && Auth.isAdmin() && !refunds.length ? '<button type="button" class="danger" data-do="cancel">Cancel sale</button>' : ''}</div>`,
      {onOpen: form => {
        Images.onProof(form, async blob => {
          await DB.put('proofs', {saleId:id, blob});
          Receipts.show(id);
        }, error => form.querySelector('.error').textContent = error.message);
        const reopen = async () => { await App.render(); Receipts.show(id); };
        const run = {
          print: async () => {
            $('printArea').innerHTML = Receipts.paper(text);
            /* Wait for the logo, or it can be missing on paper */
            await $('printArea').querySelector('img')?.decode().catch(() => {});
            window.print();
          },
          save: () => Receipts.download(`receipt-${Orders.numberOf(sale)}.txt`, text, 'text/plain'),
          bluetooth: () => Printer.print(text).then(() => toast('Sent to the printer.')).catch(error => toast(error.message)),
          rawbt: () => { location.href = Printer.rawbtLink(Printer.bytes(text)); },
          confirm: async () => {
            if (!window.confirm(`Was ${peso(sale.total)} really received via ${sale.method}?`)) return;
            await Payments.confirm(sale.id);
            await reopen();
          },
          step: async () => { await Orders.move(sale.id, step); await reopen(); },
          refund: () => Refunds.form(sale, refunds, reopen),
          cancel: () => modal('Cancel this sale?',
            field('Reason', 'reason', '', 'maxlength="100"') + '<span class="muted">Stock will be returned. Refund the customer yourself if they paid.</span>',
            {submit:'Yes, cancel sale', onSubmit: async f => {
              await Payments.cancel(sale.id, f.elements.reason.value);
              await reopen();
            }})
        };
        form.querySelectorAll('[data-do]').forEach(button => button.onclick = async () => {
          button.disabled = true;
          try { await run[button.dataset.do](); }
          catch (error) { form.querySelector('.error').textContent = error.message; }
          button.disabled = false;
        });
      }});
  },

  /* One line per sale. refunds is optional and adds a refund badge. */
  rows: (sales, refunds = []) => sales.map(s => {
    const info = Refunds.summary(s, refunds);
    const status = Orders.statusOf(s);
    return `<button class="line" data-act="receipt" data-id="${esc(s.id)}">
    <span class="grow">${esc(s.items.map(i => `${i.qty}× ${i.name}`).join(', '))}
    <br><span class="muted">${esc(when(s.date))} · ${esc(s.cashier)} · ${esc(s.method)} · ${esc(s.orderType)}</span>
    <br><span class="muted">${esc(Orders.numberOf(s))} · ${esc(Orders.LABELS[status])}${info.status !== 'none' ? ' · ' + esc(Refunds.LABELS[info.status]) : ''}</span></span>
    <span><strong>${peso(s.total)}</strong><br><span class="badge ${esc(s.status)}">${esc(s.status)}</span></span></button>`;
  }).join('') || '<span class="empty">No transactions found.<br><span class="muted">Try a different date or clear the filters.</span></span>'
};
