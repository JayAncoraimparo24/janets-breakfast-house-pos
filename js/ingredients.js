'use strict';
/* Ingredients and recipes. A recipe says what one serving of a product uses.
   Nothing here changes stock: taking ingredients out when a product is sold comes in a later phase. */
const Ingredients = {
  UNITS: ['kg','g','L','mL','pc'],
  SUGGESTED: ['Rice','Eggs','Cooking oil','Hotdog','Longganisa','Ham','Maling','Chicken fillet','Tinapa'],
  MAX: 1e6,

  /* "Cooking  Oil " and "cooking oil" are the same ingredient */
  nameKey: name => String(name).trim().replace(/\s+/g, ' ').toLowerCase(),

  /* A quantity with at most 3 decimals, such as 0.125 kg */
  isAmount: v => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= Ingredients.MAX && Math.round(v * 1000) / 1000 === v,

  /* Returns what is wrong with a record, or '' when it is fine. Used when saving and when restoring a backup. */
  problem(i) {
    if (!i || typeof i.id !== 'string' || !i.id) return 'Ingredient has no id.';
    if (typeof i.name !== 'string' || !i.name.trim()) return 'Name is required.';
    if (i.name.length > 60) return 'Name is too long (60 characters at most).';
    if (i.nameKey !== Ingredients.nameKey(i.name)) return 'Ingredient name does not match its key.';
    if (!Ingredients.UNITS.includes(i.unit)) return 'Choose a unit.';
    if (!Ingredients.isAmount(i.stock)) return 'Stock must be 0 or more, with up to 3 decimals.';
    if (i.minStock !== null && !Ingredients.isAmount(i.minStock)) return 'Minimum stock must be 0 or more, with up to 3 decimals.';
    if (i.cost !== null && !(Number.isInteger(i.cost) && i.cost >= 0 && i.cost <= 1e9)) return 'Cost must be an amount in pesos, 0 or more.';
    if (typeof i.archived !== 'boolean') return 'Archived must be yes or no.';
    /* Stock held for pending payments (missing on older records means none) */
    if (i.reserved !== undefined && !(Ingredients.isAmount(i.reserved) && i.reserved <= i.stock)) return 'Held stock must be between 0 and the stock.';
    return '';
  },

  /* Clean record from form values. The stock of an existing ingredient is never taken from the form. */
  build(input, existing) {
    const name = String(input.name ?? '').trim().replace(/\s+/g, ' ');
    const record = {id:existing?.id || newId('ing'), name, nameKey:Ingredients.nameKey(name), unit:input.unit,
      stock:existing ? existing.stock : input.stock, minStock:input.minStock ?? null, cost:input.cost ?? null,
      reserved:existing?.reserved || 0, /* held stock is changed only by sales, never by this form */
      archived:!!input.archived, updatedAt:new Date().toISOString()};
    const error = Ingredients.problem(record);
    if (error) throw new Error(error);
    return record;
  },

  /* input: {id?, name, unit, stock (new only), minStock, cost (centavos per unit), archived} */
  async save(input) {
    Auth.requireAdmin();
    return DB.tx(['ingredients','recipes','activity','ingredientLogs'], async s => {
      const existing = input.id ? await DB.req(s('ingredients').get(input.id)) : null;
      if (input.id && !existing) throw new Error('This ingredient no longer exists.');
      const record = Ingredients.build(input, existing);
      const sameName = await DB.req(s('ingredients').index('nameKey').get(record.nameKey));
      if (sameName && sameName.id !== record.id) throw new Error('That ingredient already exists.');
      /* Recipes are written in the ingredient's unit, so the unit cannot change underneath them */
      if (existing && existing.unit !== record.unit && await DB.req(s('recipes').index('ingredientIds').count(record.id)) > 0)
        throw new Error('This ingredient is used in a recipe, so its unit cannot be changed.');
      s('ingredients').put(record);
      /* A new ingredient with starting stock gets its first stock record */
      if (!existing && record.stock > 0) s('ingredientLogs').add(IngredientStock.log(record, 'initial', 0, record.stock, record.stock, {reason:'Starting stock'}));
      Activity.add(s, existing ? 'Ingredient edited' : 'Ingredient added',
        existing ? `${record.name}${record.archived !== existing.archived ? (record.archived ? ', archived' : ', restored from archive') : ''}`
          : `${record.name}, starting stock ${record.stock} ${record.unit}`);
      return record;
    });
  }
};

