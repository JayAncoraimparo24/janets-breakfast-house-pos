'use strict';
/* Refunds are separate records linked to a sale. The original sale is never changed or deleted. */
const Refunds = {
  /* What was already refunded for one sale, and what can still be refunded */
  summary(sale, refunds) {
    const own = refunds.filter(r => r.saleId === sale.id);
    const refunded = own.reduce((sum, r) => sum + r.amount, 0);
    const qty = new Map();
    own.forEach(r => r.items.forEach(i => qty.set(i.productId, (qty.get(i.productId) || 0) + i.qty)));
    return {refunds:own, refunded, remaining:sale.total - refunded, qty,
      status: refunded === 0 ? 'none' : refunded >= sale.total ? 'full' : 'partial'};
  },
  LABELS: {none:'No refund', partial:'Partly refunded', full:'Fully refunded'},

  /* amount is in centavos. items: [{productId, qty}] are optional and only record what came back. */
  async create(saleId, {amount, reason, method, items = [], restock = false}) {
    Auth.requireAdmin();
    reason = (reason || '').trim();
    if (!reason) throw new Error('Write the reason for the refund.');
    if (!Payments.METHODS.includes(method)) throw new Error('Choose how the money was returned.');
    await Sync.fresh();
    if (!Number.isInteger(amount) || amount <= 0) throw new Error('Refund amount must be more than zero.');
    return DB.tx(['sales','refunds','products','logs','activity','ingredients','ingredientLogs'], async s => {
      const sale = await DB.req(s('sales').get(saleId));
      if (!sale) throw new Error('Sale not found.');
      if (sale.status !== 'paid') throw new Error('Only paid sales can be refunded.');
      const before = Refunds.summary(sale, await DB.req(s('refunds').getAll()));
      if (amount > before.remaining) throw new Error(`Only ${peso(before.remaining)} can still be refunded.`);

      const lines = items.filter(i => i.qty > 0).map(i => {
        const line = sale.items.find(x => x.productId === i.productId);
        if (!line) throw new Error('That product is not in this sale.');
        if (!Number.isInteger(i.qty) || i.qty > line.qty - (before.qty.get(line.productId) || 0)) throw new Error(`Too many ${line.name} to refund.`);
        return {productId:line.productId, name:line.name, price:line.price, qty:i.qty};
      });
      const refund = {id:newId('R'), saleId, number:Orders.numberOf(sale), amount, reason, method, date:new Date().toISOString(),
        items:lines, restocked:restock && lines.length > 0, userId:App.user.id, user:App.user.name};
      /* Ingredients come back only with the items, and only for sales that took ingredients. The refund remembers what it returned. */
      const back = refund.restocked && sale.ingredientState === 'used' ? IngredientStock.returnsFor(sale.ingredientUse, lines) : [];
      if (back.length) refund.ingredientsReturned = back;
      s('refunds').add(refund);
      if (refund.restocked) await Inventory.move(s, lines, 1, 'refund', refund.number);
      if (back.length) await IngredientStock.restore(s, back, 'refund', refund.number, sale.id);
      Activity.add(s, 'Refund', `${refund.number} ${peso(amount)} via ${method}: ${reason}`);
      return refund;
    });
  },

  /* Dialog for the Admin. onDone runs after the refund is saved. */
  form(sale, refunds, onDone) {
    Auth.requireAdmin();
    const info = Refunds.summary(sale, refunds);
    const open = sale.items.map((line, index) => ({line, index, left:line.qty - (info.qty.get(line.productId) || 0)})).filter(x => x.left > 0);
    modal(`Refund · ${Orders.numberOf(sale)}`,
      `<span class="muted">Left to refund: ${peso(info.remaining)} of ${peso(sale.total)}</span>` +
      open.map(({line, index, left}) => field(`${line.name} · ${peso(line.price)} each (up to ${left})`, 'qty' + index, '0',
        `type="number" min="0" max="${left}" inputmode="numeric" data-price="${line.price}"`)).join('') +
      '<button type="button" data-all>Refund everything left</button>' +
      field('Refund amount (₱)', 'amount', '', 'type="number" step="0.01" min="0" inputmode="decimal"') +
      choices('Money returned by', 'method', Payments.METHODS, sale.method) +
      field('Reason', 'reason', '', 'maxlength="100"') +
      (open.length ? '<label class="check"><input type="checkbox" name="restock">Put the items back in stock</label>' : ''),
      {submit:'Refund', onOpen: form => {
        const amount = form.elements.amount;
        const quantities = [...form.querySelectorAll('[data-price]')];
        /* Picking items fills in the amount; it can still be changed by hand */
        const sumItems = () => amount.value = (quantities.reduce((t, q) => t + (Number(q.value) || 0) * Number(q.dataset.price), 0) / 100).toFixed(2);
        quantities.forEach(q => q.oninput = sumItems);
        form.querySelector('[data-all]').onclick = () => {
          quantities.forEach(q => q.value = q.max);
          amount.value = (info.remaining / 100).toFixed(2);
        };
      }, onSubmit: async form => {
        const d = new FormData(form);
        const items = open.map(({line, index}) => ({productId:line.productId, qty:Number(d.get('qty' + index) || 0)}));
        await Refunds.create(sale.id, {amount:toCentavos(d.get('amount')), reason:d.get('reason'), method:d.get('method'), items, restock:d.has('restock')});
        toast('Refund saved.');
        await onDone();
      }});
  }
};
