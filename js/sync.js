'use strict';
/* Shares data between devices through Supabase. Off until a device is connected in Settings.
   The key below is the publishable one: it is meant to be public. The rules in supabase/setup.sql protect the data. */
const Sync = {
  URL: 'https://guzpnxqrmicoxrsaeouz.supabase.co',
  KEY: 'sb_publishable_dARH5zAhzarAKSZsL2QBtg_SDNHkCJq',
  fetch: (...args) => window.fetch(...args), /* tests put a pretend server here */
  running: false,
  error: '',
  at: '',

  async api(path, {body, token} = {}) {
    const response = await Sync.fetch(Sync.URL + path, {
      method: body ? 'POST' : 'GET',
      headers: {apikey:Sync.KEY, 'Content-Type':'application/json', ...(token ? {Authorization:'Bearer ' + token} : {})},
      body: body && JSON.stringify(body)
    });
    const text = await response.text();
    const data = text ? JSON.parse(text) : null;
    if (!response.ok) throw new Error(data?.error_description || data?.msg || data?.message || `Server error ${response.status}`);
    return data;
  },

  session: data => ({token:data.access_token, refresh:data.refresh_token, expires:Date.now() + (data.expires_in - 60) * 1000}),
  link: () => DB.get('syncMeta', 'link'),
  save: link => DB.put('syncMeta', link),

  async token(link) {
    if (Date.now() < link.expires) return link.token;
    Object.assign(link, Sync.session(await Sync.api('/auth/v1/token?grant_type=refresh_token', {body:{refresh_token:link.refresh}})));
    await Sync.save(link);
    return link.token;
  },

  async load() {
    const link = await Sync.link();
    DB.syncOn = !!link;
    DB.device = link?.letter || '';
    return link;
  },

  async pending() { return (await DB.all('outbox')).length; },

  /* The main device uploads what it has. An additional device replaces its own data with the shared data. */
  async connect({email, password, main}) {
    Auth.requireAdmin();
    const link = {key:'link', cursor:0, letter:'', ...Sync.session(await Sync.api('/auth/v1/token?grant_type=password', {body:{email, password}}))};
    const remote = await Sync.api('/rest/v1/pos_records?select=store&limit=1', {token:link.token});
    if (main && remote.length) throw new Error('The cloud already has data. Connect this as an additional device.');
    if (!main && !remote.length) throw new Error('Connect the main device first. The cloud is still empty.');
    if (!main) link.letter = await Sync.api('/rest/v1/rpc/pos_new_device', {body:{}, token:link.token});
    await DB.tx([...DB.synced, 'outbox', 'syncMeta'], async s => {
      s('outbox').clear();
      for (const name of DB.synced) {
        if (!main) { s(name).clear(); continue; }
        const store = s(name);
        (await DB.req(store.getAll())).forEach(data => s('outbox').add({id:newId('op'), store:name, key:data[store.keyPath], data}));
      }
      s('syncMeta').put(link);
    }, {local:true});
    await Sync.load();
    await Sync.run();
  },

  async disconnect() {
    await DB.tx(['outbox','syncMeta'], s => { s('outbox').clear(); s('syncMeta').clear(); });
    await Sync.load();
  },

  async push(link) {
    for (;;) {
      const batch = (await DB.all('outbox')).slice(0, 100);
      if (!batch.length) return;
      await Sync.api('/rest/v1/rpc/pos_push', {body:{ops:batch}, token:await Sync.token(link)});
      await DB.tx(['outbox'], s => { batch.forEach(op => s('outbox').delete(op.n)); });
    }
  },

  async pull(link) {
    const changed = [];
    /* A shared record this device could not save is kept and tried again every time, so it is never silently lost */
    const skipped = new Map(((await DB.get('syncMeta', 'skipped'))?.rows || []).map(row => [row.store + '/' + row.id, row]));
    const apply = async row => {
      const mark = row.store + '/' + row.id;
      try {
        await DB.tx([row.store, 'outbox'], async s => {
          /* A change made here and not yet sent wins for now; the merged result comes back after sending */
          if ((await DB.req(s('outbox').getAll())).some(op => op.store === row.store && op.key === row.id)) return;
          if (row.deleted) s(row.store).delete(row.id);
          else s(row.store).put(row.data);
          changed.push(row);
        }, {local:true});
        skipped.delete(mark);
      } catch (error) { skipped.set(mark, {...row, label:`${row.store} ${row.data?.name || row.data?.number || row.id}`}); }
    };
    for (const row of [...skipped.values()]) await apply(row);
    for (;;) {
      const rows = await Sync.api(`/rest/v1/pos_records?select=store,id,data,deleted,seq&seq=gt.${link.cursor}&order=seq&limit=500`, {token:await Sync.token(link)});
      for (const row of rows) {
        link.cursor = row.seq;
        if (DB.synced.includes(row.store)) await apply(row);
      }
      await Sync.save(link);
      if (rows.length < 500) break;
    }
    await DB.put('syncMeta', {key:'skipped', rows:[...skipped.values()]});
    if (skipped.size) throw new Error(`Could not save ${skipped.size} shared record(s): ${[...skipped.values()].slice(0, 3).map(row => row.label).join(', ')}. They stay on the server and are tried again on every sync. An Admin should check for duplicate names.`);
    return changed;
  },

  /* Logins are copied to the shop cloud (only the salted hash, never the password) so a device that lost its data can bring them back.
     This is separate from the shared shop data, and a failure here never stops that sync. */
  accountKey: users => JSON.stringify(users.map(u => [u.id, u.name, u.role, u.active, u.salt, u.hash, u.iterations || 0]).sort()),
  accountsToSend(users, sentKey) {
    if (!users.length) return null;
    const key = Sync.accountKey(users);
    return key === sentKey ? null : {key, ops: users.map(u => ({id:newId('op'), store:'users', key:u.id, data:u}))};
  },
  /* Only logins this device does not have yet, and never one whose name is already taken here */
  mergeAccounts(local, remote) {
    const ids = new Set(local.map(u => u.id)), names = new Set(local.map(u => u.name.trim().toLowerCase())), add = [];
    for (const r of remote) {
      const u = r && !r.deleted && r.data;
      if (!u || !u.id || typeof u.name !== 'string' || !u.salt || !u.hash || !Auth.ROLES.includes(u.role)) continue;
      const name = u.name.trim().toLowerCase();
      if (ids.has(u.id) || names.has(name)) continue;
      ids.add(u.id); names.add(name); add.push(u);
    }
    return add;
  },
  async sendAccounts(link) {
    const job = Sync.accountsToSend(await DB.all('users'), (await DB.get('syncMeta', 'accountsSent'))?.json || '');
    if (!job) return;
    for (let i = 0; i < job.ops.length; i += 100) await Sync.api('/rest/v1/rpc/pos_push', {body:{ops:job.ops.slice(i, i + 100)}, token:await Sync.token(link)});
    await DB.put('syncMeta', {key:'accountsSent', json:job.key});
  },
  async restoreAccounts({email, password}) {
    const link = Sync.session(await Sync.api('/auth/v1/token?grant_type=password', {body:{email, password}}));
    const rows = await Sync.api('/rest/v1/pos_records?select=id,data,deleted&store=eq.users&limit=200', {token:link.token});
    const add = Sync.mergeAccounts(await DB.all('users'), rows);
    if (!add.length) throw new Error('No saved logins were found in the shop cloud. Open the app once on the main device while it is connected, wait a minute, then try again.');
    for (const user of add) await DB.put('users', user);
    return add.length;
  },
  restoreDialog() {
    modal('Restore logins from the shop cloud', field('Shop cloud email', 'email', '', 'type="email" autocomplete="new-password"') +
      field('Shop cloud password', 'password', '', 'type="password" autocomplete="new-password"'),
      {submit:'Restore', onSubmit:async element => {
        const form = new FormData(element);
        const count = await Sync.restoreAccounts({email:form.get('email').trim(), password:form.get('password')});
        toast(`${count} login(s) restored. Log in with one of them.`);
        App.render();
      }});
  },

  async run() {    if (Sync.running || !DB.syncOn || navigator.onLine === false) return;
    Sync.running = true;
    try {
      const link = await Sync.link();
      await Sync.push(link);
      const changed = await Sync.pull(link);
      Sync.error = '';
      Sync.at = new Date().toISOString();
      try { await Sync.sendAccounts(link); } catch { /* the shop data above already synced; logins are sent again next time */ }
      const short = changed.filter(r => (r.store === 'products' || r.store === 'ingredients') && r.data?.stock < 0);
      if (short.length) toast(`Stock is below zero: ${short.map(r => r.data.name).join(', ')}. An Admin should count it.`);
      /* Refresh only screens where nothing is being typed */
      if (changed.length && ['dashboard','history','inventory'].includes(App.route) && !$('dlg').open) App.render();
    } catch (error) {
      Sync.error = error.message;
      /* The shop account was replaced or its sign-in expired: nothing is lost, the device only has to sign in again */
      Sync.expired = /refresh token|invalid login|jwt/i.test(error.message);
      if (Sync.expired) {
        Sync.error = 'The shop sign-in expired. Your data is safe. Press Sync now to sign in again.';
        if (App.route === 'settings' && !$('dlg').open && Date.now() - (Sync.asked || 0) > 120000) { Sync.asked = Date.now(); Sync.signin(); }
      }
    }
    finally { Sync.running = false; }
  },

  /* Same device, same numbering and waiting changes: only the shop sign-in is renewed */
  signin() {
    modal('Sign in again', field('Shop cloud email', 'email', '', 'type="email" autocomplete="new-password"') +
      field('Shop cloud password', 'password', '', 'type="password" autocomplete="new-password"'),
      {submit:'Sign in', onSubmit:async element => {
        Auth.requireAdmin();
        const form = new FormData(element);
        const link = await Sync.link();
        if (!link) throw new Error('This device is not connected.');
        Object.assign(link, Sync.session(await Sync.api('/auth/v1/token?grant_type=password', {body:{email:form.get('email').trim(), password:form.get('password')}})));
        await Sync.save(link);
        Sync.expired = false; Sync.error = '';
        await Sync.run();
        toast(Sync.error || 'Signed in. Syncing.');
        App.render();
      }});
  },

  /* Before a change that moves stock, take in what the other devices already did. This keeps the same order
     from being confirmed, cancelled or refunded twice. It never blocks the cashier for more than a few seconds. */
  async fresh() {
    if (!DB.syncOn || navigator.onLine === false) return;
    const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
    for (let i = 0; i < 40 && Sync.running; i++) await wait(100);
    await Promise.race([Sync.run(), wait(4000)]);
  },

  async start() {
    await Sync.load();
    DB.onQueued = () => { clearTimeout(Sync.timer); Sync.timer = setTimeout(Sync.run, 1500); };
    window.addEventListener('online', Sync.run);
    setInterval(Sync.run, 30000);
    Sync.run();
  },

  async status() {
    if (!await Sync.link()) return 'Not connected. This device keeps its own separate data.';
    const waiting = await Sync.pending();
    return `Connected (${DB.device ? 'additional device ' + DB.device : 'main device'}). Waiting to send: ${waiting}. ` +
      (Sync.error ? 'Last problem: ' + Sync.error : Sync.at ? 'Last sync: ' + when(Sync.at) : 'Not synced yet.');
  },

  dialog() {
    modal('Connect this device', field('Shop cloud email', 'email', '', 'type="email" autocomplete="new-password"') +
      field('Shop cloud password', 'password', '', 'type="password" autocomplete="new-password"') +
      `<label class="check"><input type="radio" name="kind" value="main" checked> Main device: upload the data on this device</label>
       <label class="check"><input type="radio" name="kind" value="extra"> Additional device: ERASE this device's products and sales, then download the shop's</label>`,
      {submit:'Connect', onSubmit:async element => {
        const form = new FormData(element);
        await Sync.connect({email:form.get('email').trim(), password:form.get('password'), main:form.get('kind') === 'main'});
        toast(Sync.error || 'This device is connected.');
        App.render();
      }});
  }
};
