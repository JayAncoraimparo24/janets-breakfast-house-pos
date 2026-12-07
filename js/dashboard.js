'use strict';
Views.dashboard = async function (root) {
  const today = dayKey();
  const [sales, products, day, refunds] = await Promise.all([DB.all('sales'), Products.list(), DB.get('days', today), DB.all('refunds')]);
  const r = Reports.summary(sales, [], [today, today], refunds);
  const open = sales.filter(s => ['pending','preparing','served'].includes(Orders.statusOf(s))).length;
  const recent = [...sales].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 5);
  const pending = sales.filter(s => s.status === 'pending').length;
  const list = items => `<div class="panel">${items.map(p => `<div class="line"><span class="grow">${esc(p.name)}</span>
    <span class="muted">${esc(Products.status(p))}</span></div>`).join('') || '<span class="empty">Nothing to show.</span>'}</div>`;

  const hour = new Date().getHours();
  const greeting = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
  root.innerHTML = `<div class="hello"><h2>${greeting}, ${esc(shortName(App.user.name))}</h2>
    <span class="muted">${esc(new Date().toLocaleDateString('en-PH', {dateStyle:'full'}))}</span></div>
    ${Auth.isAdmin() && Backup.isDue(sales) ? '<div class="panel row between"><span class="warn">Time to back up your records.</span><button data-act="goBackup">Back up</button></div>' : ''}
    <div class="panel row between"><span>Store hours<br><span class="muted">Opened: ${esc(day?.open || '—')} · Closed: ${esc(day?.close || '—')}
      <br>Normal opening 4:00 AM · target closing 12:00 PM</span></span><button data-act="hours">Record</button></div>
    <div class="stats">${Reports.stat('Total sales', peso(r.total))}${Reports.stat('Transactions', r.count)}
      ${Reports.stat('Cash', peso(r.methods.Cash))}${Reports.stat('GCash', peso(r.methods.GCash))}
      ${Reports.stat('GoTyme', peso(r.methods.GoTyme))}${Reports.stat('Other', peso(r.methods.Other))}
      ${r.refunded ? Reports.stat('Refunds', peso(r.refunded)) + Reports.stat('Net sales', peso(r.netSales)) : ''}</div>
    ${open ? `<p class="warn">${open} order(s) not completed yet. Check them in History.</p>` : ''}
    ${pending ? `<p class="warn">${pending} pending payment(s). Check them in History.</p>` : ''}
    <h3>Low stock</h3>${list(products.filter(Products.isLow))}
    <h3>Out of stock</h3>${list(products.filter(Products.isOut))}
    <h3>Best sellers today</h3>${Reports.best(r.best)}
    <h3>Recent transactions</h3><div class="panel">${Receipts.rows(recent)}</div>`;

  actions(root, {
    receipt: ({id}) => Receipts.show(id),
    goBackup: () => App.go('settings'),
    hours: () => {
      const now = `${pad(new Date().getHours())}:${pad(new Date().getMinutes())}`;
      modal('Actual store hours', field('Opening time', 'open', day?.open || now, 'type="time"') +
        field('Closing time (blank if still open)', 'close', day?.close || '', 'type="time"'),
        {onSubmit: async form => {
          const d = new FormData(form);
          await DB.put('days', {date:today, open:d.get('open'), close:d.get('close'), updatedBy:App.user.name});
          App.render();
        }});
    }
  });
};
