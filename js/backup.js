'use strict';
const Backup = {
  toDataURL: blob => new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  }),
  fromDataURL(text) {
    const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+=*)$/.exec(text);
    if (!m) return null;
    try { return new Blob([Uint8Array.from(atob(m[2]), c => c.charCodeAt(0))], {type:m[1]}); } catch { return null; }
  },

  async create() {
    const data = {app:'janets-pos', version:2, createdAt:new Date().toISOString()};
    for (const name of DB.stores) data[name] = await DB.all(name);
    for (const name of ['images','qrCodes','proofs'])
      data[name] = await Promise.all(data[name].map(async ({blob, ...rest}) => ({...rest, data:await Backup.toDataURL(blob)})));
    return data;
  },

  /* Validate everything first, so a bad file never erases current data */
  parse(text) {
    let d;
    try { d = JSON.parse(text); } catch { throw new Error('Not a valid backup file.'); }
    const str = v => typeof v === 'string';
    const id = v => str(v) && v !== '';
    const num = v => Number.isInteger(v) && v >= 0;
    const optional = v => v === null || num(v);
    const items = list => Array.isArray(list) && list.every(i => i && str(i.productId) && str(i.name) && num(i.qty) && num(i.price));
    const checks = {
      users: u => id(u.id) && id(u.name) && Auth.ROLES.includes(u.role) && str(u.salt) && str(u.hash) && typeof u.active === 'boolean',
      products: p => id(p.id) && str(p.name) && str(p.category) && optional(p.price) && optional(p.stock) && optional(p.minStock),
      images: i => id(i.productId) && str(i.data),
      qrCodes: q => Payments.QR.includes(q.method) && str(q.data),
      sales: s => id(s.id) && str(s.date) && ['paid','pending','cancelled'].includes(s.status) && Payments.METHODS.includes(s.method)
        && str(s.orderType) && str(s.cashier) && num(s.total) && optional(s.received) && optional(s.change) && items(s.items),
      logs: l => id(l.id) && str(l.date) && str(l.name) && str(l.type) && str(l.user) && optional(l.before) && optional(l.after) && optional(l.qty),
      expenses: e => id(e.id) && str(e.date) && str(e.category) && num(e.amount) && str(e.user),
      days: x => id(x.date) && str(x.open) && str(x.close),
      proofs: p => id(p.saleId) && str(p.data)
    };
    if (d && !d.proofs) d.proofs = []; /* backups made before receipt pictures */
    if (!d || d.app !== 'janets-pos' || d.version !== 2 || !DB.stores.every(name => Array.isArray(d[name]) && d[name].every(r => r && checks[name](r))))
      throw new Error('Not a valid backup file.');
    if (!d.users.some(u => u.active && u.role === 'admin')) throw new Error('This backup has no Admin account.');
    let skipped = 0;
    for (const name of ['images','qrCodes','proofs'])
      d[name] = d[name].flatMap(({data, ...rest}) => {
        const blob = Backup.fromDataURL(data);
        if (!blob) { skipped++; return []; }
        return [{...rest, blob}];
      });
    return {data:d, skipped};
  },

  async restore(data) {
    await DB.tx(DB.stores, s => {
      DB.stores.forEach(name => {
        s(name).clear();
        data[name].forEach(record => s(name).put(record));
      });
    });
  }
};

Views.settings = async function (root) {
  Auth.requireAdmin();
  const qr = new Map((await DB.all('qrCodes')).map(r => [r.method, r.blob]));
  const lastBackup = localStorage.getItem('lastBackup');
  root.innerHTML = `<h2>Settings</h2><h3>Payment QR codes</h3><div class="grid">${Payments.QR.map(m => `<div class="panel stack">
    <strong>${m}</strong><div class="pic qr">${Images.tag(qr.get(m), m + ' QR code')}</div>
    <label class="btn">Upload / replace<input type="file" data-qr="${m}" accept="${Images.ACCEPT}" hidden></label>
    <button data-act="removeQr" data-id="${m}" ${qr.has(m) ? '' : 'disabled'}>Remove</button></div>`).join('')}</div>
    <p class="muted">Scan each uploaded QR once with your own phone to make sure the account name is correct.</p>
    <h3>Backup</h3><div class="panel stack">
      <span class="muted">Last backup: ${lastBackup ? esc(when(lastBackup)) : 'never'}</span>
      <button data-act="backup">Download backup (JSON)</button>
      <label class="btn">Restore from file<input type="file" data-restore accept=".json,application/json" hidden></label>
      <span class="muted">The backup contains all business records and scrambled passwords. Keep it private.</span></div>
    <h3>One device only</h3><div class="panel muted">All data is stored in this browser on this device. Another phone or computer has its own separate data,
      and restoring a backup replaces data instead of merging it. Clearing browser data erases everything. Back up daily.</div>`;

  root.querySelectorAll('[data-qr]').forEach(input => input.onchange = async () => {
    const file = input.files[0];
    if (!file) return;
    try {
      Auth.requireAdmin();
      await DB.put('qrCodes', {method:input.dataset.qr, blob:await Images.qr(file)});
      App.render();
    } catch (error) { toast(error.message); }
  });
  root.querySelector('[data-restore]').onchange = async event => {
    const file = event.target.files[0];
    event.target.value = '';
    if (!file || !confirm('Restore replaces ALL current data, including users. Continue?')) return;
    try {
      Auth.requireAdmin();
      const {data, skipped} = Backup.parse(await file.text());
      await Backup.restore(data);
      POS.clear();
      Auth.logout();
      toast(skipped ? `Restored. ${skipped} damaged image(s) skipped.` : 'Backup restored. Log in again.');
    } catch (error) { toast('Restore failed: ' + error.message); }
  };
  actions(root, {
    removeQr: async ({id}) => {
      if (!confirm(`Remove the ${id} QR code?`)) return;
      await DB.remove('qrCodes', id);
      App.render();
    },
    backup: async () => {
      Receipts.download(`janets-pos-backup-${dayKey()}.json`, JSON.stringify(await Backup.create()), 'application/json');
      localStorage.setItem('lastBackup', new Date().toISOString());
      App.render();
    }
  });
};