const Recipes = {
  /* Returns what is wrong with a recipe, or ''. ingredients is a Map of id to ingredient. */
  problem(recipe, ingredients) {
    if (!recipe || typeof recipe.productId !== 'string' || !recipe.productId) return 'Recipe has no product.';
    if (!Array.isArray(recipe.lines) || !recipe.lines.length) return 'Recipe has no ingredients.';
    const used = new Set();
    for (const line of recipe.lines) {
      const ingredient = line && ingredients.get(line.ingredientId);
      if (!ingredient) return 'Recipe uses an ingredient that does not exist.';
      if (used.has(ingredient.id)) return `${ingredient.name} is listed twice.`;
      used.add(ingredient.id);
      if (!Ingredients.isAmount(line.qty) || line.qty <= 0) return `The amount of ${ingredient.name} is not valid.`;
      if (line.unit !== ingredient.unit) return `${ingredient.name} is measured in ${ingredient.unit}, not ${line.unit}.`;
    }
    if (!Array.isArray(recipe.ingredientIds) || recipe.ingredientIds.length !== used.size || !recipe.ingredientIds.every(x => used.has(x)))
      return 'Recipe ingredient list does not match its lines.';
    return '';
  },

  /* lines: [{ingredientId, qty}]. The unit always comes from the ingredient, so the two can never disagree. */
  async save(productId, lines) {
    Auth.requireAdmin();
    return DB.tx(['products','ingredients','recipes','activity'], async s => {
      const product = await DB.req(s('products').get(productId));
      if (!product) throw new Error('This product no longer exists.');
      if (!Array.isArray(lines) || !lines.length) throw new Error('Add at least one ingredient, or remove the recipe.');
      const existing = await DB.req(s('recipes').get(productId));
      const before = new Set((existing?.lines || []).map(l => l.ingredientId));
      const seen = new Set(), clean = [];
      for (const line of lines) {
        const ingredient = await DB.req(s('ingredients').get(line.ingredientId));
        if (!ingredient) throw new Error('An ingredient in this recipe does not exist.');
        /* An archived ingredient may stay in a recipe that already had it, but cannot be added */
        if (ingredient.archived && !before.has(ingredient.id)) throw new Error(`${ingredient.name} is archived.`);
        if (seen.has(ingredient.id)) throw new Error(`${ingredient.name} is listed twice.`);
        if (!Ingredients.isAmount(line.qty) || line.qty <= 0) throw new Error(`Enter the amount of ${ingredient.name} (more than 0, up to 3 decimals).`);
        seen.add(ingredient.id);
        clean.push({ingredientId:ingredient.id, qty:line.qty, unit:ingredient.unit});
      }
      const recipe = {productId, lines:clean, ingredientIds:[...seen], updatedAt:new Date().toISOString(), updatedBy:App.user.name};
      s('recipes').put(recipe);
      Activity.add(s, existing ? 'Recipe edited' : 'Recipe added', `${product.name}: ${clean.length} ingredient(s)`);
      return recipe;
    });
  },

  /* Removing a recipe returns the product to "no recipe". The product itself is not touched. */
  async remove(productId) {
    Auth.requireAdmin();
    await DB.tx(['products','recipes','activity'], async s => {
      if (!(await DB.req(s('recipes').get(productId)))) throw new Error('This product has no recipe.');
      const product = await DB.req(s('products').get(productId));
      s('recipes').delete(productId);
      Activity.add(s, 'Recipe removed', product?.name || productId);
    });
  }
};

