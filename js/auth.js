'use strict';
const Auth = {
  ROLES: ['admin','cashier'],
  MAX_ACTIVE: 2, /* only two people may log in */
  hex: buffer => [...new Uint8Array(buffer)].map(b => b.toString(16).padStart(2, '0')).join(''),

  async hash(password, salt) {
    if (!crypto.subtle) throw new Error('Open the app through localhost or HTTPS.');
    const encoder = new TextEncoder();
    const key = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveBits']);
    return Auth.hex(await crypto.subtle.deriveBits({name:'PBKDF2', hash:'SHA-256', salt:encoder.encode(salt), iterations:150000}, key, 256));
  },

  /* Rejects the passwords people guess first */
  checkPassword(name, password) {
    const lower = password.toLowerCase();
    if (password.length < 8) throw new Error('Password must be at least 8 characters.');
    if (/^\d+$/.test(password)) throw new Error('Do not use numbers only.');
    if (/^(.)\1+$/.test(password) || /^(password|qwerty|abcd|1234|admin|janet)[0-9!@.]*$/.test(lower) || lower === name.trim().toLowerCase())
      throw new Error('That password is too easy to guess.');
  },

  /* Anyone can change their own password, after typing the current one */
  changePassword() {
    const input = (label, name) => field(label, name, '', 'type="password" autocomplete="off"');
    modal('Change my password', input('Current password', 'current') + input('New password', 'next'), {onSubmit: async form => {
      const d = new FormData(form);
      Auth.guard();
      const user = await DB.get('users', App.user.id);
      if (await Auth.hash(d.get('current'), user.salt) !== user.hash) {
        Auth.failed();
        throw new Error('Current password is wrong.');
      }
      if (d.get('next') === d.get('current')) throw new Error('Choose a different new password.');
      const fresh = await Auth.makeUser(user.name, d.get('next'), user.role);
      App.user = {...user, salt:fresh.salt, hash:fresh.hash};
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
    return {id:newId('u'), name, role, salt, hash:await Auth.hash(password, salt), active:true};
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

  /* Slow down password guessing. Failed tries are remembered across refreshes. */
  guard() {
    const wait = Number(localStorage.getItem('lockedUntil') || 0) - Date.now();
    if (wait > 0) throw new Error(`Too many tries. Wait ${Math.ceil(wait / 1000)} seconds.`);
  },
  failed() {
    const tries = Number(localStorage.getItem('failedTries') || 0) + 1;
    localStorage.setItem('failedTries', tries);
    /* Every further 5 wrong tries waits longer: 1, 2, 3 ... up to 15 minutes */
    if (tries % Auth.MAX_TRIES === 0) localStorage.setItem('lockedUntil', Date.now() + Auth.LOCK_MS * Math.min(15, tries / Auth.MAX_TRIES));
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
      </form>`;
    const form = root.firstElementChild;
    passwordEyes(form);
    form.onsubmit = async event => {
      event.preventDefault();
      const data = Object.fromEntries(new FormData(form));
      try {
        let user;
        if (first) {
          user = await Auth.makeUser(data.name, data.password, 'admin');
          await DB.put('users', user);
        } else {
          Auth.guard();
          user = users.find(u => u.name.toLowerCase() === data.user.trim().toLowerCase());
          if (!user || await Auth.hash(data.password, user.salt) !== user.hash) {
            Auth.failed();
            /* Only whether the name exists is logged: a mistyped password must never be saved */
            await Activity.record('Failed login', user ? `Wrong password for ${user.name}` : 'Unknown username', user);
            throw new Error('Wrong username or password.');
          }
          localStorage.removeItem('failedTries');
          await Activity.record('Logged in', '', user);
        }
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
            Object.assign(next, {salt:fresh.salt, hash:fresh.hash});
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
