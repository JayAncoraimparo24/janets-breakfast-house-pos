'use strict';
/* IndexedDB layer. All money is stored as whole centavos.
   Every record has an id and goes through DB, which is the place to add cloud sync later. */
const PRODUCT_NAMES = ['Hungarian','Egg','Skinless Longganisa','Torta Talong','Palabok','Carbonara','Boiled Egg','Maling','Ham','Omelette','Hotdog','Chicken Fillet','Torta Giniling','Tinapa','Sinangag'];

const newId = prefix => prefix + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);

/* Convert records saved by the first version (pesos, no payment fields) */
const upgradeProductV1 = p => ({id:p.id, name:p.name, category:p.category || '', stock:p.stock, minStock:null, available:true, archived:false,
  price:p.price === null ? null : Math.round(p.price * 100)});
const upgradeSaleV1 = s => ({id:s.id, date:s.date, paidAt:s.date, status:'paid', method:'Cash', orderType:'dine-in',
  userId:'', cashier:'(before login)', received:null, change:null, total:Math.round(s.total * 100),
  items:s.items.map(i => ({productId:i.productId || '', name:i.name, qty:i.qty, price:Math.round(i.price * 100)}))});

const DB = {
  stores: ['users','products','images','qrCodes','sales','logs','expenses','days','proofs','activity','refunds','counters','closings','ingredients','recipes','ingredientLogs'],
  VERSION: 8,
  /* Kept on this device only and never in a backup: changes waiting to be sent, and the cloud connection */
  localStores: ['outbox','syncMeta'],
  /* Shared between connected devices. Logins, pictures and number counters stay on each device. */
  synced: ['products','sales','logs','expenses','days','activity','refunds','closings','ingredients','recipes','ingredientLogs'],
  syncOn: false,
  device: '',
  onQueued: null,
  name: 'janets-pos', /* tests open a separate database */
  db: null,

  open() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(DB.name, DB.VERSION);
      request.onupgradeneeded = event => {
        const db = request.result, tx = request.transaction;
        const keys = {images:'productId', qrCodes:'method', days:'date', proofs:'saleId', counters:'key', closings:'date', recipes:'productId'};
        DB.stores.forEach(name => {
          if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, {keyPath: keys[name] || 'id'});
        });
        if (!db.objectStoreNames.contains('outbox')) db.createObjectStore('outbox', {keyPath:'n', autoIncrement:true});
        if (!db.objectStoreNames.contains('syncMeta')) db.createObjectStore('syncMeta', {keyPath:'key'});
        /* Two sales can never share a transaction number. Older sales have none and are skipped by the index. */
        const sales = tx.objectStore('sales');
        if (!sales.indexNames.contains('number')) sales.createIndex('number', 'number', {unique:true});
        /* Ingredient names are unique ignoring case, and recipes can be found by the ingredients they use */
        const ingredients = tx.objectStore('ingredients'), recipes = tx.objectStore('recipes');
        if (!ingredients.indexNames.contains('nameKey')) ingredients.createIndex('nameKey', 'nameKey', {unique:true});
        if (!recipes.indexNames.contains('ingredientIds')) recipes.createIndex('ingredientIds', 'ingredientIds', {multiEntry:true});
        /* Ingredients that already had stock before stock history existed get one opening record, so every number has a starting point.
           Nothing existing is changed; records are only added. */
        if (event.oldVersion > 0 && event.oldVersion < 7) {
          const logs = tx.objectStore('ingredientLogs');
          ingredients.openCursor().onsuccess = e => {
            const cursor = e.target.result;
            if (!cursor) return;
            const i = cursor.value;
            if (i.stock > 0) logs.add({id:newId('ilog'), date:i.updatedAt || new Date().toISOString(), ingredientId:i.id, name:i.name, unit:i.unit,
              type:'initial', qty:i.stock, before:0, after:i.stock, enteredQty:i.stock, enteredUnit:i.unit, reason:'Opening balance (stock before history was kept)',
              saleId:'', number:'', userId:'', user:'System'});
            cursor.continue();
          };
        }
        if (event.oldVersion === 0) {
          PRODUCT_NAMES.forEach((name, i) => tx.objectStore('products').add({id:'p' + String(i + 1).padStart(2, '0'),
            name, category:'', price:null, stock:null, minStock:null, available:true, archived:false}));
        } else if (event.oldVersion === 1) {
          [['products', upgradeProductV1], ['sales', upgradeSaleV1]].forEach(([name, convert]) => {
            tx.objectStore(name).openCursor().onsuccess = e => {
              const cursor = e.target.result;
              if (cursor) { cursor.update(convert(cursor.value)); cursor.continue(); }
            };
          });
        }
      };
      request.onblocked = () => reject(DB.friendly('Close other tabs of this app, then reload.'));
      request.onsuccess = () => {
        /* Make sure the database has everything this version needs before it is used */
        const missing = DB.missing(request.result);
        if (missing.length) {
          request.result.close();
          return reject(DB.friendly(`The data on this device is incomplete (missing: ${missing.join(', ')}). Reload the page. If this stays, restore a backup.`));
        }
        DB.db = request.result;
        /* Another tab is upgrading the database: release it and reload, or later saves would fail */
        DB.db.onversionchange = () => {
          DB.db.close();
          toast('The app was updated. Reloading...');
          setTimeout(() => location.reload(), 1500);
        };
        resolve();
      };
      request.onerror = () => {
        const error = request.error;
        /* Opened by an older copy of the app after a newer one already upgraded the data: nothing was changed */
        if (error?.name === 'VersionError') return reject(DB.friendly('This device already has newer data than this copy of the app understands. Reload the page to get the latest version. Nothing was changed.'));
        /* The upgrade failed part way. The browser undoes it, so the old data is exactly as it was. */
        if (error?.name === 'AbortError' || error?.name === 'ConstraintError')
          return reject(DB.friendly(`The data update could not be completed, so it was cancelled. Your existing data was not changed. (${error.message || error.name})`));
        reject(error);
      };
    });
  },

  /* An error that is already written for the person using the app, so the start screen shows it as it is */
  friendly(message) { return Object.assign(new Error(message), {friendly:true}); },

  /* What is missing from an opened database: stores, and the indexes that keep numbers and names unique */
  missing(db) {
    const lost = DB.stores.filter(name => !db.objectStoreNames.contains(name));
    if (lost.length) return lost;
    const needs = [['sales','number'], ['ingredients','nameKey'], ['recipes','ingredientIds']];
    const t = db.transaction(needs.map(([store]) => store));
    const unindexed = needs.filter(([store, index]) => !t.objectStore(store).indexNames.contains(index)).map(([store, index]) => `${store}.${index}`);
    return unindexed.concat(DB.localStores.filter(name => !db.objectStoreNames.contains(name)));
  },

  req(request) {
    return new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  },

  all(name) { return DB.req(DB.db.transaction(name).objectStore(name).getAll()); },
  get(name, key) { return DB.req(DB.db.transaction(name).objectStore(name).get(key)); },

  /* Run reads and writes atomically: if anything throws, nothing is saved.
     Only await DB requests inside fn, or the transaction will close early. */
  async tx(names, fn, {local = false} = {}) {
    /* When connected, every change to shared data is noted in the same transaction, so neither can be saved without the other */
    const capture = DB.syncOn && !local && names.some(name => DB.synced.includes(name));
    const t = DB.db.transaction(capture ? [...names, 'outbox'] : names, 'readwrite');
    const done = new Promise((resolve, reject) => {
      t.oncomplete = resolve;
      t.onabort = () => reject(t.error || new Error('Could not save.'));
    });
    done.catch(() => {});
    let result;
    try { result = await fn(name => capture && DB.synced.includes(name) ? DB.noted(t, name) : t.objectStore(name)); }
    catch (error) { try { t.abort(); } catch {} throw error; }
    await done;
    if (capture) DB.onQueued?.();
    return result;
  },

  /* A store whose writes are also added to the outbox. For stock, the amount of the change is kept too. */
  noted(t, name) {
    const store = t.objectStore(name), outbox = t.objectStore('outbox');
    const note = (key, data, extra) => outbox.add({id:newId('op'), store:name, key, data, ...extra});
    const write = method => value => {
      const data = structuredClone(value), key = data[store.keyPath];
      if (name === 'products' || name === 'ingredients') {
        const before = store.get(key); /* queued ahead of the write, so it sees the old record */
        before.onsuccess = () => note(key, data, {delta:DB.delta(before.result, data)});
      } else note(key, data);
      return store[method](value);
    };
    return {
      keyPath: store.keyPath, put: write('put'), add: write('add'),
      delete: key => { note(key, null, {deleted:true}); return store.delete(key); },
      get: key => store.get(key), getAll: (...args) => store.getAll(...args), index: index => store.index(index),
      count: (...args) => store.count(...args), openCursor: (...args) => store.openCursor(...args), clear: () => store.clear()
    };
  },

  delta(before, after) {
    if (!before) return null;
    const change = {};
    if (typeof before.stock === 'number' && typeof after.stock === 'number') change.stock = after.stock - before.stock;
    change.reserved = (after.reserved || 0) - (before.reserved || 0);
    return change;
  },

  put(name, record) { return DB.tx([name], s => { s(name).put(record); }); },
  remove(name, key) { return DB.tx([name], s => { s(name).delete(key); }); }
};
