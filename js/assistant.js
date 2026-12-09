'use strict';
/* Assistant: answers a fixed set of shop questions from the data on this device. It matches keywords in the
   question (English and Tagalog), reads data only, and keeps nothing, so it cannot change sales, stock or sync. */
const Assistant = {
  INTENTS: [
    {id:'forecast', ask:'Forecast the next 7 days', words:['forecast','predict','tantiya','susunod']},
    {id:'pending', ask:'Which orders are still unpaid?', words:['pending','unpaid','hindi pa bayad','di pa bayad']},
    {id:'stock', ask:'What is low on stock?', words:['stock','kulang','ubos','low']},
    {id:'best', ask:'What are the best sellers this week?', words:['best','top','most','pinakamabenta','popular']},
    {id:'expenses', ask:'How much did we spend this month?', words:['expense','expenses','gastos','gastusin','spend','spent']},
    {id:'profit', ask:'What is our estimated profit this week?', words:['profit','tubo','net income']},
    {id:'sales', ask:'How much did we sell today?', words:['sale','sales','benta','sold','sell','selling','kita','revenue']}
  ],

  /* Whole words only, so "sellers" does not count as "sell" */
  matches(intent, text) {
    const t = String(text).toLowerCase();
    return intent.words.some(w => new RegExp('(^|[^a-z])' + w.replace(/ /g, '\s+') + '([^a-z]|$)').test(t));
  },
  pick: text => Assistant.INTENTS.find(i => Assistant.matches(i, text)) || null,
  pickAll: text => Assistant.INTENTS.filter(i => Assistant.matches(i, text)),

  /* today by default; yesterday, this week and this month when the question says so */
  when(text, today = dayKey()) {
    const t = String(text).toLowerCase();
    if (/yesterday|kahapon/.test(t)) return {period:'day', key:Forecast.addDays(today, -1), label:'yesterday'};
    if (/week|linggo/.test(t)) return {period:'week', key:today, label:'this week'};
    if (/month|buwan/.test(t)) return {period:'month', key:today, label:'this month'};
    return {period:'day', key:today, label:'today'};
  },

  /* Pure: the answer as lines of text, from the data it is given */
  compose(intent, when, data, today = dayKey()) {
    const range = Reports.range(when.period, when.key);
    const r = Reports.summary(data.sales, data.expenses, range, data.refunds);
    switch (intent.id) {
      case 'sales': return [`Sales ${when.label}: ${peso(r.total)} from ${r.count} paid order(s).`, `Refunds: ${peso(r.refunded)}. Net sales: ${peso(r.netSales)}.`];
      case 'expenses': return [`Recorded expenses ${when.label}: ${peso(r.expenses)}.`];
      case 'profit': return [`Estimated net income ${when.label}: ${peso(r.net)}.`, 'That is paid sales minus refunds minus recorded expenses.'];
      case 'best': return r.best.length ? [`Best sellers ${when.label}:`, ...r.best.map(([name, qty], i) => `${i + 1}. ${name}: ${qty} sold`)] : [`No paid sales ${when.label} yet.`];
      case 'stock': {
        const products = data.products.filter(p => !p.archived && (Products.isOut(p) || Products.isLow(p)));
        const ingredients = IngredientStock.alerts(data.ingredients);
        return products.length || ingredients.length
          ? [...products.map(p => `${p.name}: ${Products.status(p)}`), ...ingredients.map(i => `${i.name} (ingredient): ${IngredientStock.STATUS_LABELS[IngredientStock.status(i)]}`)]
          : ['Nothing is low or out of stock.'];
      }
      case 'pending': {
        const open = data.sales.filter(s => s.status === 'pending' && Orders.statusOf(s) !== 'cancelled');
        return open.length ? [`${open.length} unpaid order(s), ${peso(open.reduce((t, s) => t + s.total, 0))} in all:`, ...open.slice(0, 10).map(s => `${Orders.numberOf(s)}: ${peso(s.total)}`)] : ['No unpaid orders.'];
      }
      case 'forecast': {
        const f = Forecast.predict(data.sales, data.refunds, today);
        return f.ready ? [`Expected sales for the next 7 days: ${peso(f.total)}, about ${peso(f.average)} a day.`, Forecast.trustOf(f.r2), 'This is an estimate, not a promise.']
          : [`Not enough sales yet for a forecast. It needs ${Forecast.MIN_DAYS} days of history with sales on ${Forecast.MIN_SELLING_DAYS} of them.`];
      }
    }
    return [];
  },

  async answer(text) {
    Auth.requireAdmin();
    const intents = Assistant.pickAll(text);
    if (!intents.length) return ['I can answer questions about sales, expenses, profit, best sellers, stock, unpaid orders and the forecast. Try one of the buttons.'];
    const [sales, expenses, refunds, products, ingredients] = await Promise.all(['sales', 'expenses', 'refunds', 'products', 'ingredients'].map(name => DB.all(name)));
    const data = {sales, expenses, refunds, products, ingredients}, when = Assistant.when(text);
    return intents.flatMap(intent => Assistant.compose(intent, when, data));
  }
};

Views.assistant = async function (root) {
  Auth.requireAdmin();
  root.innerHTML = `<h2>Assistant</h2><p class="muted">Ask about the shop. Answers come from the data on this device, so it works offline.</p>
    <div class="row" style="margin-bottom:12px">${Assistant.INTENTS.map(i => `<button data-act="ask" data-id="${esc(i.ask)}">${esc(i.ask)}</button>`).join('')}</div>
    <div class="panel stack" data-log role="log" aria-live="polite"><span class="muted">Pick a question or type your own.</span></div>
    <form class="row" data-form><input name="q" aria-label="Your question" placeholder="Type a question" autocomplete="off"><button type="submit">Ask</button></form>`;
  const log = root.querySelector('[data-log]');
  const ask = async text => {
    text = text.trim();
    if (!text) return;
    const reply = await Assistant.answer(text).catch(error => [error.message]);
    log.querySelector('.muted')?.remove();
    log.insertAdjacentHTML('beforeend', `<div><b>${esc(text)}</b>${reply.map(line => `<div>${esc(line)}</div>`).join('')}</div>`);
  };
  actions(root, {ask: ({id}) => ask(id)});
  root.querySelector('[data-form]').onsubmit = async event => { event.preventDefault(); const input = event.target.q; await ask(input.value); input.value = ''; };
};
