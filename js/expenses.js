'use strict';
const EXPENSE_CATEGORIES = ['Rice','Eggs','Cooking oil','Food supplies','Packaging materials','Other'];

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
      field('Date', 'date', expense?.date || today, 'type="date"') + field('Note (optional)', 'note', expense?.note || '', 'maxlength="100"') +
      (expense ? '<button type="button" class="danger" data-delete>Delete expense</button>' : ''),
      {onSubmit: async f => {
        Auth.requireAdmin();
        const d = new FormData(f), amount = toCentavos(d.get('amount'));
        if (!amount) throw new Error('Amount must be more than zero.');
        if (!/^\d{4}-\d{2}-\d{2}$/.test(d.get('date'))) throw new Error('Enter a valid date.');
        if (amount > 100000000) throw new Error('That amount looks too large. Check it.');
        await DB.put('expenses', {id:expense?.id || newId('e'), category:d.get('category'), amount, date:d.get('date'),
          note:d.get('note').trim(), userId:App.user.id, user:App.user.name});
        App.render();
      }});
    const del = form.querySelector('[data-delete]');
    if (del) del.onclick = async () => {
      if (!confirm('Delete this expense permanently?')) return;
      await DB.remove('expenses', expense.id);
      $('dlg').close();
      App.render();
    };
  }
  actions(root, {add: () => open(), edit: ({id}) => open(expenses.find(e => e.id === id))});
};
