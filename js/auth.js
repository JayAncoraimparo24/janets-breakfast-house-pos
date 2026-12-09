'use strict';
const Auth = {
  ROLES: ['admin','cashier'],
  MAX_ACTIVE: 2, /* only two people may log in */
  hex: buffer => [...new Uint8Array(buffer)].map(b => b.toString(16).padStart(2, '0')).join(''),

  /* Passwords are stored as PBKDF2 hashes. Accounts made before the upgrade have no `iterations` and use the old count;
     they are upgraded quietly the next time their owner logs in with the right password. */
  ITERATIONS: 310000,
  LEGACY_ITERATIONS: 150000,
  ACCEPTED_ITERATIONS: [150000, 310000],
  iterationsOf: user => user.iterations || Auth.LEGACY_ITERATIONS,

  async hash(password, salt, iterations = Auth.ITERATIONS) {
    if (!crypto.subtle) throw new Error('Open the app through localhost or HTTPS.');
    const encoder = new TextEncoder();
    const key = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveBits']);
    return Auth.hex(await crypto.subtle.deriveBits({name:'PBKDF2', hash:'SHA-256', salt:encoder.encode(salt), iterations}, key, 256));
  },

  /* True when the password matches, whichever iteration count the account was made with */
  async verify(user, password) { return await Auth.hash(password, user.salt, Auth.iterationsOf(user)) === user.hash; },

  /* Give an account with an old hash a new salt and the current iteration count. Runs only after the right password was typed.
     The account is re-read first: if it changed in the meantime (another tab, a password reset), nothing is overwritten.
     A failure here never stops the login. */
  async upgradeHash(user, password) {
    if (Auth.iterationsOf(user) >= Auth.ITERATIONS) return user;
    try {
      const salt = Auth.hex(crypto.getRandomValues(new Uint8Array(16)));
      const hash = await Auth.hash(password, salt);
      return await DB.tx(['users','activity'], async s => {
        const current = await DB.req(s('users').get(user.id));
        if (!current || current.salt !== user.salt || current.hash !== user.hash) return user;
        const next = {...current, salt, hash, iterations:Auth.ITERATIONS};
        s('users').put(next);
        s('activity').add(Activity.entry('Password security upgraded', '', next));
        return next;
      });
    } catch { return user; }
  },

  COMMON_PASSWORDS: new Set(['password','passw0rd','p@ssword','p@ssw0rd','qwerty','qwertyuiop','qwerty123','azerty','letmein','welcome','welcome1','admin','admin123','administrator',
    'iloveyou','ilovemyfamily','monkey','dragon','master','sunshine','princess','football','baseball','basketball','superman','batman','shadow','michael','jennifer','jordan',
    'abc123','abcd1234','asdfghjkl','zxcvbnm','trustno1','login','changeme','default','secret','cashier','manager','owner','store','shop','pos','test','testing','guest',
    'pogiako','ganda','maganda','mahalkita','iloveyou1','paraakosayo','kumusta','mabuhay','pilipinas','philippines','manila','cebu','davao','bahay','pamilya','mamamo','papamo',
    'kain','sinangag','tapsilog','longsilog','tocino','hotdog','adobo','sinigang','lechon']),
  SHOP_WORDS: ['janet','jskitchen','homecooking','breakfasthouse','kitchen','jbh'],
  KEYBOARD_ROWS: ['qwertyuiop','asdfghjkl','zxcvbnm','1234567890'],

  /* Six or more letters or digits in a row that go up or down by one (abcdef, 876543) */
  hasSequence(text) {
    let up = 1, down = 1;
    for (let i = 1; i < text.length; i++) {
      const step = text.charCodeAt(i) - text.charCodeAt(i - 1);
      up = step === 1 ? up + 1 : 1;
      down = step === -1 ? down + 1 : 1;
      if (up >= 6 || down >= 6) return true;
    }
    return false;
  },

  /* Rejects the passwords people guess first. Only checked when a password is made or changed, never at login,
     so people who already have an account are not forced to change theirs. */
  checkPassword(name, password) {
    const lower = password.toLowerCase(), user = name.trim().toLowerCase();
    const letters = lower.replace(/[^a-z0-9]/g, ''), userLetters = user.replace(/[^a-z0-9]/g, '');
    if (password.length < 8) throw new Error('Password must be at least 8 characters.');
    if (/^\d+$/.test(password)) throw new Error('Do not use numbers only.');
    if (new Set(password).size < 4) throw new Error('Use at least 4 different characters.');
    const kinds = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter(pattern => pattern.test(password)).length;
    if (kinds < 2 && password.length < 12) throw new Error('A password with only one kind of character must be at least 12 characters. Mix letters, numbers or symbols.');
    const base = lower.replace(/[0-9!@#$%^&*._-]+$/, '');
    if (Auth.COMMON_PASSWORDS.has(lower) || Auth.COMMON_PASSWORDS.has(base)) throw new Error('That password is too common.');
    if (userLetters.length >= 3 && letters.includes(userLetters)) throw new Error('Do not put the username in the password.');
    if (Auth.SHOP_WORDS.some(word => letters.includes(word))) throw new Error('Do not use the name of the shop in the password.');
    if (Auth.hasSequence(lower) || Auth.KEYBOARD_ROWS.some(row => { const at = i => row.slice(i, i + 6);
      return [...row].some((_, i) => at(i).length === 6 && (lower.includes(at(i)) || lower.includes([...at(i)].reverse().join('')))); }))
      throw new Error('Do not use a run like abcdef, 123456 or qwerty.');
    if (/^(.{1,4})\1+$/.test(lower) || /(.)\1{4,}/.test(lower)) throw new Error('Do not repeat the same characters over and over.');
  },

  /* Anyone can change their own password, after typing the current one */
  changePassword() {
    const input = (label, name) => field(label, name, '', 'type="password" autocomplete="off"');
    modal('Change my password', input('Current password', 'current') + input('New password', 'next'), {onSubmit: async form => {
      const d = new FormData(form);
      const keyOf = account => account.name.trim().toLowerCase();
      Auth.guard(keyOf(App.user));
      const user = await DB.get('users', App.user.id);
      if (!(await Auth.verify(user, d.get('current')))) {
        Auth.failed(keyOf(user));
        throw new Error('Current password is wrong.');
      }
      Auth.clearGuard(keyOf(user));
      if (d.get('next') === d.get('current')) throw new Error('Choose a different new password.');
      const fresh = await Auth.makeUser(user.name, d.get('next'), user.role);
      App.user = {...user, salt:fresh.salt, hash:fresh.hash, iterations:fresh.iterations};
      await DB.tx(['users','activity'], s => { s('users').put(App.user); Activity.add(s, 'Password changed', ''); });
      toast('Password changed.');
    }});
  },

  async makeUser(name, password, role) {
    name = name.trim();
    if (!name) throw new Error('Name is required.');
    Auth.checkPassword(name, password);
    if (!Auth.ROLES.includes(role)) throw new Error('Choose a role.');
    const salt = Auth.hex(crypto.getRandomValues(new Uint8Array(16)));
    return {id:newId('u'), name, role, salt, hash:await Auth.hash(password, salt), iterations:Auth.ITERATIONS, active:true};
  },

  isAdmin: () => App.user?.role === 'admin',
  requireAdmin() { if (!Auth.isAdmin()) throw new Error('Admin access only.'); },

  IDLE_MS: 10 * 60 * 1000,  /* log out after 10 minutes without touching the app */
  MAX_TRIES: 5,
  LOCK_MS: 60 * 1000,

  touch() { if (App.user) sessionStorage.setItem('lastActive', Date.now()); },
  isIdle: () => Date.now() - Number(sessionStorage.getItem('lastActive') || 0) > Auth.IDLE_MS,

  async resume() {
    const user = await DB.get('users', sessionStorage.getItem('userId') || '');
    App.user = user && user.active && !Auth.isIdle() ? user : null;
  },
  start(user) { App.user = user; sessionStorage.setItem('userId', user.id); Auth.touch(); App.go('dashboard'); },
  /* Also used as a click handler, so only a string counts as the reason */
  logout(reason) {
    if (App.user) Activity.record(typeof reason === 'string' ? reason : 'Logged out');
    App.user = null;
    sessionStorage.removeItem('userId');
    if ($('dlg').open) $('dlg').close();
    /* Leave nothing private on the page */
    $('dlg').innerHTML = $('printArea').innerHTML = '';
    App.shown = null;
    App.render();
  },

  watchIdle() {
    const check = () => {
      if (!App.user) return;
      if (!Auth.isIdle()) return Auth.touch();
      Auth.logout('Logged out (idle)');
      toast('Logged out after 10 minutes of no activity.');
    };
    ['pointerdown','keydown'].forEach(type => document.addEventListener(type, check, true));
    setInterval(() => { if (App.user && Auth.isIdle()) check(); }, 15000);
  },

  /* Slow down password guessing, separately for each account, so one person's wrong tries never lock another.
     Names that do not exist share one entry, so the answer never shows which usernames are real.
     Kept in localStorage so a refresh does not reset it. This stops accidents and casual guessing only:
     anyone with the browser's developer tools can clear it. */
  GUARD_KEY: 'loginGuard',
  UNKNOWN: '(unknown name)',
  MAX_GUARDS: 20,
  readGuard() {
    try {
      const saved = JSON.parse(localStorage.getItem(Auth.GUARD_KEY) || '{}');
      return saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {};
    } catch { return {}; }
  },
  guard(key) {
    const wait = Number(Auth.readGuard()[key]?.until || 0) - Date.now();
    if (wait > 0) throw new Error(`Too many tries. Wait ${Math.ceil(wait / 1000)} seconds.`);
  },
  /* Returns true when this wrong try locked the account */
  failed(key) {
    const all = Auth.readGuard(), entry = all[key] || {tries:0, until:0};
    entry.tries = (Number(entry.tries) || 0) + 1;
    /* Every further 5 wrong tries waits longer: 1, 2, 3 ... up to 15 minutes */
    const locked = entry.tries % Auth.MAX_TRIES === 0;
    if (locked) entry.until = Date.now() + Auth.LOCK_MS * Math.min(15, entry.tries / Auth.MAX_TRIES);
    all[key] = entry;
    /* Keep the list short: forget finished locks first */
    Object.keys(all).filter(k => Object.keys(all).length > Auth.MAX_GUARDS && k !== key && Number(all[k].until || 0) < Date.now()).forEach(k => delete all[k]);
    localStorage.setItem(Auth.GUARD_KEY, JSON.stringify(all));
    return locked;
  },
  clearGuard(key) {
    const all = Auth.readGuard();
    if (key in all) { delete all[key]; localStorage.setItem(Auth.GUARD_KEY, JSON.stringify(all)); }
  },

  /* Check a username and password. Returns the account, or throws. The lock is checked before the password. */
  async login(name, password) {
    const users = (await DB.all('users')).filter(u => u.active);
    const user = users.find(u => u.name.toLowerCase() === String(name || '').trim().toLowerCase());
    const key = user ? user.name.trim().toLowerCase() : Auth.UNKNOWN;
    Auth.guard(key);
    if (!user || !(await Auth.verify(user, String(password ?? '')))) {
      const locked = Auth.failed(key);
      /* Only whether the name exists is logged: a mistyped password must never be saved */
      await Activity.record('Failed login', user ? `Wrong password for ${user.name}` : 'Unknown username', user);
      if (locked && user) await Activity.record('Account locked', `${user.name} after repeated wrong passwords`, user);
      throw new Error('Wrong username or password.');
    }
    Auth.clearGuard(key);
    const account = await Auth.upgradeHash(user, String(password));
    await Activity.record('Logged in', '', account);
    return account;
  },

  /* Shown when nobody is logged in: first-time setup or login */
  async screen(root) {
    const users = (await DB.all('users')).filter(u => u.active);
    const first = users.length === 0;
    root.innerHTML = `<form class="panel stack auth">
      <h2 class="${first ? '' : 'sr'}">${first ? 'Create the Admin account' : "J's Kitchen"}</h2>
      ${field('Username', first ? 'name' : 'user', '', 'maxlength="40" autocomplete="username" autocapitalize="off"')}
      ${field('Password', 'password', '', `type="password" autocomplete="${first ? 'new-password' : 'current-password'}"`)}
      ${first ? '<span class="muted">Check the password with the eye button. A forgotten Admin password cannot be recovered.</span>' : ''}
      <div class="error" role="alert"></div>
      <button class="primary">${first ? 'Create account' : 'Log in'}</button>
      ${first ? '<button type="button" data-restore>I already have a shop cloud: restore my logins</button>' : ''}
      </form>`;
    const form = root.firstElementChild;
    passwordEyes(form);
    form.querySelector('[data-restore]')?.addEventListener('click', Sync.restoreDialog);
    form.onsubmit = async event => {
      event.preventDefault();
      const data = Object.fromEntries(new FormData(form));
      try {
        let user;
        if (first) {
          user = await Auth.makeUser(data.name, data.password, 'admin');
          await DB.put('users', user);
        } else user = await Auth.login(data.user, data.password);
        Auth.start(user);
      } catch (error) { form.querySelector('.error').textContent = error.message; }
    };
  }
};

Views.users = async function (root) {
  Auth.requireAdmin();
  const users = await DB.all('users');
  root.innerHTML = `<h2>Users</h2><div class="panel">${users.map(u => `<button class="line" data-act="edit" data-id="${esc(u.id)}">
    <span class="grow">${esc(u.name)}</span><span class="muted">${esc(u.role)}${u.active ? '' : ' · disabled'}</span></button>`).join('')}</div>
    <button class="primary" data-act="add" ${users.filter(u => u.active).length >= Auth.MAX_ACTIVE ? 'disabled' : ''}>${icon('plus')}Add user</button>
    <p class="muted">Up to ${Auth.MAX_ACTIVE} people can log in. To replace someone, open their name and turn off "Can log in".</p>`;

  const checkName = (name, id) => {
    if (users.some(u => u.id !== id && u.name.toLowerCase() === name.trim().toLowerCase())) throw new Error('That name is already used.');
  };
  actions(root, {
    add: () => modal('Add user', field('Username', 'name', '', 'maxlength="40"') + field('Password', 'password', '', 'type="password" autocomplete="new-password"') +
      choices('Role', 'role', Auth.ROLES, 'cashier'), {onSubmit: async form => {
        Auth.requireAdmin();
        const d = Object.fromEntries(new FormData(form));
        checkName(d.name);
        if ((await DB.all('users')).filter(u => u.active).length >= Auth.MAX_ACTIVE) throw new Error(`Only ${Auth.MAX_ACTIVE} accounts can log in.`);
        const created = await Auth.makeUser(d.name, d.password, d.role);
        await DB.tx(['users','activity'], s => { s('users').put(created); Activity.add(s, 'User added', `${created.name} (${created.role})`); });
        App.render();
      }}),
    edit: ({id}) => {
      const user = users.find(u => u.id === id);
      modal('Edit user', field('Username', 'name', user.name, 'maxlength="40"') +
        field('New password (leave blank to keep)', 'password', '', 'type="password" autocomplete="new-password"') +
        choices('Role', 'role', Auth.ROLES, user.role) +
        `<label class="check"><input type="checkbox" name="active" ${user.active ? 'checked' : ''}>Can log in</label>`,
        {onSubmit: async form => {
          Auth.requireAdmin();
          const d = new FormData(form), name = d.get('name').trim(), password = d.get('password');
          const next = {...user, name, role:d.get('role'), active:d.has('active')};
          if (!name) throw new Error('Name is required.');
          checkName(name, user.id);
          if (next.active && !user.active && users.filter(u => u.active).length >= Auth.MAX_ACTIVE) throw new Error(`Only ${Auth.MAX_ACTIVE} accounts can log in.`);
          if (password) {
            const fresh = await Auth.makeUser(name, password, next.role);
            Object.assign(next, {salt:fresh.salt, hash:fresh.hash, iterations:fresh.iterations});
          }
          if (!users.some(u => { const v = u.id === next.id ? next : u; return v.active && v.role === 'admin'; }))
            throw new Error('At least one active Admin is required.');
          const changes = [name !== user.name && `renamed from ${user.name}`, next.role !== user.role && `role ${user.role} to ${next.role}`,
            next.active !== user.active && (next.active ? 'can log in' : 'cannot log in'), password && 'password reset'].filter(Boolean);
          await DB.tx(['users','activity'], s => {
            s('users').put(next);
            if (changes.length) Activity.add(s, 'User edited', `${name}: ${changes.join(', ')}`);
          });
          if (next.id === App.user.id) App.user = next;
          App.render();
        }});
    }
  });
};
