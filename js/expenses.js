'use strict';
const EXPENSE_CATEGORIES = ['Rice','Eggs','Cooking oil','Food supplies','Packaging materials','Other'];
/* Cash expenses come out of the cash drawer at closing. Older records have no source and count as cash. */
const EXPENSE_SOURCES = ['Cash','Other'];

Views.expenses = async function (root) {
  Auth.requireAdmin();
  const expenses = (await DB.all('expenses')).sort((a, b) => b.date.localeCompare(a.date));
  const today = dayKey();
  const sum = period => {
    const range = Reports.range(period, today);
    return expenses.filter(e => Reports.inRange(e.date, range)).reduce((t, e) => t + e.amount, 0);
  };
  root.innerHTML = `<div class="row between"><h2>Expenses</h2><button class="primary" data-act="add">${icon('plus')}Add expense</button></div>
    <div class="stats">${Reports.stat('Today', peso(sum('day')))}${Reports.stat('This week', peso(sum('week')))}${Reports.stat('This month', peso(sum('month')))}</div>
    <h3>Records (tap to edit)</h3><div class="panel">${expenses.slice(0, 200).map(e => `<button class="line" data-act="edit" data-id="${esc(e.id)}">
      <span class="grow">${esc(e.category)}${e.note ? ' · ' + esc(e.note) : ''}<br><span class="muted">${esc(e.date)} · ${esc(e.user)}</span></span>
      <strong>${peso(e.amount)}</strong></button>`).join('') || '<span class="muted">No expenses yet.</span>'}</div>`;

  function open(expense) {
    const form = modal(expense ? 'Edit expense' : 'Add expense',
      choices('Category', 'category', EXPENSE_CATEGORIES, expense?.category) +
      field('Amount (₱)', 'amount', expense ? (expense.amount / 100).toFixed(2) : '', 'type="number" step="0.01" min="0" inputmode="decimal"') +
      choices('Paid from', 'source', EXPENSE_SOURCES, expense?.source || 'Cash') +
      field('Date', 'date', expense?.date || today, 'type="date"') + field('Note (optional)', 'note', expense?.note || '', 'maxlength="100"') +
      (expense ? '<button type="button" class="danger" data-delete>Delete expense</button>' : ''),
      {onSubmit: async f => {
        Auth.requireAdmin();
        const d = new FormData(f), amount = toCentavos(d.get('amount'));
        if (!amount) throw new Error('Amount must be more than zero.');
        if (!/^\d{4}-\d{2}-\d{2}$/.test(d.get('date'))) throw new Error('Enter a valid date.');
        if (amount > 100000000) throw new Error('That amount looks too large. Check it.');
        if (!EXPENSE_SOURCES.includes(d.get('source'))) throw new Error('Choose where the money came from.');
        const saved = {id:expense?.id || newId('e'), category:d.get('category'), amount, date:d.get('date'), source:d.get('source'),
          note:d.get('note').trim(), userId:App.user.id, user:App.user.name};
        await DB.tx(['expenses','activity'], s => {
          s('expenses').put(saved);
          Activity.add(s, expense ? 'Expense edited' : 'Expense added',
            `${saved.category} ${peso(saved.amount)} on ${saved.date}${expense ? ` (was ${expense.category} ${peso(expense.amount)} on ${expense.date})` : ''}`);
        });
        App.render();
      }});
    const del = form.querySelector('[data-delete]');
    if (del) del.onclick = async () => {
      if (!confirm('Delete this expense permanently?')) return;
      await DB.tx(['expenses','activity'], s => {
        s('expenses').delete(expense.id);
        Activity.add(s, 'Expense deleted', `${expense.category} ${peso(expense.amount)} on ${expense.date}`);
      });
      $('dlg').close();
      App.render();
    };
  }
  actions(root, {add: () => open(), edit: ({id}) => open(expenses.find(e => e.id === id))});
};
