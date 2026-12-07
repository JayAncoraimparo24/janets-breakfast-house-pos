'use strict';
const Products = {
  async list(includeArchived = false) {
    return (await DB.all('products')).filter(p => includeArchived || !p.archived).sort((a, b) => a.id.localeCompare(b.id));
  },
  /* Stock that can still be promised to a new order: what is on the shelf minus the amounts
     held for pending payments. Null means the product's stock is not tracked. */
  free: p => p.stock === null ? null : p.stock - (p.reserved || 0),
  isOut: p => !p.available || (p.stock !== null && Products.free(p) <= 0),
  isLow: p => !Products.isOut(p) && p.stock !== null && p.minStock !== null && Products.free(p) <= p.minStock,
  canSell: p => !p.archived && !Products.isOut(p) && p.price !== null,
  status(p) {
    if (p.archived) return 'Archived';
    if (Products.isOut(p)) return p.reserved ? `Out of stock (${p.reserved} held for pending payment)` : 'Out of stock';
    if (p.stock === null) return 'Stock not tracked';
    return `${Products.free(p)} in stock${Products.isLow(p) ? ' (low)' : ''}${p.reserved ? `, ${p.reserved} held for pending payment` : ''}`;
  },
  card(p, blob, act, disabled) {
    return `<button class="card" data-act="${act}" data-id="${esc(p.id)}" ${disabled ? 'disabled' : ''}>
      <div class="pic">${blob ? Images.tag(blob, p.name) : `<span class="initial" aria-hidden="true">${esc(p.name.charAt(0).toUpperCase())}</span>`}</div>
      <div class="info"><span class="strong">${esc(p.name)}</span>
      <span class="strong">${p.price === null ? 'No price yet' : peso(p.price)}</span>
      <span class="muted ${Products.isOut(p) ? 'bad' : Products.isLow(p) ? 'warn' : ''}">${esc(Products.status(p))}${p.category ? ' · ' + esc(p.category) : ''}</span></div></button>`;
  },

  /* Sales and stock history keep their own copy of the name and price */
  async remove(id) {
    Auth.requireAdmin();
    await DB.tx(['products','images','recipes','activity'], async s => {
      const product = await DB.req(s('products').get(id));
      s('products').delete(id);
      s('images').delete(id);
      s('recipes').delete(id); /* a recipe cannot outlive its product */
      Activity.add(s, 'Product deleted', product?.name || id);
    });
    delete POS.cart[id];
    POS.save();
  },

  form(product, image) {
    Auth.requireAdmin();
    const p = product || {id:newId('p'), name:'', category:'', price:null, stock:null, minStock:null, available:true, archived:false};
    let pending; /* undefined = keep, null = remove, Blob = new */
    let working = false;
    modal(product ? 'Edit product' : 'Add product',
      `<div class="pic" data-preview>${Images.tag(image, p.name)}</div>
      <div class="row"><label class="btn">${icon('upload')}Upload / replace<input type="file" name="file" accept="${Images.ACCEPT}" hidden></label>
      <button type="button" data-remove>${icon('trash')}Remove photo</button></div>` +
      field('Name', 'name', p.name, 'maxlength="60"') +
      field('Price (₱)', 'price', p.price === null ? '' : (p.price / 100).toFixed(2), 'type="number" step="0.01" min="0" inputmode="decimal"') +
      field('Category (optional)', 'category', p.category, 'maxlength="40"') +
      field(product ? 'Stock (blank = not tracked)' : 'Initial stock (blank = not tracked)', 'stock', p.stock ?? '', 'type="number" min="0" inputmode="numeric"') +
      field('Low stock alert at (optional)', 'minStock', p.minStock ?? '', 'type="number" min="0" inputmode="numeric"') +
      `<label class="check"><input type="checkbox" name="available" ${p.available ? 'checked' : ''}>Available for sale</label>` +
      (product ? `<label class="check"><input type="checkbox" name="archived" ${p.archived ? 'checked' : ''}>Archive (hide from POS)</label><button type="button" class="danger" data-delete>${icon('trash')}Delete product permanently</button>` : ''),
      {
        onOpen: form => {
          const preview = form.querySelector('[data-preview]');
          form.elements.file.onchange = async e => {
            const file = e.target.files[0];
            e.target.value = '';
            if (!file) return;
            working = true;
            try { pending = await Images.food(file); preview.innerHTML = Images.tag(pending, 'Preview'); form.querySelector('.error').textContent = ''; }
            catch (error) { form.querySelector('.error').textContent = error.message; }
            working = false;
          };
          form.querySelector('[data-remove]').onclick = () => { pending = null; preview.innerHTML = icon('image'); };
          const del = form.querySelector('[data-delete]');
          if (del) del.onclick = async () => {
            if (!window.confirm(`Delete "${p.name}" and its photo permanently? Past sales are kept.`)) return;
            try { await Products.remove(p.id); $('dlg').close(); toast('Product deleted.'); App.render(); }
            catch (error) { form.querySelector('.error').textContent = error.message; }
          };
        },
        onSubmit: async form => {
          Auth.requireAdmin();
          if (working) throw new Error('Please wait for the photo.');
          const d = new FormData(form);
          const optional = (name, convert) => d.get(name).trim() === '' ? null : convert(d.get(name));
          const next = {...p, name:d.get('name').trim(), category:d.get('category').trim(),
            price:optional('price', toCentavos), stock:optional('stock', toCount), minStock:optional('minStock', toCount),
            available:d.has('available'), archived:d.has('archived')};
          if (!next.name) throw new Error('Name is required.');
          const stockEdited = d.get('stock') !== String(p.stock ?? '');
          await DB.tx(['products','images','logs','activity'], async s => {
            const current = await DB.req(s('products').get(p.id));
            const sameName = (await DB.req(s('products').getAll())).some(x => x.id !== p.id && x.name.trim().toLowerCase() === next.name.toLowerCase());
            if (sameName) throw new Error('A product with this name already exists.');
            const price = x => x === null ? 'no price' : peso(x);
            if (!current) Activity.add(s, 'Product added', `${next.name}, ${price(next.price)}`);
            else {
              if (current.price !== next.price) Activity.add(s, 'Price changed', `${next.name}: ${price(current.price)} to ${price(next.price)}`);
              const edits = [current.name !== next.name && `name was ${current.name}`, current.category !== next.category && 'category',
                current.available !== next.available && (next.available ? 'now available' : 'not available'),
                current.archived !== next.archived && (next.archived ? 'archived' : 'restored from archive')].filter(Boolean);
              if (edits.length) Activity.add(s, 'Product edited', `${next.name}: ${edits.join(', ')}`);
            }
            /* Keep the latest stock unless this form changed it. Held stock is never taken from the form,
               because pending payments may have changed it since the form was opened. */
            if (current && !stockEdited) next.stock = current.stock;
            next.reserved = current?.reserved || 0;
            if (next.stock !== null && next.stock < next.reserved) throw new Error(`${next.reserved} are held for pending payments. Stock cannot be lower than that.`);
            s('products').put(next);
            const before = current ? current.stock : null;
            if (before !== next.stock) {
              s('logs').add(Inventory.log(next, current ? 'manual' : 'initial', before, next.stock, ''));
              if (current) Activity.add(s, 'Inventory adjusted', `${next.name}: stock ${before ?? 'not tracked'} to ${next.stock ?? 'not tracked'}`);
            }
            if (pending) s('images').put({productId:p.id, blob:pending});
            if (pending === null) s('images').delete(p.id);
          });
          toast('Product saved.');
          App.render();
        }
      });
  }
};

Views.products = async function (root) {
  Auth.requireAdmin();
  const [products, images] = await Promise.all([Products.list(true), Images.map()]);
  root.innerHTML = `<div class="row between"><h2>Products</h2><button class="primary" data-act="add">${icon('plus')}Add product</button></div>
    <div class="grid">${products.map(p => Products.card(p, images.get(p.id), 'edit')).join('')}</div>`;
  actions(root, {
    add: () => Products.form(null),
    edit: ({id}) => Products.form(products.find(p => p.id === id), images.get(id))
  });
};