Views.ingredients = async function (root) {
  Auth.requireAdmin();
  const [ingredients, products, recipes, logs] = await Promise.all([DB.all('ingredients'), Products.list(), DB.all('recipes'), DB.all('ingredientLogs')]);
  ingredients.sort((a, b) => a.name.localeCompare(b.name));
  const recipeOf = new Map(recipes.map(r => [r.productId, r]));
  const byId = new Map(ingredients.map(i => [i.id, i]));
  const statusClass = {ok:'muted', low:'warn', out:'bad'};
  const statusText = i => `<span class="${statusClass[IngredientStock.status(i)]}">${IngredientStock.STATUS_LABELS[IngredientStock.status(i)]}</span>`;
  const stockText = i => `${i.stock} ${esc(i.unit)}${i.reserved ? ` (${i.reserved} held)` : ''}`;
  const alerts = IngredientStock.alerts(ingredients);
  /* Cost of one serving, or a note that some ingredient has no cost yet */
  const costText = recipe => { const c = Costing.recipe(recipe, byId); return c.complete ? peso(c.total) + ' per serving' : (c.total ? peso(c.total) + '+ · ' : '') + 'cost incomplete'; };

  root.innerHTML = `<div class="row between"><h2>Ingredients</h2><button class="primary" data-act="add">${icon('plus')}Add ingredient</button></div>
    <h3>Alerts</h3><div class="panel">${alerts.map(i => `<div class="line"><span class="grow">${esc(i.name)}</span>
      <span>${statusText(i)} · ${IngredientStock.free(i)} ${esc(i.unit)} free</span></div>`).join('') || '<span class="muted">No low or out-of-stock ingredients.</span>'}</div>
    <h3>Stock (tap to manage)</h3>
    <div class="panel">${ingredients.map(i => `<button class="line" data-act="manage" data-id="${esc(i.id)}"><span class="grow">${esc(i.name)}${i.archived ? ' · archived' : ''}
      <br><span class="muted">${i.cost === null ? 'Cost not set' : peso(i.cost) + ' per ' + esc(i.unit)}${i.minStock === null ? '' : ' · minimum ' + i.minStock + ' ' + esc(i.unit)}</span></span>
      <span>${stockText(i)}<br>${statusText(i)}</span></button>`).join('') || '<span class="muted">No ingredients yet.</span>'}</div>
    <h3>Recipes</h3><p class="muted">What one serving of a product uses. Products without a recipe work as before. When a product with a recipe is sold, its ingredients are taken out of stock.</p>
    <div class="panel">${products.map(p => `<button class="line" data-act="recipe" data-id="${esc(p.id)}"><span class="grow">${esc(p.name)}</span>
      <span class="muted">${recipeOf.has(p.id) ? recipeOf.get(p.id).lines.length + ' ingredient(s) · ' + costText(recipeOf.get(p.id)) : 'No recipe'}</span></button>`).join('')}</div>`;

  /* Blank means "not set"; anything else must be a number */
  const optionalNumber = (text, label) => {
    if (text.trim() === '') return null;
    if (!Number.isFinite(Number(text))) throw new Error(`Check ${label}.`);
    return Number(text);
  };
  const ingredientForm = ingredient => modal(ingredient ? 'Edit ingredient' : 'Add ingredient',
    field('Name', 'name', ingredient?.name || '', 'maxlength="60" list="ingredient-names"') +
    `<datalist id="ingredient-names">${Ingredients.SUGGESTED.map(n => `<option value="${esc(n)}">`).join('')}</datalist>` +
    choices('Unit', 'unit', Ingredients.UNITS, ingredient?.unit || 'pc') +
    (ingredient ? `<span class="muted">In stock: ${ingredient.stock} ${esc(ingredient.unit)}. Change stock with Stock in, Stock out or Adjust.</span>`
      : field('Starting stock', 'stock', '0', 'type="number" step="any" min="0" inputmode="decimal"')) +
    field('Minimum stock (optional)', 'minStock', ingredient?.minStock ?? '', 'type="number" step="any" min="0" inputmode="decimal"') +
    field('Cost per unit (₱, optional)', 'cost', ingredient && ingredient.cost !== null ? (ingredient.cost / 100).toFixed(2) : '', 'type="number" step="0.01" min="0" inputmode="decimal"') +
    (ingredient ? `<label class="check"><input type="checkbox" name="archived" ${ingredient.archived ? 'checked' : ''}>Archive (hide from new recipes)</label>` : ''),
    {onSubmit: async f => {
      const d = new FormData(f);
      await Ingredients.save({id:ingredient?.id, name:d.get('name'), unit:d.get('unit'),
        stock:ingredient ? undefined : optionalNumber(d.get('stock'), 'the starting stock') ?? 0,
        minStock:optionalNumber(d.get('minStock'), 'the minimum stock'),
        cost:d.get('cost').trim() === '' ? null : toCentavos(d.get('cost')), archived:d.has('archived')});
      App.render();
    }});

  /* Stock in, stock out or adjust. The unit can be any unit of the same kind, such as g for an ingredient kept in kg. */
  const stockForm = (ingredient, type) => {
    const titles = {in:'Stock in', out:'Stock out', adjust:'Adjust stock'};
    modal(`${titles[type]}: ${ingredient.name}`,
      `<span class="muted">In stock: ${stockText(ingredient)}</span>` +
      field(type === 'adjust' ? 'Counted stock' : 'Quantity', 'qty', '', 'type="number" step="any" min="0" inputmode="decimal"') +
      choices('Unit', 'unit', Units.compatibleWith(ingredient.unit), ingredient.unit) +
      field(type === 'in' ? 'Note (optional)' : 'Reason', 'reason', '', 'maxlength="100"'),
      {submit:titles[type], onSubmit: async f => {
        const d = new FormData(f);
        if (d.get('qty').trim() === '') throw new Error('Enter the quantity.');
        await IngredientStock.move({ingredientId:ingredient.id, type, qty:Number(d.get('qty')), unit:d.get('unit'), reason:d.get('reason')});
        toast('Stock saved.');
        App.render();
      }});
  };

  /* One ingredient: its stock, the three stock actions, and its recent history */
  const manage = ingredient => {
    const own = logs.filter(l => l.ingredientId === ingredient.id).sort((a, b) => b.date.localeCompare(a.date)).slice(0, 30);
    const form = modal(ingredient.name,
      `<div class="row between"><span>${stockText(ingredient)}</span>${statusText(ingredient)}</div>
      <span class="muted">${IngredientStock.free(ingredient)} ${esc(ingredient.unit)} free${ingredient.minStock === null ? '' : ' · minimum ' + ingredient.minStock}</span>
      <div class="row"><button type="button" data-do="in">Stock in</button><button type="button" data-do="out">Stock out</button>
      <button type="button" data-do="adjust">Adjust</button><button type="button" data-do="edit">Edit details</button></div>
      <strong>History</strong><div class="panel">${own.map(l => `<div class="line"><span class="grow">${esc(IngredientStock.LABELS[l.type])}
        <br><span class="muted">${esc(when(l.date))} · ${esc(l.user)}${l.number ? ' · ' + esc(l.number) : ''}${l.reason ? ' · ' + esc(l.reason) : ''}</span></span>
        <span class="muted">${esc(l.qty)} ${esc(l.unit)}<br>${esc(l.before)} → ${esc(l.after)}</span></div>`).join('') || '<span class="muted">No records yet.</span>'}</div>`);
    form.querySelectorAll('[data-do]').forEach(button => button.onclick = () => button.dataset.do === 'edit' ? ingredientForm(ingredient) : stockForm(ingredient, button.dataset.do));
  };

  const recipeForm = product => {
    const current = recipeOf.get(product.id), inRecipe = new Map((current?.lines || []).map(l => [l.ingredientId, l.qty]));
    const usable = ingredients.filter(i => !i.archived || inRecipe.has(i.id));
    if (!usable.length) return toast('Add ingredients first.');
    /* Cost of each ingredient in one serving, and a warning for ingredients without a cost */
    const breakdown = () => {
      if (!current) return '';
      const c = Costing.recipe(current, byId);
      return `<strong>Cost per serving: ${peso(c.total)}${c.complete ? '' : ' (incomplete)'}</strong>` +
        c.lines.map(l => `<div class="line"><span class="grow">${esc(l.name)}</span><span class="muted">${l.qty} ${esc(l.unit)} · ${l.cost === null ? 'no cost' : peso(l.cost)}</span></div>`).join('') +
        (c.missing.length ? `<span class="warn">No cost set for: ${c.missing.map(esc).join(', ')}. The total is missing these.</span>` : '') +
        (c.invalid.length ? `<span class="bad">Cannot calculate: ${c.invalid.map(esc).join(', ')}.</span>` : '');
    };
    modal(`Recipe: ${product.name}`,
      breakdown() +
      usable.map(i => field(`${i.name} (${i.unit}) per serving`, 'q_' + i.id, inRecipe.get(i.id) ?? '', 'type="number" step="any" min="0" inputmode="decimal"')).join('') +
      '<span class="muted">Leave an ingredient blank if it is not used. Leave all blank to remove the recipe.</span>',
      {onSubmit: async f => {
        const d = new FormData(f), lines = [];
        for (const i of usable) {
          const qty = optionalNumber(d.get('q_' + i.id), `the amount of ${i.name}`);
          if (qty !== null) lines.push({ingredientId:i.id, qty});
        }
        if (lines.length) await Recipes.save(product.id, lines);
        else await Recipes.remove(product.id);
        App.render();
      }});
  };

  actions(root, {
    add: () => ingredientForm(null),
    manage: ({id}) => manage(byId.get(id)),
    recipe: ({id}) => recipeForm(products.find(p => p.id === id))
  });
};
