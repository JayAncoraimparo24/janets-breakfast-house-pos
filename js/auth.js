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

  async makeUser(name, password, role) {
    name = name.trim();
    if (!name) throw new Error('Name is required.');
    if (password.length < 6) throw new Error('Password must be at least 6 characters.');
    if (!Auth.ROLES.includes(role)) throw new Error('Choose a role.');
    const salt = Auth.hex(crypto.getRandomValues(new Uint8Array(16)));
    return {id:newId('u'), name, role, salt, hash:await Auth.hash(password, salt), active:true};
  },

  isAdmin: () => App.user?.role === 'admin',
  requireAdmin() { if (!Auth.isAdmin()) throw new Error('Admin access only.'); },

  async resume() {
    const user = await DB.get('users', sessionStorage.getItem('userId') || '');
    App.user = user && user.active ? user : null;
  },
  start(user) { App.user = user; sessionStorage.setItem('userId', user.id); App.go('dashboard'); },
  logout() { App.user = null; sessionStorage.removeItem('userId'); if ($('dlg').open) $('dlg').close(); App.render(); },

  /* Shown when nobody is logged in: first-time setup or login */
  async screen(root) {
    const users = (await DB.all('users')).filter(u => u.active);
    const first = users.length === 0;
    root.innerHTML = `<form class="panel stack auth">
      <h2>${first ? 'Create the Admin account' : "Janet's Breakfast House"}</h2>
      ${first ? field('Name', 'name', '', 'maxlength="40" autocomplete="off"')
              : choices('User', 'user', users.map(u => u.name), localStorage.getItem('lastUser'))}
      ${field('Password', 'password', '', `type="password" autocomplete="${first ? 'new-password' : 'current-password'}"`)}
      ${first ? field('Repeat password', 'repeat', '', 'type="password" autocomplete="new-password"') +
        '<span class="muted">Keep this password safe. A forgotten Admin password cannot be recovered.</span>' : ''}
      <div class="error" role="alert"></div>
      <button class="primary">${first ? 'Create account' : 'Log in'}</button></form>`;
    const form = root.firstElementChild;
    form.onsubmit = async event => {
      event.preventDefault();
      const data = Object.fromEntries(new FormData(form));
      try {
        let user;
        if (first) {
          if (data.password !== data.repeat) throw new Error('Passwords do not match.');
          user = await Auth.makeUser(data.name, data.password, 'admin');
          await DB.put('users', user);
        } else {
          user = users.find(u => u.name === data.user);
          if (!user || await Auth.hash(data.password, user.salt) !== user.hash) throw new Error('Wrong password.');
          localStorage.setItem('lastUser', user.name);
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
    add: () => modal('Add user', field('Name', 'name', '', 'maxlength="40"') + field('Password', 'password', '', 'type="password" autocomplete="new-password"') +
      choices('Role', 'role', Auth.ROLES, 'cashier'), {onSubmit: async form => {
        Auth.requireAdmin();
        const d = Object.fromEntries(new FormData(form));
        checkName(d.name);
        if ((await DB.all('users')).filter(u => u.active).length >= Auth.MAX_ACTIVE) throw new Error(`Only ${Auth.MAX_ACTIVE} accounts can log in.`);
        await DB.put('users', await Auth.makeUser(d.name, d.password, d.role));
        App.render();
      }}),
    edit: ({id}) => {
      const user = users.find(u => u.id === id);
      modal('Edit user', field('Name', 'name', user.name, 'maxlength="40"') +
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
          await DB.put('users', next);
          if (next.id === App.user.id) App.user = next;
          App.render();
        }});
    }
  });
};
