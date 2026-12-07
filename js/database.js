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
  VERSION: 7,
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
      request.onblocked = () => reject(new Error('Close other tabs of this app, then reload.'));
      request.onsuccess = () => {
        DB.db = request.result;
        /* Another tab is upgrading the database: release it and reload, or later saves would fail */
        DB.db.onversionchange = () => {
          DB.db.close();
          toast('The app was updated. Reloading...');
          setTimeout(() => location.reload(), 1500);
        };
        resolve();
      };
      request.onerror = () => reject(request.error);
    });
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
  async tx(names, fn) {
    const t = DB.db.transaction(names, 'readwrite');
    const done = new Promise((resolve, reject) => {
      t.oncomplete = resolve;
      t.onabort = () => reject(t.error || new Error('Could not save.'));
    });
    done.catch(() => {});
    let result;
    try { result = await fn(name => t.objectStore(name)); }
    catch (error) { try { t.abort(); } catch {} throw error; }
    await done;
    return result;
  },

  put(name, record) { return DB.tx([name], s => { s(name).put(record); }); },
  remove(name, key) { return DB.tx([name], s => { s(name).delete(key); }); }
};
