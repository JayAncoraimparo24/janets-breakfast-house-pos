'use strict';
/* The cart survives a page refresh */
const POS = {
  cart: JSON.parse(localStorage.getItem('cart') || '{}'),
  orderType: localStorage.getItem('orderType') || 'dine-in',
  search: '',
  category: 'All',
  save() {
    localStorage.setItem('cart', JSON.stringify(POS.cart));
    localStorage.setItem('orderType', POS.orderType);
  },
  clear() { POS.cart = {}; POS.orderType = 'dine-in'; POS.save(); }
};

Views.pos = async function (root) {
  const [products, images, ingredientList, recipeList] = await Promise.all([Products.list(), Images.map(), DB.all('ingredients'), DB.all('recipes')]);
  const byId = new Map(products.map(p => [p.id, p]));
  const ingredients = new Map(ingredientList.map(i => [i.id, i])), recipes = new Map(recipeList.map(r => [r.productId, r]));
  /* Products in the cart that cannot be made with the ingredients free right now (the sale itself is checked again when saved) */
  const short = (cart = POS.cart) => IngredientStock.shortages(Object.entries(cart).filter(([id]) => byId.has(id)).map(([productId, qty]) => ({productId, qty})), recipes, ingredients);
  const categories = ['All', ...new Set(products.map(p => p.category).filter(Boolean))];
  if (!categories.includes(POS.category)) POS.category = 'All';

  root.innerHTML = `<div class="pos"><section><input type="search" placeholder="Search product" aria-label="Search product" value="${esc(POS.search)}">
    <div class="row" data-cats style="margin:10px 0"></div><div class="grid" data-grid></div></section>
    <aside data-order><h3>Current order</h3><div class="panel" data-cart></div></aside></div>
    <button class="primary orderbar" data-act="showOrder" hidden></button><p class="sr" role="status" aria-live="polite" data-live></p>`;
  const $q = selector => root.querySelector(selector);

  function drawGrid() {
    const term = POS.search.toLowerCase();
    $q('[data-cats]').innerHTML = categories.length > 1 ? categories.map(c =>
      `<button data-act="category" data-id="${esc(c)}" class="${c === POS.category ? 'on' : ''}">${esc(c)}</button>`).join('') : '';
    $q('[data-grid]').innerHTML = products
      .filter(p => (POS.category === 'All' || p.category === POS.category) && p.name.toLowerCase().includes(term))
      .map(p => Products.card(p, images.get(p.id), 'add', !Products.canSell(p))).join('') || '<span class="empty">No products found.</span>';
  }

  /* Prices always come from the database, never from the saved cart */
  const lines = () => Object.entries(POS.cart).filter(([id]) => byId.has(id)).map(([id, qty]) => ({p:byId.get(id), qty}));
  const problem = ({p, qty}) => !Products.canSell(p) ? 'Not available' : p.stock !== null && qty > Products.free(p) ? `Only ${Products.free(p)} left` : short().get(p.id) || '';
  const total = items => items.reduce((sum, x) => sum + (x.p.price || 0) * x.qty, 0);

  function drawCart() {
    const items = lines();
    /* Phone shortcut to the order below the product list */
    const bar = $q('.orderbar'), count = items.reduce((n, x) => n + x.qty, 0);
    bar.hidden = !count;
    bar.innerHTML = `<span>View order (${count})</span><strong>${peso(total(items))}</strong>`;
    /* Said aloud by screen readers whenever the order changes */
    $q("[data-live]").textContent = count ? `Order: ${count} ${count === 1 ? "item" : "items"}, total ${peso(total(items))}` : "Order is empty";
    $q('[data-cart]').innerHTML = !items.length ? '<span class="empty">Your order is empty.<br><span class="muted">Tap a product to add it.</span></span>' :
      items.map(x => `<div class="line"><span class="grow">${esc(x.p.name)}<br><span class="muted">${peso((x.p.price || 0) * x.qty)}</span>
        <span class="bad">${problem(x)}</span></span>
        <button data-act="less" data-id="${esc(x.p.id)}" aria-label="Less">${icon('minus')}</button><b>${x.qty}</b>
        <button data-act="more" data-id="${esc(x.p.id)}" aria-label="More">${icon('plus')}</button>
        <button data-act="remove" data-id="${esc(x.p.id)}" aria-label="Remove">${icon('trash')}</button></div>`).join('') +
      `<div class="row" style="margin-top:10px">${['dine-in','takeout'].map(t =>
        `<button data-act="type" data-id="${t}" class="${POS.orderType === t ? 'on' : ''}">${t === 'dine-in' ? 'Dine-in' : 'Takeout'}</button>`).join('')}</div>
      <div class="row between" style="margin-top:10px"><span>Subtotal</span><span>${peso(total(items))}</span></div>
      <div class="row between"><strong>Total</strong><strong>${peso(total(items))}</strong></div>
      <button class="primary" data-act="pay" style="width:100%;margin-top:10px" ${items.some(problem) ? 'disabled' : ''}>Pay</button>`;
  }

  function change(id, delta) {
    const p = byId.get(id), qty = (POS.cart[id] || 0) + delta;
    if (delta > 0 && p.stock !== null && qty > Products.free(p)) return toast('Not enough stock.');
    if (delta > 0) { const message = short({...POS.cart, [id]:qty}).get(id); if (message) return toast(message); }
    if (qty > 0) POS.cart[id] = qty; else delete POS.cart[id];
    POS.save();
    drawCart();
  }

  $q('input[type=search]').oninput = e => { POS.search = e.target.value; drawGrid(); };
  actions(root, {
    showOrder: () => $q('[data-order]').scrollIntoView({behavior:'smooth', block:'center'}),
    category: ({id}) => { POS.category = id; drawGrid(); },
    add: ({id}) => change(id, 1),
    more: ({id}) => change(id, 1),
    less: ({id}) => change(id, -1),
    remove: ({id}) => { delete POS.cart[id]; POS.save(); drawCart(); },
    type: ({id}) => { POS.orderType = id; POS.save(); drawCart(); },
    pay: () => {
      const items = lines();
      if (!items.length || items.some(problem)) return;
      /* Names and prices are copied, so later edits never change history */
      return Payments.checkout({orderType:POS.orderType, total:total(items),
        items:items.map(({p, qty}) => ({productId:p.id, name:p.name, price:p.price, qty}))},
        async sale => {
          POS.clear();
          await App.render();
          Receipts.show(sale.id);
        });
    }
  });
  drawGrid();
  drawCart();
};
