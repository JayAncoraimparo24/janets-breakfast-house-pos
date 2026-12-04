'use strict';
const $ = id => document.getElementById(id);
const Views = {};
const App = {user:null, route:'dashboard'};

/* Official Lucide icons v1.87.0 (lucide.dev, licence in assets/icons/LUCIDE-LICENSE.txt), inlined so they work offline */
const ICONS = {
  sun:'<circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/>',
  moon:'<path d="M20.985 12.486a9 9 0 1 1-9.473-9.472c.405-.022.617.46.402.803a6 6 0 0 0 8.268 8.268c.344-.215.825-.004.803.401"/>',
  camera:'<path d="M13.997 4a2 2 0 0 1 1.76 1.05l.486.9A2 2 0 0 0 18.003 7H20a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2h1.997a2 2 0 0 0 1.759-1.048l.489-.904A2 2 0 0 1 10.004 4z"/><circle cx="12" cy="13" r="3"/>',
  upload:'<path d="M12 3v12"/><path d="m17 8-5-5-5 5"/><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>',
  eye:'<path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0"/><circle cx="12" cy="12" r="3"/>',
  eyeOff:'<path d="M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.8 10.8 0 0 1-1.444 2.49"/><path d="M14.084 14.158a3 3 0 0 1-4.242-4.242"/><path d="M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143"/><path d="m2 2 20 20"/>',
  box:'<path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/>',
  clipboard:'<rect width="8" height="4" x="8" y="2" rx="1" ry="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><path d="M12 11h4"/><path d="M12 16h4"/><path d="M8 11h.01"/><path d="M8 16h.01"/>',
  wallet:'<path d="M19 7V4a1 1 0 0 0-1-1H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v4h-3a2 2 0 0 0 0 4h3a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1"/><path d="M3 5v14a2 2 0 0 0 2 2h15a1 1 0 0 0 1-1v-4"/>',
  chart:'<path d="M3 3v16a2 2 0 0 0 2 2h16"/><path d="M18 17V9"/><path d="M13 17V5"/><path d="M8 17v-3"/>',
  users:'<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><path d="M16 3.128a4 4 0 0 1 0 7.744"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><circle cx="9" cy="7" r="4"/>',
  settings:'<path d="M10 5H3"/><path d="M12 19H3"/><path d="M14 3v4"/><path d="M16 17v4"/><path d="M21 12h-9"/><path d="M21 19h-5"/><path d="M21 5h-7"/><path d="M8 10v4"/><path d="M8 12H3"/>',
  home:'<path d="M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8"/><path d="M3 10a2 2 0 0 1 .709-1.528l7-6a2 2 0 0 1 2.582 0l7 6A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  cart:'<path d="m2.05 2.05 1.099-.028a1 1 0 0 1 1.008.815l2.69 14.347A1 1 0 0 0 7.83 18H18"/><path d="M4.563 5h16.435a1 1 0 0 1 .981 1.204l-1.026 6.226A2 2 0 0 1 18.962 14H6.25"/><circle cx="18" cy="20" r="2"/><circle cx="8" cy="20" r="2"/>',
  receipt:'<path d="M13 16H8"/><path d="M14 8H8"/><path d="M16 12H8"/><path d="M4 3a1 1 0 0 1 1-1 1.3 1.3 0 0 1 .7.2l.933.6a1.3 1.3 0 0 0 1.4 0l.934-.6a1.3 1.3 0 0 1 1.4 0l.933.6a1.3 1.3 0 0 0 1.4 0l.933-.6a1.3 1.3 0 0 1 1.4 0l.934.6a1.3 1.3 0 0 0 1.4 0l.933-.6A1.3 1.3 0 0 1 19 2a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1 1.3 1.3 0 0 1-.7-.2l-.933-.6a1.3 1.3 0 0 0-1.4 0l-.934.6a1.3 1.3 0 0 1-1.4 0l-.933-.6a1.3 1.3 0 0 0-1.4 0l-.933.6a1.3 1.3 0 0 1-1.4 0l-.934-.6a1.3 1.3 0 0 0-1.4 0l-.933.6a1.3 1.3 0 0 1-.7.2 1 1 0 0 1-1-1z"/>',
  menu:'<path d="M4 5h16"/><path d="M4 12h16"/><path d="M4 19h16"/>',
  logout:'<path d="m16 17 5-5-5-5"/><path d="M21 12H9"/><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/>',
  image:'<rect width="18" height="18" x="3" y="3" rx="2" ry="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/>',
  plus:'<path d="M5 12h14"/><path d="M12 5v14"/>',
  minus:'<path d="M5 12h14"/>',
  trash:'<path d="M10 11v6"/><path d="M14 11v6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M3 6h18"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>',
};
const icon = name => `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[name]}</svg>`;

