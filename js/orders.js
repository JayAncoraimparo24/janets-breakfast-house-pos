'use strict';
/* Transaction numbers and the order status flow.
   The order status (kitchen side) is separate from sale.status, which stays the payment status. */
const Orders = {
  STATUSES: ['pending','preparing','served','completed','cancelled'],
  LABELS: {pending:'Pending', preparing:'Preparing', served:'Served', completed:'Completed', cancelled:'Cancelled'},
  /* Only these moves are allowed. Completed and Cancelled are final. */
  NEXT: {pending:['preparing','cancelled'], preparing:['served','cancelled'], served:['completed','cancelled'], completed:[], cancelled:[]},

  /* Sales saved before order statuses existed: paid ones count as completed */
  statusOf: sale => sale.orderStatus || (sale.status === 'cancelled' ? 'cancelled' : sale.status === 'pending' ? 'pending' : 'completed'),
  numberOf: sale => sale.number || sale.id,
  canMove: (from, to) => Orders.NEXT[from]?.includes(to) ?? false,

  /* JBH-YYYYMMDD-001. The counter is read and saved in the same transaction as the sale,
     so two sales, even from two open tabs, can never receive the same number.
     Must run inside a DB.tx that includes `counters`. */
  async nextNumber(s, when = new Date()) {
    const day = dayKey(when).replaceAll('-', '');
    const key = 'sale-' + day;
    const counter = (await DB.req(s('counters').get(key))) || {key, value:0};
    counter.value++;
    s('counters').put(counter);
    return `JBH-${day}-${DB.device}${String(counter.value).padStart(3, '0')}`;
  },

  /* Move an order one step forward. Cancelling goes through Payments.cancel, which needs a reason. */
  async move(id, to) {
    if (to === 'cancelled') throw new Error('Use Cancel sale, which asks for a reason.');
    return DB.tx(['sales','activity'], async s => {
      const sale = await DB.req(s('sales').get(id));
      if (!sale) throw new Error('Sale not found.');
      const from = Orders.statusOf(sale);
      if (!Orders.canMove(from, to)) throw new Error(`An order that is ${Orders.LABELS[from].toLowerCase()} cannot become ${Orders.LABELS[to]?.toLowerCase() || to}.`);
      if (to === 'completed' && sale.status !== 'paid') throw new Error('Confirm the payment before completing this order.');
      sale.orderStatus = to;
      sale.statusHistory = [...(sale.statusHistory || []), {status:to, at:new Date().toISOString(), by:App.user.name}];
      s('sales').put(sale);
      Activity.add(s, 'Order status', `${Orders.numberOf(sale)}: ${Orders.LABELS[from]} to ${Orders.LABELS[to]}`);
      return sale;
    });
  }
};
