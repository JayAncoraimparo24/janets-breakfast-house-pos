'use strict';
/* Ingredient and recipe costs. An ingredient's cost is whole centavos per one of its own unit
   (for example 6000 per kg). A missing cost is never treated as zero: it is reported instead. */
const Costing = {
  /* Cost in centavos of qty (in `unit`) of an ingredient, or null when the ingredient has no cost.
     Throws when the unit cannot be compared with the ingredient's unit. */
  line(ingredient, qty, unit) {
    const amount = Units.convert(qty, unit, ingredient.unit);
    return ingredient.cost === null || ingredient.cost === undefined ? null : Math.round(amount * ingredient.cost);
  },

  /* What the ingredient costs per another unit, such as per g for an ingredient priced per kg (centavos, may have decimals) */
  per(ingredient, unit) {
    if (ingredient.cost === null || ingredient.cost === undefined) return null;
    return ingredient.cost * Units.convert(1, unit, ingredient.unit);
  },

  /* Cost of one serving. ingredients is a Map of id to ingredient.
     Returns each line, the total of the lines that have a cost, and what is missing or wrong. */
  recipe(recipe, ingredients) {
    const lines = [], missing = [], invalid = [];
    let total = 0;
    for (const l of recipe.lines) {
      const ingredient = ingredients.get(l.ingredientId);
      const row = {ingredientId:l.ingredientId, name:ingredient ? ingredient.name : '(missing ingredient)', qty:l.qty, unit:l.unit, cost:null};
      if (!ingredient) invalid.push(row.name);
      else {
        try {
          row.cost = Costing.line(ingredient, l.qty, l.unit);
          if (row.cost === null) missing.push(ingredient.name); else total += row.cost;
        } catch { invalid.push(ingredient.name); }
      }
      lines.push(row);
    }
    return {lines, total, missing, invalid, complete:!missing.length && !invalid.length};
  }
};
