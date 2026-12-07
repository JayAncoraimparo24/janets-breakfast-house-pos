'use strict';
/* Unit conversion for ingredients. Only weight (kg, g) and volume (L, mL) can be converted into each other.
   Pieces stay pieces. Anything else is refused instead of guessed. */
const Units = {
  /* kind of measure, and how many of the smallest unit one of this unit holds */
  INFO: {kg:{kind:'weight', size:1000}, g:{kind:'weight', size:1}, L:{kind:'volume', size:1000}, mL:{kind:'volume', size:1}, pc:{kind:'count', size:1}},

  /* Quantities keep up to 3 decimals, so 0.1 + 0.2 never leaves a tiny error behind */
  round3: v => Math.round(v * 1000) / 1000,

  compatible: (a, b) => !!Units.INFO[a] && !!Units.INFO[b] && Units.INFO[a].kind === Units.INFO[b].kind,

  /* Units an ingredient measured in `unit` can be entered in, such as g and kg for kg */
  compatibleWith: unit => Object.keys(Units.INFO).filter(u => Units.compatible(u, unit)),

  /* 250 g to kg gives 0.25. Throws for kg to L, or when the result needs more than 3 decimals. */
  convert(qty, from, to) {
    if (!Units.INFO[from] || !Units.INFO[to]) throw new Error('Unknown unit.');
    if (!Units.compatible(from, to)) throw new Error(`${from} cannot be converted to ${to}.`);
    if (typeof qty !== 'number' || !Number.isFinite(qty)) throw new Error('Enter a valid quantity.');
    const exact = Math.round(qty * Units.INFO[from].size / Units.INFO[to].size * 1e9) / 1e9;
    if (Math.abs(Units.round3(exact) - exact) > 1e-9) throw new Error(`${qty} ${from} is too precise for ${to}. Use up to 3 decimals.`);
    return Units.round3(exact);
  }
};
