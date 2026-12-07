'use strict';
const Inventory = {
  LABELS: {initial:'Initial stock', manual:'Manual update', sale:'Sale', cancel:'Cancelled sale', refund:'Refunded items returned', personal:'Personal consumption',
    reserve:'Held for pending payment', release:'Hold released'},
  log: (product, type, before, after, note, qty = null) => ({id:newId('log'), date:new Date().toISOString(),
    productId:product.id, name:product.name, type, before, after, qty, note, userId:App.user.id, user:App.user.name}),

  /* Must run inside a DB.tx that includes products and logs.
     items: [{productId, qty}], direction: -1 takes stock, 1 returns it */
  async move(s, items, direction, type, note) {
    for (const item of items) {
      const p = await DB.req(s('products').get(item.productId));
      if (!p) { if (direction > 0) continue; throw new Error('A product in this order no longer exists.'); }
      const before = p.stock;
      if (direction < 0) {
        if (p.archived || !p.available) throw new Error(`${p.name} is not available.`);
        /* Stock held for pending payments is not available to anyone else */
        if (before !== null && Products.free(p) < item.qty) throw new Error(`Not enough stock for ${p.name} (${Products.free(p)} left).`);
      }
      if (before !== null) { p.stock = before + direction * item.qty; s('products').put(p); }
      s('logs').add(Inventory.log(p, type, before, p.stock, note, item.qty));
    }
  },

  /* Hold stock for a payment that is not confirmed yet. The shelf count does not change, only the held amount,
     so the stock is neither sold twice nor taken twice. Must run inside the same DB.tx as the pending sale. */
  async reserve(s, items, note) {
    for (const item of items) {
      const p = await DB.req(s('products').get(item.productId));
      if (!p) throw new Error('A product in this order no longer exists.');
      if (p.archived || !p.available) throw new Error(`${p.name} is not available.`);
      if (p.stock === null) continue;
      if (Products.free(p) < item.qty) throw new Error(`Not enough stock for ${p.name} (${Products.free(p)} left).`);
      p.reserved = (p.reserved || 0) + item.qty;
      s('products').put(p);
      s('logs').add(Inventory.log(p, 'reserve', p.stock, p.stock, note, item.qty));
    }
  },

  /* Give the held stock back (payment cancelled) or turn it into a real sale (payment confirmed) */
  async settle(s, items, outcome, note) {
    for (const item of items) {
      const p = await DB.req(s('products').get(item.productId));
      if (!p || p.stock === null) continue;
      const held = Math.min(item.qty, p.reserved || 0);
      p.reserved = (p.reserved || 0) - held;
      if (outcome === 'sold') {
        if (p.stock < held) throw new Error(`Not enough stock for ${p.name} (${p.stock} left).`);
        p.stock -= held;
      }
      s('products').put(p);
      s('logs').add(Inventory.log(p, outcome === 'sold' ? 'sale' : 'release', outcome === 'sold' ? p.stock + held : p.stock, p.stock, note, held));
    }
  },

  async consume(productId, qty, note) {
    await DB.tx(['products','logs','activity'], async s => {
      const p = await DB.req(s('products').get(productId));
      await Inventory.move(s, [{productId, qty}], -1, 'personal', note);
      Activity.add(s, 'Inventory adjusted', `${p.name}: personal consumption of ${qty}${note ? ` (${note})` : ''}`);
    });
  },

  async setStock(productId, stock, note) {
    Auth.requireAdmin();
    await DB.tx(['products','logs','activity'], async s => {
      const p = await DB.req(s('products').get(productId));
      if (!p) throw new Error('This product no longer exists.');
      const before = p.stock;
      if (before === stock) return;
      if (stock !== null && stock < (p.reserved || 0)) throw new Error(`${p.reserved} are held for pending payments. Stock cannot be lower than that.`);
      p.stock = stock;
      s('products').put(p);
      s('logs').add(Inventory.log(p, 'manual', before, stock, note));
      Activity.add(s, 'Inventory adjusted', `${p.name}: stock ${before ?? 'not tracked'} to ${stock}${note ? ` (${note})` : ''}`);
    });
  }
};

Views.inventory = async function (root) {
  const [products, logs] = await Promise.all([Products.list(), DB.all('logs')]);
  logs.sort((a, b) => b.date.localeCompare(a.date));
  /* Cashiers only see personal consumption */
  const shown = (Auth.isAdmin() ? logs : logs.filter(l => l.type === 'personal')).slice(0, 100);
  const alerts = products.filter(p => Products.isOut(p) || Products.isLow(p));
  root.innerHTML = `<h2>Inventory</h2>
    <div class="row"><button class="primary" data-act="consume">Personal consumption</button></div>
    <h3>Alerts</h3><div class="panel">${alerts.map(p => `<div class="line"><span class="grow">${esc(p.name)}</span>
      <span class="${Products.isOut(p) ? 'bad' : 'warn'}">${esc(Products.status(p))}</span></div>`).join('') || '<span class="muted">No low or out-of-stock products.</span>'}</div>
    ${Auth.isAdmin() ? `<h3>Stock (tap to update)</h3><div class="panel">${products.map(p => `<button class="line" data-act="stock" data-id="${esc(p.id)}">
      <span class="grow">${esc(p.name)}</span><span class="muted">${esc(Products.status(p))}</span></button>`).join('')}</div>` : ''}
    <h3>History</h3><div class="panel">${shown.map(l => `<div class="line"><span class="grow">${esc(l.name)} · ${esc(Inventory.LABELS[l.type] || l.type)}
      <br><span class="muted">${esc(when(l.date))} · ${esc(l.user)}${l.note ? ' · ' + esc(l.note) : ''}</span></span>
      <span class="muted">${l.qty === null ? '' : 'qty ' + esc(l.qty) + '<br>'}${esc(l.before ?? '—')} → ${esc(l.after ?? '—')}</span></div>`).join('') || '<span class="muted">No records yet.</span>'}</div>`;

  actions(root, {
    consume: () => {
      const options = products.filter(p => p.available && Products.free(p) !== 0);
      if (!options.length) return toast('No available products.');
      modal('Personal consumption',
        `<label>Product<select name="id">${options.map(p => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('')}</select></label>` +
        field('Quantity', 'qty', '1', 'type="number" min="1" inputmode="numeric"') + field('Note (optional)', 'note', '', 'maxlength="100"') +
        '<span class="muted">Deducts stock. Not counted as sales.</span>',
        {onSubmit: async form => {
          const d = new FormData(form);
          await Inventory.consume(d.get('id'), toCount(d.get('qty'), 1), d.get('note').trim());
          toast('Recorded.');
          App.render();
        }});
    },
    stock: ({id}) => {
      const p = products.find(x => x.id === id);
      modal(`Update stock: ${p.name}`, field('New stock count', 'stock', p.stock ?? '', 'type="number" min="0" inputmode="numeric"') +
        field('Reason (optional)', 'note', '', 'maxlength="100"'),
        {onSubmit: async form => {
          const d = new FormData(form);
          await Inventory.setStock(id, toCount(d.get('stock')), d.get('note').trim());
          App.render();
        }});
    }
  });
};
