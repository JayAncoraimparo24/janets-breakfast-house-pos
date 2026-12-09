'use strict';
const Payments = {
  METHODS: ['Cash','GCash','GoTyme','Other'],
  QR: ['GCash','GoTyme'],

  /* Save a sale. The transaction number is given here. A paid sale takes its stock right away; a pending one
     holds its stock until it is confirmed or cancelled. All in one transaction, so a failure leaves no number
     used and no stock taken or held. */
  async record(sale, proof) {
    await DB.tx(['sales','products','logs','proofs','counters','activity','ingredients','ingredientLogs','recipes'], async s => {
      sale.number = await Orders.nextNumber(s, sale.date);
      sale.orderStatus = 'pending';
      sale.statusHistory = [{status:'pending', at:sale.date, by:sale.cashier}];
      /* What the recipes use is saved on the sale, and the ingredients are taken or held in this same transaction */
      const use = await IngredientStock.plan(s, sale.items);
      if (use.length) sale.ingredientUse = use;
      if (sale.status === 'paid') {
        await Inventory.move(s, sale.items, -1, 'sale', sale.number);
        if (use.length) { await IngredientStock.deduct(s, use, sale.number, sale.id); sale.ingredientState = 'used'; }
      } else {
        await Inventory.reserve(s, sale.items, sale.number);
        sale.reserved = true;
        if (use.length) { await IngredientStock.hold(s, use, sale.number, sale.id); sale.ingredientState = 'held'; }
      }
      s('sales').add(sale);
      if (proof) s('proofs').put({saleId:sale.id, blob:proof});
      Activity.add(s, 'Order created', `${sale.number} ${peso(sale.total)} via ${sale.method}${sale.status === 'pending' ? ' (payment pending)' : ''}`);
    });
  },

  async confirm(id) {
    await Sync.fresh();
    return DB.tx(['sales','products','logs','activity','ingredients','ingredientLogs'], async s => {
      const sale = await DB.req(s('sales').get(id));
      if (!sale || sale.status !== 'pending') throw new Error('This sale is not pending.');
      if (Orders.statusOf(sale) === 'cancelled') throw new Error('This order was cancelled.');
      /* The stock was already held, so it is turned into a sale instead of being taken a second time.
         Pending sales saved before holds existed take their stock now, as they always did. */
      if (sale.reserved) await Inventory.settle(s, sale.items, 'sold', Orders.numberOf(sale));
      else await Inventory.move(s, sale.items, -1, 'sale', Orders.numberOf(sale));
      /* Held ingredients become used, once. Old pending sales have no saved ingredient use and are left alone. */
      if (sale.ingredientState === 'held') { await IngredientStock.settle(s, sale.ingredientUse, 'sold', Orders.numberOf(sale), sale.id); sale.ingredientState = 'used'; }
      Object.assign(sale, {status:'paid', reserved:false, paidAt:new Date().toISOString(), confirmedBy:App.user.name});
      s('sales').put(sale);
      Activity.add(s, 'Payment confirmed', `${Orders.numberOf(sale)} ${peso(sale.total)} via ${sale.method}`);
      return sale;
    });
  },

  /* A reason is required so a cancelled sale can be explained later */
  async cancel(id, reason) {
    Auth.requireAdmin();
    reason = (reason || '').trim();
    if (!reason) throw new Error('Write the reason for cancelling.');
    await Sync.fresh();
    await DB.tx(['sales','products','logs','activity','refunds','ingredients','ingredientLogs'], async s => {
      const sale = await DB.req(s('sales').get(id));
      if (!sale || sale.status === 'cancelled') throw new Error('This sale cannot be cancelled.');
      if ((await DB.req(s('refunds').getAll())).some(r => r.saleId === id)) throw new Error('This sale already has a refund, so it cannot be cancelled.');
      if (!Orders.canMove(Orders.statusOf(sale), 'cancelled')) throw new Error('A completed order cannot be cancelled. Use Refund instead.');
      if (sale.status === 'paid') await Inventory.move(s, sale.items, 1, 'cancel', Orders.numberOf(sale));
      if (sale.reserved) { await Inventory.settle(s, sale.items, 'released', Orders.numberOf(sale)); sale.reserved = false; }
      /* Ingredients go back exactly as they were taken or held, and only once */
      if (sale.ingredientState === 'used') { await IngredientStock.restore(s, sale.ingredientUse, 'cancel', Orders.numberOf(sale), sale.id); sale.ingredientState = 'returned'; }
      else if (sale.ingredientState === 'held') { await IngredientStock.settle(s, sale.ingredientUse, 'released', Orders.numberOf(sale), sale.id); sale.ingredientState = 'released'; }
      Activity.add(s, 'Sale cancelled', `${Orders.numberOf(sale)} ${peso(sale.total)} (was ${sale.status}): ${reason}`);
      Object.assign(sale, {status:'cancelled', orderStatus:'cancelled', cancelledAt:new Date().toISOString(), cancelledBy:App.user.name, cancelReason:reason});
      sale.statusHistory = [...(sale.statusHistory || []), {status:'cancelled', at:sale.cancelledAt, by:App.user.name}];
      s('sales').put(sale);
    });
  },

  /* order: {items, total, orderType}. onDone(sale) runs after saving. */
  async checkout(order, onDone) {
    const qr = new Map((await DB.all('qrCodes')).map(r => [r.method, r.blob]));
    let proof = null;
    modal(`Payment · ${peso(order.total)}`,
      choices('Payment method', 'method', Payments.METHODS, 'Cash') + '<div class="stack" data-detail></div>',
      {
        submit: 'Complete sale',
        onOpen: form => {
          const detail = form.querySelector('[data-detail]');
          const show = () => {
            const method = form.elements.method.value;
            proof = null; /* a picture belongs to one payment method */
            if (method === 'Cash') {
              detail.innerHTML = field('Amount received (₱)', 'received', '', 'type="number" step="0.01" min="0" inputmode="decimal"') +
                '<div class="row">' + [order.total, ...[2000, 5000, 10000, 20000, 50000, 100000].filter(v => v > order.total)].slice(0, 5)
                  .map((v, i) => `<button type="button" data-cash="${v}">${i ? '₱' + v / 100 : 'Exact'}</button>`).join('') + '</div>' +
                '<div class="strong" data-change></div>';
              form.elements.received.oninput = e => {
                const diff = Math.round(Number(e.target.value) * 100) - order.total;
                detail.querySelector('[data-change]').textContent = e.target.value === '' ? '' : diff < 0 ? `Short by ${peso(-diff)}` : `Change: ${peso(diff)}`;
              };
              detail.querySelectorAll('[data-cash]').forEach(button => button.onclick = () => {
                form.elements.received.value = (button.dataset.cash / 100).toFixed(2);
                form.elements.received.dispatchEvent(new Event('input'));
              });
            } else {
              detail.innerHTML = (Payments.QR.includes(method)
                  ? (qr.has(method) ? `<div class="pic qr">${Images.tag(qr.get(method), method + ' QR code')}</div>`
                    : `<span class="bad">No ${method} QR uploaded yet. The Admin can add it in More → Settings.</span>`) : '') +
                field('Reference number (optional)', 'reference', '', 'maxlength="60"') +
                '<span class="muted">Picture of the customer\'s payment receipt (optional)</span>' + Images.proofButtons() +
                '<div class="pic qr" data-proof-preview hidden></div>' +
                `<label class="check"><input type="checkbox" name="verified">I checked that the payment was received</label>
                <span class="muted">Not yet received? Save it as pending. Pending sales do not count as sales yet, but their items are held so no one else can take them.</span>
                <button type="button" data-pending>Save as pending</button>`;
              detail.querySelector('[data-pending]').onclick = () => save(form, 'pending');
              Images.onProof(detail, blob => {
                proof = blob;
                const preview = detail.querySelector('[data-proof-preview]');
                preview.hidden = false;
                preview.innerHTML = Images.tag(blob, 'Payment receipt');
              }, error => form.querySelector('.error').textContent = error.message);
            }
          };
          form.elements.method.onchange = show;
          show();
        },
        onSubmit: form => save(form, 'paid')
      });

    let saving = false;
    async function save(form, status) {
      if (saving) return;
      const d = new FormData(form), method = d.get('method'), now = new Date().toISOString();
      const sale = {id:newId('S'), date:now, paidAt:status === 'paid' ? now : null, status, method,
        orderType:order.orderType, items:order.items, total:order.total, userId:App.user.id, cashier:App.user.name,
        received:null, change:null, reference:(d.get('reference') || '').trim()};
      saving = true;
      try {
        if (method === 'Cash') {
          sale.received = toCentavos(d.get('received'));
          if (sale.received < sale.total) throw new Error('Amount received is less than the total.');
          sale.change = sale.received - sale.total;
        } else if (status === 'paid' && !d.has('verified')) {
          throw new Error('Check the box after confirming the payment, or save as pending.');
        }
        await Payments.record(sale, method === 'Cash' ? null : proof);
        $('dlg').close();
        await onDone(sale);
      } catch (error) {
        if (!$('dlg').open) throw error;
        form.querySelector('.error').textContent = error.message;
      } finally { saving = false; }
    }
  }
};
