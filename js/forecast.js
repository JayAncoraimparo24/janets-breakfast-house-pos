'use strict';
/* Sales forecast: a straight line fitted to daily net sales (paid sales minus refunds, counted like Reports).
   It only reads data; nothing is saved, so it cannot affect sales, stock, backups or sync. */
const Forecast = {
  MIN_DAYS: 14,
  MIN_SELLING_DAYS: 7,
  WINDOW: 60,

  addDays(key, n) {
    const date = new Date(key + 'T12:00:00');
    date.setDate(date.getDate() + n);
    return dayKey(date);
  },

  /* One entry per day from the first day with money up to lastKey. Days without sales count as 0. */
  daily(sales, refunds, lastKey) {
    const byDay = new Map();
    const add = (key, amount) => byDay.set(key, (byDay.get(key) || 0) + amount);
    sales.filter(s => s.status === 'paid').forEach(s => add(dayKey(s.paidAt), s.total));
    refunds.forEach(r => add(dayKey(r.date), -r.amount));
    const keys = [...byDay.keys()].filter(k => k <= lastKey).sort();
    if (!keys.length) return [];
    const days = [];
    for (let key = keys[0]; key <= lastKey; key = Forecast.addDays(key, 1)) days.push({date:key, net:byDay.get(key) || 0});
    return days;
  },

  /* Least squares line y = intercept + slope * x, where x is the position in the list. r2 is how well the line fits (0 to 1). */
  fit(values) {
    const n = values.length;
    if (n < 2) return null;
    const mx = (n - 1) / 2, my = values.reduce((t, v) => t + v, 0) / n;
    let sxx = 0, sxy = 0, syy = 0;
    values.forEach((v, x) => { sxx += (x - mx) ** 2; sxy += (x - mx) * (v - my); syy += (v - my) ** 2; });
    const slope = sxy / sxx;
    return {slope, intercept:my - slope * mx, r2:syy === 0 ? 1 : (sxy * sxy) / (sxx * syy)};
  },

  /* Forecast for today and the next days, using finished days only. Returns {ready:false, ...} when there is too little history. */
  predict(sales, refunds, today, horizon = 7) {
    const series = Forecast.daily(sales, refunds, Forecast.addDays(today, -1));
    const selling = series.filter(d => d.net > 0).length;
    if (series.length < Forecast.MIN_DAYS || selling < Forecast.MIN_SELLING_DAYS) return {ready:false, days:series.length, selling};
    const window = series.slice(-Forecast.WINDOW), line = Forecast.fit(window.map(d => d.net));
    const forecast = Array.from({length:horizon}, (_, i) => ({
      date:Forecast.addDays(today, i), net:Math.max(0, Math.round(line.intercept + line.slope * (window.length + i)))}));
    const total = forecast.reduce((t, d) => t + d.net, 0);
    return {ready:true, days:window.length, selling, slope:Math.round(line.slope), r2:line.r2, forecast, total, average:Math.round(total / horizon)};
  },

  trustOf: r2 => r2 >= 0.5 ? 'The trend is fairly clear.' : r2 >= 0.2 ? 'The trend is weak. Treat this as a rough guess.' : 'There is no clear trend. Treat this as a rough guess.'
};

Views.insights = async function (root) {
  Auth.requireAdmin();
  const [sales, refunds] = await Promise.all([DB.all('sales'), DB.all('refunds')]);
  const f = Forecast.predict(sales, refunds, dayKey());
  const dayName = key => new Date(key + 'T12:00:00').toLocaleDateString(undefined, {weekday:'short', month:'short', day:'numeric'});
  root.innerHTML = `<h2>Sales forecast</h2>` + (f.ready
    ? `<div class="stats">${Reports.stat('Expected, next 7 days', peso(f.total))}${Reports.stat('Average per day', peso(f.average))}
        ${Reports.stat('Trend per day', (f.slope < 0 ? '-' : '+') + peso(Math.abs(f.slope)))}${Reports.stat('Based on', f.days + ' days')}</div>
      <p class="muted">${esc(Forecast.trustOf(f.r2))}</p>
      <div class="panel">${f.forecast.map(d => `<div class="line"><span class="grow">${esc(dayName(d.date))}</span><span>${peso(d.net)}</span></div>`).join('')}</div>`
    : `<div class="panel">Not enough sales yet. The forecast needs at least ${Forecast.MIN_DAYS} days of history with sales on ${Forecast.MIN_SELLING_DAYS} of them.
        So far: ${f.days} days, ${f.selling} with sales.</div>`)
    + `<p class="muted">An estimate from past sales, not a promise. It does not know about holidays, weather or promos. Cancelled sales are not counted and refunds are taken off.</p>`;
};