/* Escape every stored string before putting it in HTML */
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

const peso = centavos => '₱' + (centavos / 100).toLocaleString('en-PH', {minimumFractionDigits:2, maximumFractionDigits:2});
const toCentavos = text => {
  const n = Number(text);
  if (String(text).trim() === '' || !Number.isFinite(n) || n < 0 || n > 1e7) throw new Error('Enter a valid amount.');
  return Math.round(n * 100);
};
const toCount = (text, min = 0) => {
  const n = Number(text);
  if (String(text).trim() === '' || !Number.isInteger(n) || n < min || n > 1e6) throw new Error(`Enter a whole number (${min} or more).`);
  return n;
};
const pad = n => String(n).padStart(2, '0');
/* Local calendar date, not UTC: the store opens at 4 AM */
const dayKey = (date = new Date()) => { const d = new Date(date); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const when = iso => new Date(iso).toLocaleString('en-PH', {dateStyle:'medium', timeStyle:'short'});

function toast(message) {
  $('toast').textContent = message;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => $('toast').textContent = '', 3500);
}

/* One dialog for every form. onSubmit may throw to show an error and stay open. */
function modal(title, body, {submit = 'Save', onSubmit, onOpen} = {}) {
  const dlg = $('dlg');
  if (dlg.open) dlg.close();
  dlg.innerHTML = `<form class="stack" novalidate>
    <strong>${esc(title)}</strong>${body}<div class="error" role="alert"></div>
    <div class="row" style="justify-content:flex-end">
      <button type="button" data-close>${onSubmit ? 'Cancel' : 'Close'}</button>
      ${onSubmit ? `<button class="primary" data-submit>${esc(submit)}</button>` : ''}
    </div></form>`;
  const form = dlg.firstElementChild;
  form.querySelector('[data-close]').onclick = () => dlg.close();
  form.onsubmit = async event => {
    event.preventDefault();
    const button = form.querySelector('[data-submit]');
    if (!onSubmit || button.disabled) return;
    button.disabled = true;
    try {
      await onSubmit(form);
      if (dlg.firstElementChild === form) dlg.close();
    } catch (error) {
      form.querySelector('.error').textContent = error.message || 'Something went wrong.';
    }
    button.disabled = false;
  };
  passwordEyes(form);
  dlg.showModal();
  if (onOpen) onOpen(form);
  return form;
}

const field = (label, name, value = '', attrs = '') => `<label>${esc(label)}<input name="${name}" value="${esc(value)}" ${attrs}></label>`;
const choices = (label, name, options, selected) => `<label>${esc(label)}<select name="${name}">${options.map(o =>
  `<option value="${esc(o)}" ${o === selected ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select></label>`;

/* Click handling for elements with data-act inside the current view */
function actions(root, handlers) {
  root.onclick = async event => {
    const el = event.target.closest('[data-act]');
    if (!el || !handlers[el.dataset.act]) return;
    try { await handlers[el.dataset.act](el.dataset, el); }
    catch (error) { toast(error.message || 'Something went wrong.'); }
  };
}

/* Corrupted image: fall back to the placeholder */
document.addEventListener('error', e => { if (e.target.tagName === 'IMG') e.target.outerHTML = icon('image'); }, true);

/* Show/hide button for every password field inside root */
function passwordEyes(root) {
  root.querySelectorAll('input[type=password]').forEach(input => {
    const wrap = document.createElement('span'), button = document.createElement('button');
    wrap.className = 'password';
    button.type = 'button';
    const draw = () => {
      const hidden = input.type === 'password';
      button.innerHTML = icon(hidden ? 'eye' : 'eyeOff');
      button.setAttribute('aria-label', hidden ? 'Show password' : 'Hide password');
    };
    button.onclick = () => { input.type = input.type === 'password' ? 'text' : 'password'; draw(); };
    input.replaceWith(wrap);
    wrap.append(input, button);
    draw();
  });
}

/* Light or dark: the saved choice, otherwise the device setting */
const Theme = {
  get: () => localStorage.getItem('theme') || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'),
  apply() {
    const dark = Theme.get() === 'dark';
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    document.querySelector('meta[name=theme-color]').content = dark ? '#211a1d' : '#ffffff';
    const button = $('themeBtn');
    button.innerHTML = icon(dark ? 'sun' : 'moon');
    button.setAttribute('aria-label', dark ? 'Switch to light mode' : 'Switch to dark mode');
  },
  toggle() {
    localStorage.setItem('theme', Theme.get() === 'dark' ? 'light' : 'dark');
    Theme.apply();
  }
};
$('themeBtn').onclick = Theme.toggle;
Theme.apply();
