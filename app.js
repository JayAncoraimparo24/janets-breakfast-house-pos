'use strict';
const NAMES = ['Hungarian','Egg','Skinless Longganisa','Torta Talong','Palabok','Carbonara','Boiled Egg','Maling','Ham','Omelette','Hotdog','Chicken Fillet','Torta Giniling','Tinapa','Sinangag'];
const MAX_UPLOAD = 10 * 1024 * 1024;
const TYPES = ['image/jpeg','image/png','image/webp'];
const $ = id => document.getElementById(id);

/* Lucide icons, inlined so they work offline */
const ICONS = {
  image:'<rect width="18" height="18" x="3" y="3" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21"/>',
  cart:'<circle cx="8" cy="21" r="1"/><circle cx="19" cy="21" r="1"/><path d="M2 2h2l2.7 12.4a2 2 0 0 0 2 1.6h9.8a2 2 0 0 0 2-1.6L22 7H5.1"/>',
  box:'<path d="M21 8a2 2 0 0 0-1-1.7l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.7l7 4a2 2 0 0 0 2 0l7-4a2 2 0 0 0 1-1.7Z"/><path d="m3.3 7 8.7 5 8.7-5M12 22V12"/>',
  db:'<ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M3 5v14a9 3 0 0 0 18 0V5M3 12a9 3 0 0 0 18 0"/>',
  plus:'<path d="M5 12h14M12 5v14"/>',
  minus:'<path d="M5 12h14"/>',
  trash:'<path d="M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>',
  upload:'<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M17 8l-5-5-5 5M12 3v12"/>',
  download:'<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3"/>'
};
const icon = n => `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[n]}</svg>`;
const esc = s => String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const peso = n => '₱' + n.toFixed(2);
const newId = () => 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2,8);

let db, products = [], images = new Map(), urls = new Map(), sales = [];
let cart = new Map(), category = 'All', editing = null, pendingImage; // undefined = keep, null = remove, Blob = new

function toast(msg){ $('toast').textContent = msg; clearTimeout(toast.t); toast.t = setTimeout(() => $('toast').textContent = '', 3500); }

