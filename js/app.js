'use strict';
const NAV = [['dashboard','home','Dashboard'], ['pos','cart','POS'], ['history','receipt','History'], ['more','menu','More']];
const MORE = [['products','Products',true], ['inventory','Inventory',false], ['expenses','Expenses',true],
  ['reports','Sales reports',true], ['users','Users',true], ['settings','Settings & backup',true]];

Views.more = function (root) {
  root.innerHTML = `<h2>More</h2><div class="panel">${MORE.filter(([, , adminOnly]) => !adminOnly || Auth.isAdmin())
    .map(([route, label]) => `<button class="line" data-act="go" data-id="${route}">${label}</button>`).join('')}</div>`;
  actions(root, {go: ({id}) => App.go(id)});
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

  const route = location.hash.slice(1);
  App.route = Object.hasOwn(Views, route) ? route : 'dashboard';
  $('who').textContent = `${App.user.name} (${App.user.role})`;
  const active = NAV.some(n => n[0] === App.route) ? App.route : 'more';
  $('nav').querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.route === active));
  try { await Views[App.route](root); }
  catch (error) { root.innerHTML = `<div class="panel bad">${esc(error.message)}</div>`; }
};

(async function start() {
  $('logoutBtn').innerHTML = icon('logout');
  $('logoutBtn').onclick = Auth.logout;
  $('nav').innerHTML = NAV.map(([route, name, label]) => `<button data-route="${route}">${icon(name)}${label}</button>`).join('');
  $('nav').onclick = e => { const b = e.target.closest('button'); if (b) App.go(b.dataset.route); };
  window.onhashchange = () => { if ($('dlg').open) $('dlg').close(); window.scrollTo(0, 0); App.render(); };
  try {
    await DB.open();
    await Auth.resume();
    await App.render();
  } catch (error) {
    $('view').innerHTML = `<div class="panel bad">Cannot open local storage: ${esc(error.message)} Do not use private/incognito mode.</div>`;
  }
  navigator.storage?.persist?.();
  if ('serviceWorker' in navigator && location.protocol.startsWith('http'))
    navigator.serviceWorker.register('service-worker.js').catch(() => toast('Offline mode could not be set up.'));
})();
