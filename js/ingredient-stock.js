'use strict';
/* Ingredient stock. Two kinds of change happen here:
   1. By hand, by the Admin: stock in, stock out and adjustments.
   2. By sales: ingredients of a product with a recipe are held while a payment is pending,
      taken when the sale is paid, and given back when it is cancelled or refunded.
   Every change is written to ingredientLogs, so any number can be traced back. */
const IngredientStock = {
  LABELS: {initial:'Starting stock', in:'Stock in', out:'Stock out', adjust:'Adjustment', sale:'Used in sale', cancel:'Returned: sale cancelled',
    refund:'Returned: refund', reserve:'Held for pending payment', release:'Hold released'},
  STATUS_LABELS: {ok:'Sufficient', low:'Low', out:'Out of stock'},
  /* Which way each kind of change moves the stock (adjust can go either way, a hold never moves it) */
  ADDS: ['initial','in','cancel','refund'], TAKES: ['out','sale'],

  /* Stock that can still be promised: what is on the shelf minus what is held for pending payments */
  free: i => Units.round3(i.stock - (i.reserved || 0)),

  /* Out when nothing is free, low at or under the minimum, otherwise sufficient */
  status(i) {
    const free = IngredientStock.free(i);
    if (free <= 0) return 'out';
    return i.minStock !== null && i.minStock !== undefined && free <= i.minStock ? 'low' : 'ok';
  },
  alerts: list => list.filter(i => !i.archived && IngredientStock.status(i) !== 'ok'),

  log(i, type, before, after, qty, {reason = '', entered = null, saleId = '', number = ''} = {}) {
    return {id:newId('ilog'), date:new Date().toISOString(), ingredientId:i.id, name:i.name, unit:i.unit, type, qty, before, after,
      enteredQty:entered ? entered.qty : qty, enteredUnit:entered ? entered.unit : i.unit, reason, saleId, number,
      userId:App.user ? App.user.id : '', user:App.user ? App.user.name : 'System'};
  },

  /* Returns what is wrong with a log record, or ''. Used when restoring a backup. */
  logProblem(l) {
    const str = v => typeof v === 'string';
    if (!l || !str(l.id) || !l.id || !str(l.ingredientId) || !l.ingredientId) return 'a stock record has no id';
    if (!IngredientStock.LABELS[l.type]) return 'a stock record has an unknown type';
    if (!str(l.date) || Number.isNaN(Date.parse(l.date))) return 'a stock record has no valid date';
    if (!str(l.name) || !Units.INFO[l.unit]) return 'a stock record has no name or unit';
    if (![l.qty, l.before, l.after].every(Ingredients.isAmount)) return 'a stock record has an invalid amount';
    if (![l.reason, l.saleId, l.number, l.userId, l.user].every(str)) return 'a stock record is missing text';
    if (l.enteredQty !== undefined && !(Number.isFinite(l.enteredQty) && Units.INFO[l.enteredUnit])) return 'a stock record has an invalid entered amount';
    const diff = Units.round3(l.after - l.before);
    const fits = IngredientStock.ADDS.includes(l.type) ? diff === l.qty : IngredientStock.TAKES.includes(l.type) ? diff === -l.qty
      : l.type === 'adjust' ? Math.abs(diff) === l.qty : diff === 0;
    return fits ? '' : 'a stock record does not add up';
  },

  /* ---- By hand (Admin) ---- */

  /* type: 'in' | 'out' | 'adjust'. For adjust, qty is the new counted stock. unit may differ from the ingredient's
     (grams for a kg ingredient) and is converted. One transaction: the stock and its log are saved together or not at all. */
  async move({ingredientId, type, qty, unit, reason}) {
    Auth.requireAdmin();
    if (!['in','out','adjust'].includes(type)) throw new Error('Choose stock in, stock out or adjust.');
    reason = (reason || '').trim();
    if (reason.length > 100) throw new Error('The reason is too long (100 characters at most).');
    if (type !== 'in' && !reason) throw new Error('Write the reason.');
    return DB.tx(['ingredients','ingredientLogs','activity'], async s => {
      const i = await DB.req(s('ingredients').get(ingredientId));
      if (!i) throw new Error('This ingredient no longer exists.');
      const given = unit || i.unit;
      const amount = Units.convert(qty, given, i.unit);
      if (!Ingredients.isAmount(amount)) throw new Error(`Quantity must be between 0 and ${Ingredients.MAX}.`);
      if (type !== 'adjust' && amount <= 0) throw new Error('Quantity must be more than zero.');
      const before = i.stock, held = i.reserved || 0;
      let after;
      if (type === 'in') {
        after = Units.round3(before + amount);
        if (after > Ingredients.MAX) throw new Error('That is more stock than can be recorded.');
      } else if (type === 'out') {
        if (amount > IngredientStock.free(i))
          throw new Error(`Not enough ${i.name} (${IngredientStock.free(i)} ${i.unit} free${held ? `, ${held} held for pending payments` : ''}).`);
        after = Units.round3(before - amount);
      } else {
        if (amount < held) throw new Error(`${held} ${i.unit} are held for pending payments. Stock cannot be lower than that.`);
        after = amount;
        if (after === before) return i; /* nothing changed, so nothing is recorded */
      }
      i.stock = after;
      i.updatedAt = new Date().toISOString();
      s('ingredients').put(i);
      const moved = type === 'adjust' ? Units.round3(Math.abs(after - before)) : amount;
      s('ingredientLogs').add(IngredientStock.log(i, type, before, after, moved, {reason, entered:{qty, unit:given}}));
      Activity.add(s, 'Ingredient stock', `${i.name}: ${IngredientStock.LABELS[type].toLowerCase()} ${type === 'adjust' ? '' : qty + ' ' + given + ', '}stock ${before} to ${after} ${i.unit}${reason ? ` (${reason})` : ''}`);
      return i;
    });
  },

  /* ---- Sales. The functions below run inside the sale's own transaction, which must include
     sales, ingredients, ingredientLogs and recipes. ---- */

  /* What an order uses, one entry per product and ingredient. Products without a recipe, or whose recipe
     is not valid, use nothing. The result is saved on the sale, so later recipe edits never change it. */
  async plan(s, items) {
    const use = [];
    for (const item of items) {
      const recipe = await DB.req(s('recipes').get(item.productId));
      if (!recipe) continue;
      const known = new Map();
      for (const line of recipe.lines) {
        const ingredient = await DB.req(s('ingredients').get(line.ingredientId));
        if (ingredient) known.set(ingredient.id, ingredient);
      }
      if (Recipes.problem(recipe, known)) continue;
      for (const line of recipe.lines)
        use.push({productId:item.productId, ingredientId:line.ingredientId, name:known.get(line.ingredientId).name, unit:line.unit,
          perServing:line.qty, qty:Units.round3(line.qty * item.qty)});
    }
    return use;
  },

  /* Several products can use the same ingredient, so amounts are added up per ingredient before checking stock */
  totals(use) {
    const sums = new Map();
    for (const u of use) {
      const t = sums.get(u.ingredientId) || {ingredientId:u.ingredientId, name:u.name, unit:u.unit, qty:0};
      t.qty = Units.round3(t.qty + u.qty);
      sums.set(u.ingredientId, t);
    }
    return [...sums.values()];
  },

  /* Hold ingredients for a payment that is not confirmed yet. The shelf count stays; only the held amount grows. */
  async hold(s, use, number, saleId) {
    for (const t of IngredientStock.totals(use)) {
      const i = await DB.req(s('ingredients').get(t.ingredientId));
      if (!i) throw new Error(`${t.name} no longer exists.`);
      if (IngredientStock.free(i) < t.qty) throw new Error(`Not enough ${i.name} (${IngredientStock.free(i)} ${i.unit} left).`);
      i.reserved = Units.round3((i.reserved || 0) + t.qty);
      s('ingredients').put(i);
      s('ingredientLogs').add(IngredientStock.log(i, 'reserve', i.stock, i.stock, t.qty, {number, saleId}));
    }
  },

  /* Take ingredients for a sale that is already paid */
  async deduct(s, use, number, saleId) {
    for (const t of IngredientStock.totals(use)) {
      const i = await DB.req(s('ingredients').get(t.ingredientId));
      if (!i) throw new Error(`${t.name} no longer exists.`);
      if (IngredientStock.free(i) < t.qty) throw new Error(`Not enough ${i.name} (${IngredientStock.free(i)} ${i.unit} left).`);
      const before = i.stock;
      i.stock = Units.round3(before - t.qty);
      s('ingredients').put(i);
      s('ingredientLogs').add(IngredientStock.log(i, 'sale', before, i.stock, t.qty, {number, saleId}));
    }
  },

  /* Turn a hold into a real deduction (payment confirmed, 'sold') or drop it (payment cancelled, 'released') */
  async settle(s, use, outcome, number, saleId) {
    for (const t of IngredientStock.totals(use)) {
      const i = await DB.req(s('ingredients').get(t.ingredientId));
      if (!i) continue;
      const before = i.stock;
      i.reserved = Units.round3(Math.max(0, (i.reserved || 0) - t.qty));
      if (outcome === 'sold') {
        if (before < t.qty) throw new Error(`Not enough ${i.name} (${before} ${i.unit} left).`);
        i.stock = Units.round3(before - t.qty);
      }
      s('ingredients').put(i);
      s('ingredientLogs').add(IngredientStock.log(i, outcome === 'sold' ? 'sale' : 'release', before, i.stock, t.qty, {number, saleId}));
    }
  },

  /* What comes back when some servings of a product are refunded: the saved amount per serving times the servings */
  returnsFor(use, refundLines) {
    const back = [];
    for (const line of refundLines)
      for (const u of use) if (u.productId === line.productId) back.push({ingredientId:u.ingredientId, name:u.name, unit:u.unit, qty:Units.round3(u.perServing * line.qty)});
    return IngredientStock.totals(back);
  },

  /* Put ingredients back (type 'cancel' or 'refund') */
  async restore(s, returns, type, number, saleId) {
    for (const t of IngredientStock.totals(returns)) {
      const i = await DB.req(s('ingredients').get(t.ingredientId));
      if (!i) continue;
      const before = i.stock;
      i.stock = Units.round3(before + t.qty);
      s('ingredients').put(i);
      s('ingredientLogs').add(IngredientStock.log(i, type, before, i.stock, t.qty, {number, saleId}));
    }
  },

  /* For the POS screen: which products in the cart cannot be made with the ingredients free right now.
     items: [{productId, qty}]. recipes and ingredients are Maps. Returns a Map of productId to a message. */
  shortages(items, recipes, ingredients) {
    const need = new Map(), usedBy = new Map(), problems = new Map();
    for (const item of items) {
      const recipe = recipes.get(item.productId);
      if (!recipe || Recipes.problem(recipe, ingredients)) continue;
      for (const line of recipe.lines) {
        need.set(line.ingredientId, Units.round3((need.get(line.ingredientId) || 0) + line.qty * item.qty));
        usedBy.set(line.ingredientId, [...(usedBy.get(line.ingredientId) || []), item.productId]);
      }
    }
    for (const [id, qty] of need) {
      const i = ingredients.get(id);
      if (IngredientStock.free(i) >= qty) continue;
      for (const productId of usedBy.get(id)) if (!problems.has(productId)) problems.set(productId, `Not enough ${i.name} (${IngredientStock.free(i)} ${i.unit} left)`);
    }
    return problems;
  }
};
