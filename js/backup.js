'use strict';
const Backup = {
  VERSION: 7, /* 3 added the activity log, 4 refunds, transaction numbers and cash closings, 5 ingredients and recipes, 6 ingredient stock history, 7 password hash counts; older files still restore */
  OLDEST_VERSION: 2,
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

  /* A backup holds everything, including the account hashes, so only the Admin may make or restore one,
     whichever screen or code asks for it */
  async create() {
    Auth.requireAdmin();
    const data = {app:'janets-pos', version:Backup.VERSION, createdAt:new Date().toISOString()};
    for (const name of DB.stores) data[name] = await DB.all(name);
    for (const name of ['images','qrCodes','proofs'])
      data[name] = await Promise.all(data[name].map(async ({blob, ...rest}) => ({...rest, data:await Backup.toDataURL(blob)})));
    return data;
  },

  /* Backup files are locked with a password (PBKDF2 key, AES-GCM encryption) */
  ITERATIONS: 310000,
  base64: async bytes => (await Backup.toDataURL(new Blob([bytes]))).split(',')[1] || '',
  bytes: text => Uint8Array.from(atob(text), c => c.charCodeAt(0)),

  async key(password, salt) {
    const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey({name:'PBKDF2', hash:'SHA-256', salt, iterations:Backup.ITERATIONS}, base,
      {name:'AES-GCM', length:256}, false, ['encrypt','decrypt']);
  },

  async lock(text, password) {
    const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
    const data = await crypto.subtle.encrypt({name:'AES-GCM', iv}, await Backup.key(password, salt), new TextEncoder().encode(text));
    return JSON.stringify({app:'janets-pos', encrypted:1, salt:await Backup.base64(salt), iv:await Backup.base64(iv), data:await Backup.base64(data)});
  },

  isLocked(text) {
    try { return JSON.parse(text).encrypted === 1; } catch { return false; }
  },

  async unlock(text, password) {
    try {
      const file = JSON.parse(text);
      const key = await Backup.key(password, Backup.bytes(file.salt));
      return new TextDecoder().decode(await crypto.subtle.decrypt({name:'AES-GCM', iv:Backup.bytes(file.iv)}, key, Backup.bytes(file.data)));
    } catch { throw new Error('Wrong backup password, or the file is damaged.'); }
  },

  /* Due when there are sales newer than the last backup and it is over a day old */
  isDue(sales) {
    const last = localStorage.getItem('lastBackup');
    if (!last) return sales.length > 0;
    return Date.now() - new Date(last) > 24 * 60 * 60 * 1000 && sales.some(s => s.date > last);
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
      /* iterations is missing on accounts made before the hash upgrade; only the two known counts are accepted, so a damaged file cannot make logins take forever */
      users: u => id(u.id) && id(u.name) && Auth.ROLES.includes(u.role) && str(u.salt) && str(u.hash) && typeof u.active === 'boolean'
        && (u.iterations === undefined || Auth.ACCEPTED_ITERATIONS.includes(u.iterations)),
      products: p => id(p.id) && str(p.name) && str(p.category) && optional(p.price) && optional(p.stock) && optional(p.minStock)
        && typeof p.available === 'boolean' && typeof p.archived === 'boolean'
        && (p.reserved === undefined || (num(p.reserved) && (p.stock === null || p.reserved <= p.stock))),
      images: i => id(i.productId) && str(i.data),
      qrCodes: q => Payments.QR.includes(q.method) && str(q.data),
      sales: s => id(s.id) && str(s.date) && ['paid','pending','cancelled'].includes(s.status) && Payments.METHODS.includes(s.method)
        && str(s.orderType) && str(s.cashier) && num(s.total) && optional(s.received) && optional(s.change) && items(s.items)
        && (s.status !== 'paid' || str(s.paidAt))
        /* Ingredients taken by the sale: the saved use and its state go together */
        && (s.ingredientUse === undefined) === (s.ingredientState === undefined)
        && (s.ingredientState === undefined || ['held','used','released','returned'].includes(s.ingredientState))
        && (s.ingredientUse === undefined || (Array.isArray(s.ingredientUse) && s.ingredientUse.length > 0 && s.ingredientUse.every(u => u && id(u.productId) && id(u.ingredientId)
          && str(u.name) && Units.INFO[u.unit] && Ingredients.isAmount(u.qty) && Ingredients.isAmount(u.perServing)))),
      logs: l => id(l.id) && str(l.date) && str(l.name) && str(l.type) && str(l.user) && optional(l.before) && optional(l.after) && optional(l.qty),
      expenses: e => id(e.id) && /^\d{4}-\d{2}-\d{2}$/.test(e.date) && str(e.category) && num(e.amount) && str(e.user),
      days: x => id(x.date) && str(x.open) && str(x.close),
      proofs: p => id(p.saleId) && str(p.data),
      activity: a => id(a.id) && str(a.date) && str(a.action) && str(a.detail) && str(a.user),
      refunds: r => id(r.id) && id(r.saleId) && str(r.number) && num(r.amount) && r.amount > 0 && str(r.reason) && Payments.METHODS.includes(r.method)
        && str(r.date) && str(r.user) && items(r.items)
        && (r.ingredientsReturned === undefined || (Array.isArray(r.ingredientsReturned) && r.ingredientsReturned.every(u => u && id(u.ingredientId) && Ingredients.isAmount(u.qty)))),
      counters: c => id(c.key) && num(c.value),
      closings: c => /^\d{4}-\d{2}-\d{2}$/.test(c.date) && ['startingCash','cashSales','cashRefunds','cashExpenses','expected','actual'].every(k => num(c[k]))
        && Number.isInteger(c.variance) && str(c.closedBy),
      ingredients: i => Ingredients.problem(i) === '',
      recipes: r => id(r.productId) && Array.isArray(r.lines) && Array.isArray(r.ingredientIds),
      ingredientLogs: l => IngredientStock.logProblem(l) === ''
    };
    /* Backups made before these stores existed */
    ['proofs','activity','refunds','counters','closings','ingredients','recipes','ingredientLogs'].forEach(name => { if (d && !d[name]) d[name] = []; });
    if (!d || d.app !== 'janets-pos' || !Number.isInteger(d.version) || d.version < Backup.OLDEST_VERSION || d.version > Backup.VERSION
      || !DB.stores.every(name => Array.isArray(d[name]) && d[name].every(r => r && checks[name](r))))
      throw new Error('Not a valid backup file.');
    if (!d.users.some(u => u.active && u.role === 'admin')) throw new Error('This backup has no Admin account.');
    if (d.users.filter(u => u.active).length > Auth.MAX_ACTIVE) throw new Error(`This backup has more than ${Auth.MAX_ACTIVE} active accounts.`);
    if (new Set(d.users.map(u => u.name.trim().toLowerCase())).size !== d.users.length) throw new Error('This backup has duplicate usernames.');
    /* Ingredients and recipes must point at things that exist, in the same unit */
    const ingredients = new Map(d.ingredients.map(i => [i.id, i]));
    if (ingredients.size !== d.ingredients.length) throw new Error('This backup has duplicate ingredient records.');
    if (new Set(d.ingredients.map(i => i.nameKey)).size !== d.ingredients.length) throw new Error('This backup has duplicate ingredient names.');
    const productIds = new Set(d.products.map(p => p.id));
    if (new Set(d.recipes.map(r => r.productId)).size !== d.recipes.length) throw new Error('This backup has two recipes for one product.');
    for (const recipe of d.recipes) {
      if (!productIds.has(recipe.productId)) throw new Error('This backup has a recipe for a product that is missing.');
      const bad = Recipes.problem(recipe, ingredients);
      if (bad) throw new Error('This backup has a recipe that does not make sense: ' + bad);
    }
    /* Stock history and sales must refer to ingredients that exist, and no history record may appear twice */
    if (new Set(d.ingredientLogs.map(l => l.id)).size !== d.ingredientLogs.length) throw new Error('This backup has duplicate ingredient stock records.');
    if (d.ingredientLogs.some(l => !ingredients.has(l.ingredientId))) throw new Error('This backup has stock records for an ingredient that is missing.');
    if (d.sales.some(s => (s.ingredientUse || []).some(u => !ingredients.has(u.ingredientId)))
      || d.refunds.some(r => (r.ingredientsReturned || []).some(u => !ingredients.has(u.ingredientId))))
      throw new Error('This backup has a sale or refund that uses an ingredient that is missing.');
    const numbers = d.sales.map(s => s.number).filter(Boolean);
    if (new Set(numbers).size !== numbers.length) throw new Error('This backup has duplicate transaction numbers.');
    let skipped = 0;
    for (const name of ['images','qrCodes','proofs'])
      d[name] = d[name].flatMap(({data, ...rest}) => {
        const blob = Backup.fromDataURL(data);
        if (!blob) { skipped++; return []; }
        return [{...rest, blob}];
      });
    return {data:d, skipped};
  },

  /* What a restore would replace, shown before it happens: [label, records now, records in the backup] */
  COUNT_LABELS: [['users','Users'], ['products','Products'], ['sales','Sales'], ['refunds','Refunds'], ['expenses','Expenses'], ['ingredients','Ingredients'], ['recipes','Recipes']],
  summary: (current, incoming) => Backup.COUNT_LABELS.map(([name, label]) => [label, current[name] ?? 0, incoming[name]?.length ?? 0]),
  async counts() {
    return Object.fromEntries(await Promise.all(Backup.COUNT_LABELS.map(async ([name]) => [name, (await DB.all(name)).length])));
  },

  /* Read-only check of the data on this device. Nothing is changed or deleted; problems are only listed.
     It uses the same rules as a backup, then compares the stock held for pending payments with the pending sales that hold it. */
  async check() {
    Auth.requireAdmin();
    const issues = [];
    const live = {app:'janets-pos', version:Backup.VERSION};
    for (const name of DB.stores) live[name] = ['images','qrCodes','proofs'].includes(name) ? [] : await DB.all(name);
    try { Backup.parse(JSON.stringify(live)); } catch (error) { issues.push(error.message === 'Not a valid backup file.' ? 'Some records are not valid (a field is missing or has the wrong kind of value).' : error.message); }
    const heldProducts = new Map(), heldIngredients = new Map();
    for (const sale of live.sales.filter(s => s.status === 'pending' && s.reserved))
      for (const item of sale.items) heldProducts.set(item.productId, (heldProducts.get(item.productId) || 0) + item.qty);
    for (const sale of live.sales.filter(s => s.ingredientState === 'held')) {
      if (sale.status !== 'pending') issues.push(`${sale.number || sale.id} holds ingredients but is not pending.`);
      for (const u of sale.ingredientUse) heldIngredients.set(u.ingredientId, Units.round3((heldIngredients.get(u.ingredientId) || 0) + u.qty));
    }
    live.products.filter(p => (p.reserved || 0) !== (heldProducts.get(p.id) || 0))
      .forEach(p => issues.push(`${p.name}: ${p.reserved || 0} held, but pending sales hold ${heldProducts.get(p.id) || 0}.`));
    live.ingredients.filter(i => (i.reserved || 0) !== (heldIngredients.get(i.id) || 0))
      .forEach(i => issues.push(`${i.name}: ${i.reserved || 0} ${i.unit} held, but pending sales hold ${heldIngredients.get(i.id) || 0}.`));
    return issues;
  },

  async restore(data) {
    Auth.requireAdmin();
    /* A restore also disconnects this device, so old data is never pushed over the shared data */
    await DB.tx([...DB.stores, ...DB.localStores], s => {
      DB.localStores.forEach(name => s(name).clear());
      DB.stores.forEach(name => {
        s(name).clear();
        data[name].forEach(record => s(name).put(record));
      });
    }, {local:true});
    DB.syncOn = false;
    DB.device = '';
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
      <button data-act="backup">Download backup</button>
      <label class="btn">Restore from file<input type="file" data-restore accept=".json,application/json" hidden></label>
      <span class="muted">The backup is locked with a password you choose. A forgotten backup password cannot be recovered, so write it down.</span></div>
    <h3>Database check</h3><div class="panel stack"><button data-act="check">Check my data</button>
      <span class="muted">Looks for records that are damaged or do not add up. It only reports; it never changes or deletes anything.</span></div>
    <h3>Share with other devices</h3><div class="panel stack"><span>${esc(await Sync.status())}</span>
      ${DB.syncOn ? '<button data-act="syncNow">Sync now</button><button data-act="disconnect">Disconnect</button>' : '<button data-act="connect">Connect this device</button>'}
      <span class="muted">Restoring a backup disconnects this device. Clearing browser data erases everything on it. Back up daily.</span></div>`;
  root.querySelector('[data-act="connect"]')?.addEventListener('click', () => Sync.dialog());
  root.querySelector('[data-act="syncNow"]')?.addEventListener('click', async () => { await Sync.run(); App.render(); });
  root.querySelector('[data-act="disconnect"]')?.addEventListener('click', async () => {
    if (!confirm('Disconnect this device? Changes not yet sent stay here only.')) return;
    await Sync.disconnect();
    App.render();
  });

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
    if (!file) return;
    /* Last step: show what will be replaced and ask again. A file without a password needs an extra tick. */
    const confirmRestore = async (text, legacy) => {
      Auth.requireAdmin();
      const {data, skipped} = Backup.parse(text);
      const rows = Backup.summary(await Backup.counts(), data);
      modal('Replace all data?',
        `<span>This backup was made ${data.createdAt ? esc(when(data.createdAt)) : 'on an unknown date'}. Restoring <strong>replaces everything on this device</strong>, including users. It is not merged.</span>
        <div class="panel"><div class="line"><span class="grow muted">&nbsp;</span><span class="muted">Now</span><span class="muted">Backup</span></div>${rows.map(([label, now, incoming]) =>
          `<div class="line"><span class="grow">${esc(label)}</span><span>${now}</span><span>${incoming}</span></div>`).join('')}</div>` +
        (skipped ? `<span class="warn">${skipped} damaged image(s) will be skipped.</span>` : '') +
        (legacy ? `<span class="bad">This file has no password. Anyone who gets it can read your sales and the scrambled passwords of your users. Delete it after restoring, and download a new locked backup.</span>
          <label class="check"><input type="checkbox" name="understand">I understand this file is not protected</label>` : ''),
        {submit:'Replace all data', onSubmit: async form => {
          Auth.requireAdmin();
          if (legacy && !form.elements.understand.checked) throw new Error('Tick the box to continue with a file that has no password.');
          const admin = App.user;
          await Backup.restore(data);
          await Activity.record('Backup restored', [skipped && `${skipped} damaged image(s) skipped`, legacy && 'file had no password'].filter(Boolean).join(', '), admin);
          POS.clear();
          Auth.logout();
          toast(skipped ? `Restored. ${skipped} damaged image(s) skipped.` : 'Backup restored. Log in again.');
        }});
    };
    try {
      const text = await file.text();
      /* Older backups have no password */
      if (!Backup.isLocked(text)) return await confirmRestore(text, true);
      modal('Open backup', field('Backup password', 'password', '', 'type="password" autocomplete="off"'),
        {submit:'Continue', onSubmit: async form => confirmRestore(await Backup.unlock(text, form.elements.password.value), false)});
    } catch (error) { toast('Restore failed: ' + error.message); }
  };
  actions(root, {
    removeQr: async ({id}) => {
      if (!confirm(`Remove the ${id} QR code?`)) return;
      await DB.remove('qrCodes', id);
      App.render();
    },
    check: async () => {
      const issues = await Backup.check();
      const kept = navigator.storage?.persisted ? await navigator.storage.persisted() : null;
      modal('Database check',
        (issues.length ? `<span class="bad">${issues.length} problem(s) found:</span><div class="panel">${issues.map(i => `<div class="line">${esc(i)}</div>`).join('')}</div>
          <span class="muted">Nothing was changed. Download a backup, then ask for help before fixing anything.</span>` : '<span>No problems found.</span>') +
        `<span class="muted">Browser clean-up protection: ${kept === null ? 'not reported by this browser' : kept ? 'on' : 'off, so the browser may clear data if the device runs low on space'}.</span>`);
    },
    backup: () => modal('Download backup',
      field('Backup password (8 or more characters)', 'password', '', 'type="password" autocomplete="off"') +
      '<span class="muted">Check it with the eye button. You will need it to restore this file.</span>',
      {submit:'Download', onSubmit: async form => {
        Auth.requireAdmin();
        const password = form.elements.password.value;
        Auth.checkPassword(App.user.name, password);
        const file = await Backup.lock(JSON.stringify(await Backup.create()), password);
        Receipts.download(`janets-pos-backup-${dayKey()}.json`, file, 'application/json');
        localStorage.setItem('lastBackup', new Date().toISOString());
        await Activity.record('Backup downloaded');
        App.render();
      }})
  });
};
