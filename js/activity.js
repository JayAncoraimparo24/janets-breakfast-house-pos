'use strict';
/* Record of who changed what: prices, expenses, users, cancelled sales, backups and logins.
   Stock movements have their own history in the `logs` store. */
const Activity = {
  /* Record shape; `user` is the name at the time, so renaming a user never rewrites history */
  entry: (action, detail, user = App.user) => ({id:newId('act'), date:new Date().toISOString(), action, detail:String(detail || ''),
    userId:user?.id || '', user:user?.name || '(not logged in)'}),

  /* Inside a DB.tx that includes `activity`, so the log is saved or dropped together with the change */
  add(s, action, detail) { s('activity').add(Activity.entry(action, detail)); },

  /* On its own, for events that have no other data to save */
  async record(action, detail, user) {
    try { await DB.put('activity', Activity.entry(action, detail, user)); }
    catch { /* a failed log must never block the sale or the login */ }
  }
};

Views.activity = async function (root) {
  Auth.requireAdmin();
  const entries = (await DB.all('activity')).sort((a, b) => b.date.localeCompare(a.date));
  root.innerHTML = `<h2>Activity log</h2><p class="muted">Latest 200 changes. Older entries stay in the backup file.</p>
    <div class="panel">${entries.slice(0, 200).map(e => `<div class="line"><span class="grow">${esc(e.action)}
      <br><span class="muted">${esc(e.detail)}</span></span>
      <span class="muted">${esc(when(e.date))}<br>${esc(e.user)}</span></div>`).join('') || '<span class="muted">Nothing recorded yet.</span>'}</div>`;
};
