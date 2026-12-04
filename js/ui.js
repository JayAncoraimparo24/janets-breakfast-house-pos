'use strict';
const $ = id => document.getElementById(id);
const Views = {};
const App = {user:null, route:'dashboard'};

/* Lucide icons, inlined so they work offline */
const ICONS = {
  home:'<path d="M3 10a2 2 0 0 1 .7-1.5l7-6a2 2 0 0 1 2.6 0l7 6A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8"/>',
  cart:'<circle cx="8" cy="21" r="1"/><circle cx="19" cy="21" r="1"/><path d="M2 2h2l2.7 12.4a2 2 0 0 0 2 1.6h9.8a2 2 0 0 0 2-1.6L22 7H5.1"/>',
  receipt:'<path d="M4 2v20l2-1 2 1 2-1 2 1 2-1 2 1 2-1 2 1V2l-2 1-2-1-2 1-2-1-2 1-2-1-2 1Z"/><path d="M8 8h8M8 12h8M8 16h5"/>',
  menu:'<path d="M4 6h16M4 12h16M4 18h16"/>',
  logout:'<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/>',
  image:'<rect width="18" height="18" x="3" y="3" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21"/>',
  plus:'<path d="M5 12h14M12 5v14"/>',
  minus:'<path d="M5 12h14"/>',
  trash:'<path d="M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>'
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
