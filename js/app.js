'use strict';
const NAV = [['dashboard','home','Dashboard'], ['pos','cart','POS'], ['history','receipt','History'], ['more','menu','More']];
const MORE = [['products','Products',true,'box'], ['inventory','Inventory',false,'clipboard'], ['ingredients','Ingredients',true,'dine'], ['closing','Cash closing',false,'banknote'],['expenses','Expenses',true,'wallet'],
  ['reports','Sales reports',true,'chart'], ['users','Users',true,'users'], ['activity','Activity log',true,'history'], ['settings','Settings & backup',true,'settings']];

Views.more = function (root) {
  root.innerHTML = `<h2>More</h2><div class="panel">${MORE.filter(([, , adminOnly]) => !adminOnly || Auth.isAdmin())
    .map(([route, label, , name]) => `<button class="line" data-act="go" data-id="${route}">${icon(name)}<span class="grow">${label}</span></button>`).join('')}
    <button class="line" data-act="password">${icon('key')}<span class="grow">Change my password</span></button></div>`;
  actions(root, {go: ({id}) => App.go(id), password: Auth.changePassword});
};

App.go = function (route) {
  location.hash === '#' + route ? App.render() : location.hash = route;
};

App.render = async function () {
  const root = $('view');
  root.onclick = null;
  Images.release();
  const loggedIn = !!App.user;
  $('topbar').hidden = $('nav').hidden = !loggedIn;
  if (!loggedIn) return Auth.screen(root);

  /* A disabled or edited account takes effect right away */
  const saved = await DB.get('users', App.user.id);
  if (!saved || !saved.active) return Auth.logout();
  App.user = saved;
  const route = location.hash.slice(1);
  App.route = Object.hasOwn(Views, route) ? route : 'dashboard';
  $('who').textContent = `${shortName(App.user.name)} (${App.user.role})`;
  const active = NAV.some(n => n[0] === App.route) ? App.route : 'more';
  $('nav').querySelectorAll('button').forEach(b => { b.classList.toggle('on', b.dataset.route === active); b.toggleAttribute('aria-current', b.dataset.route === active); if (b.dataset.route === active) b.setAttribute('aria-current', 'page'); });
  /* Animate only when moving to another screen, not on every refresh of it */
  root.classList.remove('enter');
  const moved = App.shown !== App.route;
  if (moved) { void root.offsetWidth; root.classList.add('enter'); root.innerHTML = '<p class="empty" role="status">Loading...</p>'; }
  App.shown = App.route;
  try { await Views[App.route](root); }
  catch (error) { root.innerHTML = `<div class="panel bad">${esc(error.message)}</div>`; }
  /* Keyboard and screen reader users start at the top of the new screen */
  if (moved) root.focus({preventScroll:true});
};

(async function start() {
  $('logoutBtn').innerHTML = icon('logout');
  $('logoutBtn').onclick = Auth.logout;
  document.querySelector('.skip').onclick = e => { e.preventDefault(); $('view').focus(); };
  $('nav').innerHTML = NAV.map(([route, name, label]) => `<button data-route="${route}">${icon(name)}${label}</button>`).join('');
  $('nav').onclick = e => { const b = e.target.closest('button'); if (b) App.go(b.dataset.route); };
  window.onhashchange = () => { if ($('dlg').open) $('dlg').close(); window.scrollTo(0, 0); App.render(); };
  try {
    await DB.open();
    await Auth.resume();
    Auth.watchIdle();
    await App.render();
  } catch (error) {
    $('view').innerHTML = `<div class="panel bad">${error.friendly ? esc(error.message) : `Cannot open local storage: ${esc(error.message)} Do not use private/incognito mode.`}</div>`;
  }
  navigator.storage?.persist?.();
  if ('serviceWorker' in navigator && location.protocol.startsWith('http'))
    navigator.serviceWorker.register('service-worker.js').catch(() => toast('Offline mode could not be set up.'));
})();