/* ---------- IndexedDB ---------- */
function openDB(){
  return new Promise((res, rej) => {
    const r = indexedDB.open('janets-pos', 1);
    r.onupgradeneeded = () => {
      const d = r.result;
      const p = d.createObjectStore('products', {keyPath:'id'});
      d.createObjectStore('images', {keyPath:'productId'});
      d.createObjectStore('sales', {keyPath:'id'});
      NAMES.forEach((name, i) => p.add({id:'p' + String(i+1).padStart(2,'0'), name, price:null, stock:null, category:''}));
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
const getAll = store => new Promise((res, rej) => {
  const r = db.transaction(store).objectStore(store).getAll();
  r.onsuccess = () => res(r.result);
  r.onerror = () => rej(r.error);
});
/* All writes in one call succeed or fail together */
const write = (stores, fn) => new Promise((res, rej) => {
  const t = db.transaction(stores, 'readwrite');
  t.oncomplete = () => res();
  t.onabort = t.onerror = () => rej(t.error);
  fn(name => t.objectStore(name));
});

async function load(){
  const [p, im, s] = await Promise.all([getAll('products'), getAll('images'), getAll('sales')]);
  products = p.sort((a,b) => a.id.localeCompare(b.id));
  sales = s.sort((a,b) => b.date.localeCompare(a.date));
  urls.forEach(u => URL.revokeObjectURL(u));
  images = new Map(im.map(r => [r.productId, r.blob]));
  urls = new Map(im.map(r => [r.productId, URL.createObjectURL(r.blob)]));
  render();
}

/* ---------- Rendering ---------- */
const pic = (url, alt) => url ? `<img src="${url}" alt="${esc(alt)}">` : icon('image');
/* Corrupted image: fall back to the placeholder */
document.addEventListener('error', e => {
  if (e.target.tagName === 'IMG') e.target.outerHTML = icon('image');
}, true);

function card(p, forPos){
  const soldOut = p.stock === 0, noPrice = p.price === null;
  const stock = p.stock === null ? 'Stock not set' : soldOut ? 'Out of stock' : `${p.stock} in stock`;
  return `<button class="card" data-id="${esc(p.id)}" ${forPos && (soldOut || noPrice) ? 'disabled' : ''}>
    <div class="pic">${pic(urls.get(p.id), p.name)}</div>
    <div class="info">
      <span class="name">${esc(p.name)}</span>
      <span class="price">${noPrice ? 'No price yet' : peso(p.price)}</span>
      <span class="muted">${stock}${p.category ? ' · ' + esc(p.category) : ''}</span>
    </div></button>`;
}

function render(){
  const cats = ['All', ...new Set(products.map(p => p.category).filter(Boolean))];
  if (!cats.includes(category)) category = 'All';
  $('cats').innerHTML = cats.length > 1 ? cats.map(c => `<button data-cat="${esc(c)}" class="${c === category ? 'on' : ''}">${esc(c)}</button>`).join('') : '';
  $('posGrid').innerHTML = products.filter(p => category === 'All' || p.category === category).map(p => card(p, true)).join('');
  $('adminGrid').innerHTML = products.map(p => card(p, false)).join('');
  $('history').innerHTML = sales.length ? sales.map(s => `<div class="line"><span>${esc(new Date(s.date).toLocaleString())}<br><span class="muted">${s.items.map(i => `${i.qty}× ${esc(i.name)}`).join(', ')}</span></span><span class="price">${peso(s.total)}</span></div>`).join('') : '<span class="muted">No transactions yet.</span>';
  renderCart();
}

function cartItems(){
  return [...cart].map(([id, qty]) => ({p: products.find(x => x.id === id), qty})).filter(x => x.p && x.p.price !== null);
}
function renderCart(){
  const items = cartItems();
  if (!items.length) { $('cart').innerHTML = '<span class="muted">Tap a product to add it.</span>'; return; }
  const total = items.reduce((t, x) => t + x.p.price * x.qty, 0);
  $('cart').innerHTML = items.map(({p, qty}) => `<div class="line"><span>${esc(p.name)}<br><span class="muted">${peso(p.price)}</span></span>
    <button data-qty="-1" data-id="${esc(p.id)}" aria-label="Less">${icon('minus')}</button><b>${qty}</b>
    <button data-qty="1" data-id="${esc(p.id)}" aria-label="More">${icon('plus')}</button></div>`).join('') +
    `<div class="row" style="justify-content:space-between;margin-top:10px"><strong>Total ${peso(total)}</strong><button class="primary" id="payBtn">Complete sale</button></div>`;
}

function changeQty(id, d){
  const p = products.find(x => x.id === id);
  const q = (cart.get(id) || 0) + d;
  if (p.stock !== null && q > p.stock) return toast('Not enough stock.');
  q > 0 ? cart.set(id, q) : cart.delete(id);
  renderCart();
}

async function checkout(){
  const items = cartItems();
  if (!items.length) return;
  /* Names and prices are copied, so later edits never change history */
  const sale = {id:newId(), date:new Date().toISOString(),
    items:items.map(({p, qty}) => ({productId:p.id, name:p.name, price:p.price, qty})),
    total:items.reduce((t, x) => t + x.p.price * x.qty, 0)};
  cart = new Map();
  await write(['sales','products'], store => {
    store('sales').add(sale);
    items.forEach(({p, qty}) => { if (p.stock !== null) store('products').put({...p, stock:p.stock - qty}); });
  });
  await load();
  toast('Sale saved.');
}

/* ---------- Images ---------- */
/* Center-crop to 4:3, max 800x600, white background, then compress */
async function processImage(file){
  if (!TYPES.includes(file.type)) throw new Error('Only JPG, PNG or WebP images are allowed.');
  if (file.size > MAX_UPLOAD) throw new Error('Image is too large (max 10 MB).');
  let bmp;
  try { bmp = await createImageBitmap(file); } catch { throw new Error('This image file is damaged.'); }
  const cw = Math.min(bmp.width, bmp.height * 4/3), ch = cw * 3/4;
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(Math.min(800, cw)));
  c.height = Math.max(1, Math.round(c.width * 3/4));
  const g = c.getContext('2d');
  g.fillStyle = '#fff';
  g.fillRect(0, 0, c.width, c.height);
  g.drawImage(bmp, (bmp.width - cw)/2, (bmp.height - ch)/2, cw, ch, 0, 0, c.width, c.height);
  bmp.close();
  const toBlob = type => new Promise(res => c.toBlob(res, type, 0.8));
  let out = await toBlob('image/webp');
  if (!out || out.type !== 'image/webp') out = await toBlob('image/jpeg');
  if (!out) throw new Error('Could not process this image.');
  return out;
}

let previewUrl;
function showPreview(blob){
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  previewUrl = blob ? URL.createObjectURL(blob) : null;
  $('preview').innerHTML = pic(previewUrl, 'Preview');
  $('removeImg').disabled = !blob;
}

/* ---------- Product form ---------- */
function openForm(p){
  editing = p || null;
  pendingImage = undefined;
  $('dlgTitle').textContent = p ? 'Edit product' : 'Add product';
  $('fName').value = p ? p.name : '';
  $('fPrice').value = p?.price ?? '';
  $('fStock').value = p?.stock ?? '';
  $('fCat').value = p?.category ?? '';
  $('file').value = '';
  $('delBtn').hidden = !p;
  $('saveBtn').disabled = false;
  showPreview(p ? images.get(p.id) : null);
  $('dlg').showModal();
}

$('file').onchange = async e => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  $('saveBtn').disabled = true;
  try { pendingImage = await processImage(f); showPreview(pendingImage); }
  catch (err) { alert(err.message); }
  $('saveBtn').disabled = false;
};
$('removeImg').onclick = () => { pendingImage = null; showPreview(null); };
$('cancelBtn').onclick = () => $('dlg').close();

$('form').onsubmit = async e => {
  e.preventDefault();
  const name = $('fName').value.trim();
  if (!name) return alert('Name is required.');
  const num = id => $(id).value === '' ? null : Number($(id).value);
  const p = {id:editing ? editing.id : newId(), name, price:num('fPrice'), stock:num('fStock'), category:$('fCat').value.trim()};
  try {
    await write(['products','images'], store => {
      store('products').put(p);
      if (pendingImage) store('images').put({productId:p.id, blob:pendingImage});
      if (pendingImage === null) store('images').delete(p.id);
    });
  } catch { return alert('Could not save. Device storage may be full.'); }
  cart.delete(p.id);
  $('dlg').close();
  await load();
  toast('Product saved.');
};

$('delBtn').onclick = async () => {
  if (!confirm(`Delete "${editing.name}"? Transaction history is kept.`)) return;
  const id = editing.id;
  await write(['products','images'], store => { store('products').delete(id); store('images').delete(id); });
  cart.delete(id);
  $('dlg').close();
  await load();
};

/* ---------- Backup and restore ---------- */
const toDataURL = blob => new Promise((res, rej) => {
  const r = new FileReader();
  r.onload = () => res(r.result);
  r.onerror = () => rej(r.error);
  r.readAsDataURL(blob);
});
function fromDataURL(s){
  const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+=*)$/.exec(s);
  if (!m) return null;
  try { return new Blob([Uint8Array.from(atob(m[2]), c => c.charCodeAt(0))], {type:m[1]}); } catch { return null; }
}

async function makeBackup(){
  const imgs = [];
  for (const [productId, blob] of images) imgs.push({productId, data:await toDataURL(blob)});
  return {app:'janets-pos', version:1, products, images:imgs, sales};
}

/* Check everything first, so a bad file never erases current data */
function parseBackup(text){
  const d = JSON.parse(text);
  const str = v => typeof v === 'string';
  const num = v => Number.isFinite(v) && v >= 0;
  const optional = v => v === null || num(v);
  const ok = d && d.app === 'janets-pos' && d.version === 1
    && Array.isArray(d.products) && Array.isArray(d.images) && Array.isArray(d.sales)
    && d.products.every(p => p && str(p.id) && p.id && str(p.name) && str(p.category) && optional(p.price) && optional(p.stock))
    && d.images.every(i => i && str(i.productId) && str(i.data))
    && d.sales.every(s => s && str(s.id) && str(s.date) && num(s.total) && Array.isArray(s.items)
      && s.items.every(i => i && str(i.name) && num(i.qty) && num(i.price)));
  if (!ok) throw new Error('Not a valid backup file.');
  const ids = new Set(d.products.map(p => p.id));
  const imgs = d.images.map(i => ({productId:i.productId, blob:fromDataURL(i.data)}));
  const good = imgs.filter(i => i.blob && ids.has(i.productId));
  return {products:d.products, sales:d.sales, images:good, skipped:imgs.length - good.length};
}

async function restore(d){
  await write(['products','images','sales'], store => {
    for (const name of ['products','images','sales']) {
      const s = store(name);
      s.clear();
      d[name].forEach(r => s.put(r));
    }
  });
  cart = new Map();
  await load();
}

$('backupBtn').onclick = async () => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(await makeBackup())], {type:'application/json'}));
  a.download = `janets-pos-backup-${new Date().toISOString().slice(0,10)}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
};
$('restoreBtn').onclick = () => $('restoreFile').click();
$('restoreFile').onchange = async e => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f || !confirm('Restore will replace all current products, images and transactions. Continue?')) return;
  try {
    const d = parseBackup(await f.text());
    await restore(d);
    toast(d.skipped ? `Restored. ${d.skipped} damaged image(s) skipped.` : 'Backup restored.');
  } catch (err) { alert('Restore failed: ' + err.message); }
};

/* ---------- Navigation and clicks ---------- */
function show(view){
  ['pos','products','data'].forEach(v => $(v).hidden = v !== view);
  document.querySelectorAll('[data-view]').forEach(b => b.classList.toggle('on', b.dataset.view === view));
}
document.querySelectorAll('[data-view]').forEach(b => {
  const [i, label] = {pos:['cart','POS'], products:['box','Products'], data:['db','Data']}[b.dataset.view];
  b.innerHTML = icon(i) + label;
  b.onclick = () => show(b.dataset.view);
});
$('addBtn').innerHTML = icon('plus') + 'Add product';
$('backupBtn').innerHTML = icon('download') + 'Backup (JSON)';
$('restoreBtn').innerHTML = icon('upload') + 'Restore';
$('uploadLbl').innerHTML = icon('upload') + 'Upload / replace';
$('removeImg').innerHTML = icon('trash') + 'Remove';
$('delBtn').innerHTML = icon('trash') + 'Delete';
$('addBtn').onclick = () => openForm();
$('cats').onclick = e => { const b = e.target.closest('[data-cat]'); if (b) { category = b.dataset.cat; render(); } };
$('posGrid').onclick = e => { const b = e.target.closest('.card'); if (b) changeQty(b.dataset.id, 1); };
$('adminGrid').onclick = e => { const b = e.target.closest('.card'); if (b) openForm(products.find(p => p.id === b.dataset.id)); };
$('cart').onclick = e => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.id === 'payBtn') { b.disabled = true; checkout().catch(() => toast('Could not save the sale.')); }
  else changeQty(b.dataset.id, Number(b.dataset.qty));
};

(async () => {
  show('pos');
  try { db = await openDB(); await load(); }
  catch { toast('Cannot open local storage. Do not use private/incognito mode.'); }
})();