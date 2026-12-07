'use strict';
/* Daily cash closing: what the drawer should hold against what was counted.
   Every figure is computed from the saved sales, refunds and expenses of that day. */
const Closing = {
  /* Pure calculation, so it can be checked on its own. All amounts are centavos. */
  figures(date, {sales, refunds, expenses}) {
    const sum = list => list.reduce((total, x) => total + x, 0);
    const paid = sales.filter(s => s.status === 'paid' && dayKey(s.paidAt) === date);
    const refunded = refunds.filter(r => dayKey(r.date) === date);
    const nonCash = Object.fromEntries(Payments.METHODS.filter(m => m !== 'Cash')
      .map(m => [m, sum(paid.filter(s => s.method === m).map(s => s.total))]));
    return {
      cashSales: sum(paid.filter(s => s.method === 'Cash').map(s => s.total)),
      nonCash, nonCashTotal: sum(Object.values(nonCash)),
      cashRefunds: sum(refunded.filter(r => r.method === 'Cash').map(r => r.amount)),
      nonCashRefunds: sum(refunded.filter(r => r.method !== 'Cash').map(r => r.amount)),
      cashExpenses: sum(expenses.filter(e => e.date === date && (e.source || 'Cash') === 'Cash').map(e => e.amount))
    };
  },
  expected: (startingCash, f) => startingCash + f.cashSales - f.cashRefunds - f.cashExpenses,

  /* Reads and saves in one transaction, so the saved figures match the database at that moment.
     Closing a day again replaces the earlier closing, which only the Admin may do. */
  async close({date, startingCash, actualCash, notes}) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('Choose a valid date.');
    if (!Number.isInteger(startingCash) || startingCash < 0 || !Number.isInteger(actualCash) || actualCash < 0) throw new Error('Enter the cash amounts.');
    return DB.tx(['sales','refunds','expenses','closings','activity'], async s => {
      const [sales, refunds, expenses, earlier] = await Promise.all(['sales','refunds','expenses'].map(name => DB.req(s(name).getAll()))
        .concat(DB.req(s('closings').get(date))));
      if (earlier) Auth.requireAdmin();
      const figures = Closing.figures(date, {sales, refunds, expenses});
      const expected = Closing.expected(startingCash, figures);
      const record = {date, startingCash, ...figures, expected, actual:actualCash, variance:actualCash - expected,
        notes:(notes || '').trim(), closedBy:App.user.name, userId:App.user.id, closedAt:new Date().toISOString()};
      s('closings').put(record);
      Activity.add(s, earlier ? 'Cash closing replaced' : 'Cash closing', `${date}: expected ${peso(expected)}, counted ${peso(actualCash)}, difference ${peso(record.variance)}`);
      return record;
    });
  },

  describe: variance => variance === 0 ? 'Balanced' : variance > 0 ? `Over ${peso(variance)}` : `Short ${peso(-variance)}`
};

Views.closing = async function (root) {
  const [sales, refunds, expenses, closings] = await Promise.all(['sales','refunds','expenses','closings'].map(name => DB.all(name)));
  const history = closings.sort((a, b) => b.date.localeCompare(a.date));
  let date = dayKey();

  const draw = () => {
    const f = Closing.figures(date, {sales, refunds, expenses});
    const done = history.find(c => c.date === date);
    /* The drawer starts with what was counted at the last closing */
    const lastCounted = history.find(c => c.date < date)?.actual ?? 0;
    root.querySelector('[data-out]').innerHTML = `<div class="panel stack">
      ${[['Cash sales', f.cashSales], ...Object.entries(f.nonCash).map(([m, v]) => [m + ' payments', v]),
        ['Cash refunds', -f.cashRefunds], ['Cash expenses', -f.cashExpenses]].map(([label, value]) =>
        `<div class="row between"><span>${esc(label)}</span><strong>${value < 0 ? '−' : ''}${peso(Math.abs(value))}</strong></div>`).join('')}
      <span class="muted">Non-cash payments stay out of the drawer. Cash expenses are the ones marked "Paid from: Cash".</span></div>
      ${done ? `<div class="panel"><strong>Closed by ${esc(done.closedBy)} · ${esc(when(done.closedAt))}</strong>
        <div class="row between"><span>Starting cash</span><span>${peso(done.startingCash)}</span></div>
        <div class="row between"><span>Expected cash</span><span>${peso(done.expected)}</span></div>
        <div class="row between"><span>Counted cash</span><span>${peso(done.actual)}</span></div>
        <div class="row between"><strong>${esc(Closing.describe(done.variance))}</strong></div>
        ${done.notes ? `<span class="muted">${esc(done.notes)}</span>` : ''}</div>` : ''}
      <button class="primary" data-act="close" ${done && !Auth.isAdmin() ? 'disabled' : ''}>${done ? 'Close again (Admin)' : 'Close the day'}</button>`;
    root.querySelector('[data-act=close]').onclick = () => modal(`Cash closing · ${date}`,
      field('Starting cash in the drawer (₱)', 'start', (done ? done.startingCash : lastCounted) / 100 + '', 'type="number" step="0.01" min="0" inputmode="decimal"') +
      field('Counted cash now (₱)', 'actual', '', 'type="number" step="0.01" min="0" inputmode="decimal"') +
      field('Notes (optional)', 'notes', done?.notes || '', 'maxlength="200"') + '<div class="strong" data-result></div>',
      {submit:'Save closing', onOpen: form => {
        const show = () => {
          const out = form.querySelector('[data-result]');
          if (form.elements.actual.value === '') return out.textContent = '';
          try {
            const expected = Closing.expected(toCentavos(form.elements.start.value), f);
            out.textContent = `Expected ${peso(expected)} · ${Closing.describe(toCentavos(form.elements.actual.value) - expected)}`;
          } catch { out.textContent = ''; }
        };
        form.elements.start.oninput = form.elements.actual.oninput = show;
      }, onSubmit: async form => {
        await Closing.close({date, startingCash:toCentavos(form.elements.start.value), actualCash:toCentavos(form.elements.actual.value), notes:form.elements.notes.value});
        toast('Closing saved.');
        App.render();
      }});
  };

  root.innerHTML = `<h2>Cash closing</h2><label>Date<input type="date" value="${date}" max="${date}"></label>
    <div data-out style="margin-top:12px"></div>
    <h3>Past closings</h3><div class="panel">${history.slice(0, 60).map(c => `<div class="line"><span class="grow">${esc(c.date)}
      <br><span class="muted">Expected ${peso(c.expected)} · counted ${peso(c.actual)} · ${esc(c.closedBy)}${c.notes ? ' · ' + esc(c.notes) : ''}</span></span>
      <span class="${c.variance < 0 ? 'bad' : c.variance > 0 ? 'warn' : 'muted'}">${esc(Closing.describe(c.variance))}</span></div>`).join('')
      || '<span class="muted">No closings yet.</span>'}</div>`;
  root.querySelector('input[type=date]').onchange = e => { date = e.target.value || dayKey(); draw(); };
  draw();
};
